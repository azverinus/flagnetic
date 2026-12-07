import type {
  AuthMethods,
  LinkedIdentity,
  Member,
  MemberAuthMethods,
  Passkey,
} from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeServer, problem, reply, type Route } from "@/test/fake-server";
import { passkey } from "@/test/passkeys";
import { renderWithRouter, signedInClient } from "@/test/render";

import { MemberPasskeys } from "./member-passkeys";

const mira: Member = {
  id: "m1",
  email: "mira@northwind.example",
  display_name: "Mira Kovač",
  status: "active",
  instance_admin: false,
  provider: null,
  created_at: "2025-02-14T09:00:00Z",
  last_sign_in_at: null,
  project_count: 2,
};

const okta: LinkedIdentity = {
  id: "id-okta",
  provider: "okta",
  provider_name: "Okta",
  kind: "oidc",
  provider_enabled: true,
  subject: "00u7",
  linked_at: "2026-10-21T10:00:00Z",
};

type Holds = {
  items?: Passkey[] | (() => Passkey[]);
  methods?: MemberAuthMethods;
  signIn?: Partial<AuthMethods>;
  routes?: Partial<Record<Route, Parameters<typeof fakeServer>[0][Route]>>;
};

const nothingElse: MemberAuthMethods = { password: { set: false }, identities: [] };

async function show(
  { items = [], methods = nothingElse, signIn, routes }: Holds,
  member: Member = mira,
  self = false,
  client = signedInClient(),
) {
  const server = fakeServer({
    "GET /members/m1/passkeys": () =>
      reply({ items: typeof items === "function" ? items() : items }),
    "GET /members/m1/identities": reply(methods),
    "GET /auth/methods": reply({
      local_login_enabled: true,
      password_reset_available: false,
      providers: [],
      ...signIn,
    }),
    ...routes,
  });
  await renderWithRouter(() => <MemberPasskeys member={member} self={self} />, "/", client);
  return { server, user: userEvent.setup() };
}

const noWayIn = "Mira Kovač has no way to sign in now";
const iphone = passkey("p2", "iPhone");
const macbook = passkey("p1", "MacBook Pro");

afterEach(() => vi.unstubAllGlobals());

