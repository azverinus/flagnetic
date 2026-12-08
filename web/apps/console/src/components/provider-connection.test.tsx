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

async function openConnection(
  provider: AuthProvider,
  options?: Parameters<typeof openProviderPage>[1],
) {
  const page = await openProviderPage(provider, options);
  const heading = stepHeading("Connection");
  if (heading.getAttribute("aria-expanded") !== "true") await page.user.click(heading);
  return { ...page, connection: within(step(/^Connection/)) };
}

describe("a provider's connection", () => {
  it.each(["github", "google", "yandex"] as const)(
    "asks %s for the client alone: the preset brings the rest",
    async (preset) => {
      const { connection } = await openConnection(presetDraft(preset));

      expect(connection.getByLabelText(/^Client ID/)).toBeVisible();
      expect(connection.getByLabelText(/^Client secret/)).toBeVisible();
      expect(connection.getAllByText("needed to enable")).toHaveLength(2);
      for (const name of [/^Issuer/, /URL/, /Scopes/]) {
        expect(connection.queryByLabelText(name)).toBeNull();
      }
    },
  );

  it("saves an OpenID Connect draft's issuer and client, a part at a time", async () => {
    const { connection, user, sent } = await openConnection(oidcDraft());

    await user.type(connection.getByLabelText(/^Issuer/), "https://login.acme.example");
    await user.click(connection.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(sent).toEqual([{ issuer: "https://login.acme.example" }]));
    expect(connection.getAllByText("needed to enable")).toHaveLength(2);
  });

  it("asks for something before it saves an empty draft step", async () => {
    const { connection, user, sent } = await openConnection(oidcDraft());

    await user.click(connection.getByRole("button", { name: "Save and continue" }));

    expect(await connection.findAllByText(/^Enter /)).toHaveLength(3);
    expect(sent).toEqual([]);
  });

  it("refuses an address that is not one", async () => {
    const { connection, user, sent } = await openConnection(oidcDraft());

    await user.type(connection.getByLabelText(/^Issuer/), "login.acme.example");
    await user.click(connection.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(connection.getByLabelText(/^Issuer/)).toBeInvalid());
    expect(sent).toEqual([]);
  });

  it("folds the scopes and claim names, and unfolds them on one that is refused", async () => {
    const { connection, user } = await openConnection(oidcProvider(), {
      routes: {
        "PATCH /instance/auth-providers/acme": problem(422, "invalid_auth_provider", {
          errors: [{ pointer: "/scopes/1", code: "invalid_scope", detail: "a scope has no space" }],
        }),
      },
    });

    const rarely = connection.getByText("Scopes and claim names").closest("details")!;
    expect(rarely.open).toBe(false);
    await user.click(connection.getByText("Scopes and claim names"));
    await user.type(connection.getByLabelText("Scopes"), " groups");
    await user.click(connection.getByText("Scopes and claim names"));
    await user.click(connection.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(connection.getByLabelText("Scopes")).toBeInvalid());
    expect(rarely.open).toBe(true);
  });

  it("keeps a claim name in sight while it is corrected", async () => {
    const { connection, user } = await openConnection(oidcProvider());

    const title = connection.getByText("Scopes and claim names");
    await user.click(title);
    const claim = connection.getByLabelText("Email claim");
    await user.clear(claim);
    await user.click(connection.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(claim).toBeInvalid());
    await user.type(claim, "upn");

    await waitFor(() => expect(claim).toBeValid());
    expect(title.closest("details")!.open).toBe(true);
    await user.click(title);
    expect(title.closest("details")!.open).toBe(false);
  });

  it("asks for the secret again when the client changes, and never shows the stored one", async () => {
    const { connection, user, sent } = await openConnection(oidcProvider());

    const secret = connection.getByLabelText("Client secret");
    expect(secret).toHaveValue("");
    expect(secret).toHaveAccessibleDescription("Leave it empty to keep the stored one");
    await user.type(connection.getByLabelText("Client ID"), "-two");
    await user.click(connection.getByRole("button", { name: "Save" }));

    expect(
      await connection.findByText(/it is stored for the current issuer and client ID only/),
    ).toBeVisible();
    expect(sent).toEqual([]);
  });

  it("waits for an edit on a provider that is set up", async () => {
    const { connection, user } = await openConnection(oidcProvider());

    expect(connection.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(connection.getByLabelText("Client secret"), "s3cret");
    expect(connection.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("asks OAuth 2.0 for its three addresses and where the person is in the answer", async () => {
    const { connection, user, sent } = await openConnection(oauth2Draft());

    for (const [label, value] of [
      [/^Authorization URL/, "https://id.acme.example/authorize"],
      [/^Token URL/, "https://id.acme.example/token"],
      [/^User info URL/, "https://id.acme.example/me"],
      [/^Client ID/, "flagnetic"],
      [/^Client secret/, "s3cret"],
      ["Scopes", "email profile"],
    ] as const) {
      await user.type(connection.getByLabelText(label), value);
    }
    const person = within(
      connection.getByRole("group", { name: "Where to find the person in the user info answer" }),
    );
    await user.clear(person.getByLabelText("Account ID"));
    await user.type(person.getByLabelText("Account ID"), "uid");
    await user.click(connection.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      authorization_url: "https://id.acme.example/authorize",
      token_url: "https://id.acme.example/token",
      userinfo_url: "https://id.acme.example/me",
      client_id: "flagnetic",
      client_secret: "s3cret",
      scopes: ["email", "profile"],
      claims: { subject: "uid" },
    });
  });

  it("takes SAML metadata by its URL or as a pasted document", async () => {
    const { connection, user, sent } = await openConnection(samlDraft());

    expect(connection.getByRole("radio", { name: /^Fetch from a URL/ })).toBeChecked();
    expect(connection.getByLabelText(/^Metadata URL/)).toBeVisible();
    await user.click(connection.getByRole("radio", { name: /^Paste the document/ }));
    await user.type(connection.getByLabelText(/^Metadata/), "<EntityDescriptor/>");
    await user.click(connection.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(sent).toEqual([{ idp_metadata_xml: "<EntityDescriptor/>" }]));
  });

  it("shows what SAML metadata said and when it was last read", async () => {
    const { connection } = await openConnection(samlProvider());

    expect(connection.getByText("https://idp.acme.example/")).toBeVisible();
    expect(connection.getByText("https://idp.acme.example/sso")).toBeVisible();
    expect(connection.getByText("4b1e")).toBeVisible();
    expect(connection.getByText(/Dec 1, 2026/)).toBeVisible();
  });

  it("keeps pasted SAML metadata that is not shown again", async () => {
    const { connection } = await openConnection(samlProvider({ idp_metadata_url: undefined }));

    expect(connection.getByRole("radio", { name: /^Paste the document/ })).toBeChecked();
    expect(connection.getByLabelText("Metadata")).toHaveAccessibleDescription(
      "The pasted metadata is stored and not shown again; leave it empty to keep it",
    );
  });

  it("says what the server refused under the field, and the rest above Save", async () => {
    const { connection, user } = await openConnection(oidcDraft(), {
      routes: {
        "PATCH /instance/auth-providers/acme": problem(422, "invalid_auth_provider", {
          errors: [{ pointer: "/issuer", code: "invalid_url", detail: "no such host" }],
        }),
      },
    });

    await user.type(connection.getByLabelText(/^Issuer/), "https://login.acme.example");
    await user.click(connection.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(connection.getByLabelText(/^Issuer/)).toBeInvalid());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
