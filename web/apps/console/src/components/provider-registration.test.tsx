import type { AuthProvider } from "@flagnetic/api";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import {
  oauth2Draft,
  oidcDraft,
  presetDraft,
  samlDraft,
  samlProvider,
} from "@/test/auth-providers";
import { renderWithProviders } from "@/test/render";

import { ProviderRegistration, RegistrationTitle } from "./provider-registration";

const show = (provider: AuthProvider) => {
  const user = userEvent.setup();
  renderWithProviders(
    <>
      <h2>
        <RegistrationTitle provider={provider} />
      </h2>
      <ProviderRegistration provider={provider} />
    </>,
  );
  return user;
};

describe("registering the instance at the provider", () => {
  it.each([
    [
      "github",
      "Register this instance at GitHub",
      "New OAuth app at GitHub",
      "https://github.com/settings/applications/new",
      "Copy Authorization callback URL",
    ],
    [
      "google",
      "Register this instance at Google",
      "Clients in Google Cloud",
      "https://console.cloud.google.com/auth/clients",
      "Copy Authorized redirect URIs",
    ],
    [
      "yandex",
      "Register this instance at Yandex",
      "New app at Yandex OAuth",
      "https://oauth.yandex.ru/client/new/id/",
      "Copy Redirect URI",
    ],
  ] as const)(
    "links to where an app is registered at %s, with the address to register",
    async (preset, title, link, href, copy) => {
      const user = show(presetDraft(preset));

      expect(screen.getByRole("heading", { name: title })).toBeVisible();
      expect(screen.getByRole("link", { name: new RegExp(`^${link}`) })).toHaveAttribute(
        "href",
        href,
      );
      await user.click(screen.getByRole("button", { name: copy }));
      expect(await navigator.clipboard.readText()).toBe(
        `https://flags.example/sso/${preset}/callback`,
      );
    },
  );

  it("gives GitHub the instance's own address as the homepage", async () => {
    const user = show(presetDraft("github"));

    await user.click(screen.getByRole("button", { name: "Copy Homepage URL" }));
    expect(await navigator.clipboard.readText()).toBe("https://flags.example");
  });

  it.each([
    ["OpenID Connect", oidcDraft(), "https://flags.example/sso/acme/callback"],
    ["OAuth 2.0", oauth2Draft(), "https://flags.example/sso/acme-id/callback"],
  ])("gives %s the redirect URI", async (_, provider, uri) => {
    const user = show(provider);

    expect(
      screen.getByRole("heading", { name: "Register this instance at the identity provider" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Copy Redirect URI" }));
    expect(await navigator.clipboard.readText()).toBe(uri);
  });

  it("gives SAML its addresses, and the metadata to download once the provider is enabled", async () => {
    const user = show(samlProvider());

    await user.click(screen.getByRole("button", { name: "Copy ACS URL (reply URL)" }));
    expect(await navigator.clipboard.readText()).toBe("https://flags.example/sso/acme-saml/acs");
    await user.click(screen.getByRole("button", { name: "Copy Entity ID (audience)" }));
    expect(await navigator.clipboard.readText()).toBe(
      "https://flags.example/sso/acme-saml/metadata",
    );
    await user.click(screen.getByRole("button", { name: "Copy SP metadata URL" }));
    expect(await navigator.clipboard.readText()).toBe(
      "https://flags.example/sso/acme-saml/metadata",
    );
    const download = screen.getByRole("link", { name: "Download SP metadata" });
    expect(download).toHaveAttribute("href", "/sso/acme-saml/metadata");
    expect(download).toHaveAttribute("download", "acme-saml-sp-metadata.xml");
  });

  it("says a SAML draft's metadata is served only once it is enabled", () => {
    show(samlDraft());

    expect(
      screen.getByText(/serves the SP metadata only while the provider is enabled/),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: "Download SP metadata" })).toBeNull();
  });

  it.each([
    ["OpenID Connect", oidcDraft({ redirect_uri: undefined })],
    ["SAML", samlDraft({ acs_url: undefined, entity_id: undefined, metadata_url: undefined })],
  ])("says the addresses of %s need the instance's public address", (_, provider) => {
    show(provider);

    expect(screen.getByText(/FLAGNETIC_BASE_URL/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Copy/ })).toBeNull();
  });
});