describe("a member's passkeys, for an instance admin", () => {
  describe("while they are switched off", () => {
    const off = () => signedInClient("ada", { experimental_features: [] });

    it("are absent, and are not read", async () => {
      const password = { password: { set: true }, identities: [] };
      const { server } = await show({ items: [macbook], methods: password }, mira, false, off());
      await waitFor(() => expect(server.requests).toHaveLength(2));
      expect(server.requests.map(({ url }) => url).join()).not.toContain("passkeys");
      expect(document.body).not.toHaveTextContent(/passkey|experimental/i);
      expect(screen.queryByText(noWayIn)).not.toBeInTheDocument();
    });

    it("leave the way back for a member whom nothing else signs in", async () => {
      await show({ items: [macbook] }, mira, false, off());
      expect(await screen.findByText(noWayIn)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Issue a password reset link" })).toBeVisible();
      expect(document.body).not.toHaveTextContent(/passkey/i);
    });
  });

  it("are the rows the member sees, each with its removal, confirmed first", async () => {
    let items = [macbook, iphone];
    const { user } = await show({
      items: () => items,
      methods: { password: { set: true }, identities: [] },
      routes: {
        "DELETE /members/m1/passkeys/p2": () => {
          items = [macbook];
          return { status: 204 };
        },
      },
    });
    const list = await screen.findByRole("list", { name: "The passkeys of Mira Kovač" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Experimental")).toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: "Remove iPhone" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove “iPhone”" });
    expect(dialog).toHaveTextContent("It stops working for Mira Kovač at once");
    expect(dialog).not.toHaveTextContent("This is their only way in");
    await user.click(within(dialog).getByRole("button", { name: "Remove passkey" }));

    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
    expect(screen.queryByText(noWayIn)).not.toBeInTheDocument();
  });

  it("are all removed at once, with a warning and then the way back when they were the only way in", async () => {
    let items = [macbook, iphone];
    const { user } = await show({
      items: () => items,
      routes: {
        "DELETE /members/m1/passkeys": () => {
          items = [];
          return { status: 204 };
        },
        "POST /members/m1/password-reset": reply(
          {
            url: "https://flags.example.com/password-reset/abc",
            expires_at: "2026-12-07T13:00:00Z",
          },
          201,
        ),
      },
    });

    await user.click(await screen.findByRole("button", { name: "Remove all" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Remove every passkey of Mira Kovač",
    });
    expect(dialog).toHaveTextContent("Their 2 passkeys stop working at once");
    expect(dialog).toHaveTextContent("This is their only way in");
    await user.click(within(dialog).getByRole("button", { name: "Remove 2 passkeys" }));

    const advice = await screen.findByRole("status");
    expect(advice).toHaveTextContent(noWayIn);
    expect(screen.getByText("Mira Kovač holds no passkey.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove all" })).not.toBeInTheDocument();

    // The advice does what it says.
    await user.click(within(advice).getByRole("button", { name: "Issue a password reset link" }));
    const issuing = await screen.findByRole("dialog", {
      name: "Issue a password reset link for Mira Kovač",
    });
    await user.click(within(issuing).getByRole("button", { name: "Issue link" }));
    expect(
      await screen.findByRole("dialog", { name: "A password reset link for Mira Kovač" }),
    ).toBeInTheDocument();
  });

  it.each<[string, Partial<Member>, Holds]>([
    ["holds a password", {}, { methods: { password: { set: true }, identities: [] } }],
    [
      "linked an enabled provider",
      {},
      { methods: { password: { set: false }, identities: [okta] } },
    ],
    ["has not accepted their invitation", { status: "invited" }, {}],
    ["is deactivated", { status: "deactivated" }, {}],
    ["is provisioned, and signs in through their directory's provider", { provider: "okta" }, {}],
    ["could not use a password", {}, { signIn: { local_login_enabled: false } }],
    [
      "signs in through the provider their domain is enforced to",
      {},
      {
        signIn: {
          enforced_provider: { slug: "okta", display_name: "Okta", kind: "oidc", icon: "okta" },
        },
      },
    ],
  ])("advise no reset link for a member who %s", async (_, extra, holds) => {
    await show(holds, { ...mira, ...extra });

    expect(await screen.findByText("Mira Kovač holds no passkey.")).toBeInTheDocument();
    expect(screen.queryByText(noWayIn)).not.toBeInTheDocument();
  });

  it("advise one for a member whose only identity is at a disabled provider", async () => {
    await show({
      methods: { password: { set: false }, identities: [{ ...okta, provider_enabled: false }] },
    });

    expect(await screen.findByText(noWayIn)).toBeInTheDocument();
  });

  it("say when the instance has none", async () => {
    await show({
      methods: { password: { set: true }, identities: [] },
      routes: { "GET /members/m1/passkeys": problem(409, "passkeys_unavailable") },
    });

    expect(await screen.findByText(/Passkeys are unavailable on this instance/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Remove all" })).not.toBeInTheDocument();
  });

  it("keep an instance admin's own last way in, once they confirmed it is them", async () => {
    let fresh = false;
    const { user } = await show(
      {
        items: [macbook],
        routes: {
          "GET /me/passkeys": reply({ items: [] }),
          "GET /me/identities": reply({ password: { set: true }, identities: [] }),
          "POST /me/reauthenticate": () => {
            fresh = true;
            return { status: 204 };
          },
          "DELETE /members/m1/passkeys": () =>
            fresh ? problem(409, "last_auth_method") : problem(403, "reauthentication_required"),
        },
      },
      mira,
      true,
    );

    await user.click(await screen.findByRole("button", { name: "Remove all" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove all your passkeys" });
    await user.click(within(dialog).getByRole("button", { name: "Remove 1 passkey" }));
    const confirming = await screen.findByRole("dialog", { name: "Confirm it is you" });
    await user.type(within(confirming).getByLabelText("Password"), "correct horse{Enter}");

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Not removed: your passkeys are your last way in");
    // It would be removed with the others.
    expect(alert).not.toHaveTextContent("Add another passkey");
  });
});
