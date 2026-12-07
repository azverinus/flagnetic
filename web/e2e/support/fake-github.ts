import {
  createAuthProvider,
  deleteAuthProvider,
  listMemberIdentities,
  unlinkMemberIdentity,
} from "@flagnetic/api";
import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";

import { managementClient, must } from "./console";

/** Whose account the provider answers of, with the groups it says they are in. */
export type GitHubAccount = { id: number; name: string; email: string; groups: string[] };

/**
 * A stand-in for GitHub on loopback: an OAuth2 provider with an
 * authorization, a token and a user-info address and no discovery document.
 * The server takes GitHub's own addresses for its GitHub preset and nothing
 * else, so the stand-in is added as an OAuth2 provider that carries GitHub's
 * name and mark.
 */
export type FakeGitHub = {
  slug: string;
  /** Who is signed in at GitHub in the browser, so who comes back from it. */
  account: GitHubAccount;
  /**
   * Removes the provider from the instance and stops answering. The member
   * given, who may have signed in through it, is unlinked first: the server
   * keeps a provider somebody is linked to.
   */
  close: (member: string) => Promise<void>;
};

const slug = "fake-github";
const clientId = "flagnetic-e2e";

/**
 * Starts the stand-in and adds it to the instance for the addresses and the
 * group given; a member with such an address is recognized by it.
 * Like GitHub for somebody signed in there who has approved the client, it
 * sends the browser straight back, and it holds the server to PKCE.
 */
export async function startFakeGitHub(
  account: GitHubAccount,
  { domains, group }: { domains: string[]; group: string },
): Promise<FakeGitHub> {
  const clientSecret = randomUUID();
  const state = { account };
  const codes = new Map<string, { challenge: string; redirect: string; account: GitHubAccount }>();
  const tokens = new Map<string, GitHubAccount>();

  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === "/login/oauth/authorize") {
      const redirect = url.searchParams.get("redirect_uri") ?? "";
      if (url.searchParams.get("code_challenge_method") !== "S256") {
        json(400, { error: "invalid_request" });
        return;
      }
      const code = randomUUID();
      codes.set(code, {
        challenge: url.searchParams.get("code_challenge") ?? "",
        redirect,
        account: state.account,
      });
      const back = new URL(redirect);
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      response.writeHead(302, { Location: back.toString() });
      response.end();
      return;
    }
    if (url.pathname === "/login/oauth/access_token") {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const basic = Buffer.from(
          (request.headers.authorization ?? "").replace(/^Basic /, ""),
          "base64",
        ).toString("utf8");
        const authenticated =
          basic === `${clientId}:${clientSecret}` ||
          (form.get("client_id") === clientId && form.get("client_secret") === clientSecret);
        if (!authenticated) {
          json(401, { error: "invalid_client" });
          return;
        }
        const code = form.get("code") ?? "";
        const issued = codes.get(code);
        codes.delete(code);
        const challenge = createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url");
        if (
          !issued ||
          issued.challenge !== challenge ||
          issued.redirect !== form.get("redirect_uri")
        ) {
          json(400, { error: "invalid_grant" });
          return;
        }
        const token = randomUUID();
        tokens.set(token, issued.account);
        json(200, { access_token: token, token_type: "bearer" });
      });
      return;
    }
    if (url.pathname === "/user") {
      const known = tokens.get((request.headers.authorization ?? "").replace(/^Bearer /i, ""));
      if (known) json(200, { ...known, email_verified: true });
      else json(401, { message: "Bad credentials" });
      return;
    }
    json(404, { message: "Not Found" });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("the fake GitHub has no port");
  const origin = `http://127.0.0.1:${address.port}`;
  const stop = () =>
    new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });

  const client = managementClient();
  try {
    must(
      "adding the fake GitHub",
      await createAuthProvider({
        client,
        body: {
          slug,
          kind: "oauth2",
          icon: "github",
          display_name: "GitHub",
          domains,
          required_groups: [group],
          link_by_email: true,
          authorization_url: `${origin}/login/oauth/authorize`,
          token_url: `${origin}/login/oauth/access_token`,
          userinfo_url: `${origin}/user`,
          client_id: clientId,
          client_secret: clientSecret,
        },
      }),
    );
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    slug,
    get account() {
      return state.account;
    },
    set account(value: GitHubAccount) {
      state.account = value;
    },
    close: async (member) => {
      try {
        const { identities } = must(
          "reading who is linked to the fake GitHub",
          await listMemberIdentities({ client, path: { member } }),
        );
        for (const { id } of identities.filter(({ provider }) => provider === slug)) {
          must(
            "unlinking from the fake GitHub",
            await unlinkMemberIdentity({ client, path: { member, identity: id } }),
          );
        }
        must(
          "removing the fake GitHub",
          await deleteAuthProvider({ client, path: { provider: slug } }),
        );
      } finally {
        await stop();
      }
    },
  };
}
