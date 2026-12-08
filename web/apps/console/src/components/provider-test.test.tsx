import type { AuthProvider } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  oauth2Draft,
  oidcDraft,
  oidcProvider,
  presetDraft,
  samlDraft,
  samlProvider,
} from "@/test/auth-providers";
import { problem } from "@/test/fake-server";
import { openProviderPage, step, stepHeading } from "@/test/provider-page";

const discovery = {
  issuer: "https://login.acme.example",
  authorization_endpoint: "https://login.acme.example/auth",
  token_endpoint: "https://login.acme.example/token",
  jwks_uri: "https://login.acme.example/keys",
  code_challenge_methods_supported: ["S256", "plain"],
};

type Answer = ReturnType<typeof problem>;

/** Opens the page on its last step, with what a test of the connection answers. */
async function openTest(provider: AuthProvider, answer: Answer = { status: 200, body: discovery }) {
  const page = await openProviderPage(provider, {
    routes: { [`POST /instance/auth-providers/${provider.slug}/test`]: answer },
  });
  await page.user.click(stepHeading(provider.enabled ? "Test" : "Test and enable"));
  const test = within(step(/^Test/));
  return {
    ...page,
    test,
    run: () => page.user.click(test.getByRole("button", { name: "Test connection" })),
  };
}

describe("testing a provider's connection", () => {
  it("shows what the identity provider answered, and offers the test again", async () => {
    const { run, test } = await openTest(oidcProvider());

    await run();

    const answer = await test.findByText("Acme answered");
    expect(answer).toBeVisible();
    expect(test.getByText("https://login.acme.example/auth")).toBeVisible();
    expect(test.queryByText(/does not list the S256/)).toBeNull();
    expect(test.getByRole("button", { name: "Test again" })).toBeVisible();
  });

  it("warns of a provider that does not list S256", async () => {
    const { run, test } = await openTest(oidcProvider(), {
      status: 200,
      body: { ...discovery, code_challenge_methods_supported: ["plain"] },
    });

    await run();

    expect(await test.findByText(/does not list the S256 PKCE method/)).toBeVisible();
  });

  it("explains an identity provider that could not be reached", async () => {
    const { run, test } = await openTest(
      oidcProvider(),
      problem(502, "provider_unreachable", { failure: "dial tcp: connection refused" }),
    );

    await run();

    expect(await test.findByRole("alert")).toHaveTextContent(
      "The identity provider could not be reached or did not answer as expected: dial tcp: connection refused",
    );
  });

  it("says which of an OAuth 2.0 provider's addresses does not answer", async () => {
    const { run, test } = await openTest(
      oauth2Draft({ missing: ["client_id", "client_secret", "domains"] }),
      problem(502, "provider_unreachable", {
        authorization_url: { reachable: true, status: 200 },
        token_url: { reachable: false, failure: "no such host" },
        userinfo_url: { reachable: true, status: 401 },
      }),
    );

    await run();

    const alert = within(await test.findByRole("alert"));
    expect(alert.getByText("Not every address of Acme ID answered")).toBeVisible();
    expect(alert.getByRole("definition", { name: "Authorization URL" })).toHaveTextContent(
      "Answers · HTTP 200",
    );
    expect(alert.getByRole("definition", { name: "Token URL" })).toHaveTextContent(
      "Does not answer · no such host",
    );
  });

  it("shows what SAML metadata says", async () => {
    const { run, test } = await openTest(samlProvider(), {
      status: 200,
      body: {
        idp_entity_id: "https://idp.acme.example/",
        idp_sso_url: "https://idp.acme.example/sso/v2",
        idp_certificates: [{ sha256: "9f0a", not_after: "2030-01-01T00:00:00Z" }],
      },
    });

    await run();

    expect(await test.findByText("https://idp.acme.example/sso/v2")).toBeVisible();
    expect(test.getByText("9f0a")).toBeVisible();
    expect(test.queryByText(/PKCE/)).toBeNull();
  });

  it.each([
    ["an OIDC draft without its issuer", oidcDraft()],
    ["an OAuth 2.0 draft without its addresses", oauth2Draft()],
    ["a SAML draft without its metadata", samlDraft()],
  ])("waits for the addresses of %s", async (_, provider) => {
    const { run, test, server } = await openTest(provider);

    expect(test.getByRole("button", { name: "Test connection" })).toHaveAccessibleDescription(
      "Fill in the addresses in step 2 first.",
    );
    await run();
    expect(server.requests.some((request) => request.method === "POST")).toBe(false);
  });

  it("needs no client for a preset, whose addresses are known", async () => {
    const { run, test } = await openTest(presetDraft("google"));

    await run();
    expect(await test.findByText("Google answered")).toBeVisible();
  });

  it("forgets the answer once the settings it was for are saved", async () => {
    const { run, test, user } = await openTest(oidcProvider());
    await run();
    expect(await test.findByText("Acme answered")).toBeVisible();

    await user.click(stepHeading("Connection"));
    const connection = within(step(/^Connection/));
    await user.type(connection.getByLabelText("Client secret"), "again");
    await user.click(connection.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByText("Acme answered")).toBeNull());
  });
});
