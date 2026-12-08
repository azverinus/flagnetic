import type { AuthProvider } from "@flagnetic/api";
import { i18n } from "@lingui/core";
import { beforeEach, describe, expect, it } from "vitest";

import {
  oauth2Draft,
  oidcDraft,
  oidcProvider,
  presetDraft,
  presetReady,
  samlDraft,
  samlProvider,
} from "@/test/auth-providers";
import { activateForTests } from "@/test/render";

import {
  type AdmissionForm,
  admissionForm,
  admissionPatch,
  admissionSchema,
  type ConnectionForm,
  connectionForm,
  connectionPatch,
  connectionSchema,
  instanceAddress,
  pastedMetadata,
  spMetadataPath,
  stepLacks,
} from "./provider-settings";

beforeEach(() => activateForTests("en"));

/** The first message of each field the step's checks refuse. */
function messages(result: {
  error?: { issues: { path: PropertyKey[]; message: string }[] };
}): Record<string, string> {
  const found: Record<string, string> = {};
  for (const { path, message } of result.error?.issues ?? []) {
    found[String(path[0])] ??= message;
  }
  return found;
}

describe("the connection of a provider", () => {
  const edit = (provider: AuthProvider, changes: Partial<ConnectionForm>) => ({
    ...connectionForm(provider),
    ...changes,
  });
  const patch = (provider: AuthProvider, changes: Partial<ConnectionForm>) =>
    connectionPatch(provider, edit(provider, changes));
  const check = (provider: AuthProvider, changes: Partial<ConnectionForm>) =>
    messages(connectionSchema(i18n, provider).safeParse(edit(provider, changes)));

  it("sends nothing for a provider left as it is", () => {
    for (const provider of [
      oidcProvider(),
      oidcDraft(),
      oauth2Draft(),
      samlProvider(),
      samlDraft(),
      presetReady("github"),
    ]) {
      expect(patch(provider, {})).toEqual({});
    }
  });

  it("sends only what changed, trimmed, and the secret as it was typed", () => {
    expect(
      patch(oidcProvider(), {
        issuer: " https://id.acme.example ",
        client_secret: " s3cret ",
        scopes: "openid  email groups",
        claim_groups: "roles",
      }),
    ).toEqual({
      issuer: "https://id.acme.example",
      client_secret: " s3cret ",
      scopes: ["openid", "email", "groups"],
      claims: { groups: "roles" },
    });
  });

  it("sends of a preset the client alone: the server holds the rest", () => {
    expect(
      patch(presetDraft("github"), {
        client_id: "Ov23li",
        client_secret: "s3cret",
        token_url: "https://elsewhere.example/token",
        scopes: "repo",
        claim_email: "mail",
      }),
    ).toEqual({ client_id: "Ov23li", client_secret: "s3cret" });
  });

  it("sends the three addresses and the field names of an OAuth2 provider", () => {
    expect(
      patch(oauth2Draft(), {
        authorization_url: "https://id.acme.example/authorize",
        token_url: "https://id.acme.example/token",
        userinfo_url: "https://id.acme.example/me",
        claim_subject: "uid",
        issuer: "https://id.acme.example",
      }),
    ).toEqual({
      authorization_url: "https://id.acme.example/authorize",
      token_url: "https://id.acme.example/token",
      userinfo_url: "https://id.acme.example/me",
      claims: { subject: "uid" },
    });
  });

  it("names SAML metadata by the one source chosen, and only when it is new", () => {
    const pasted = samlProvider({ idp_metadata_url: undefined });
    expect(pastedMetadata(pasted)).toBe(true);
    expect(pastedMetadata(samlProvider())).toBe(false);
    expect(pastedMetadata(samlDraft())).toBe(false);
    expect(connectionForm(pasted).metadata_source).toBe("document");
    expect(patch(pasted, {})).toEqual({});
    expect(patch(pasted, { idp_metadata_xml: " <a/> " })).toEqual({ idp_metadata_xml: "<a/>" });
    expect(
      patch(pasted, { metadata_source: "url", idp_metadata_url: "https://idp.example/m" }),
    ).toEqual({ idp_metadata_url: "https://idp.example/m" });
    expect(patch(samlProvider(), { sign_requests: false, name_id_format: "emailAddress" })).toEqual(
      { sign_requests: false, name_id_format: "emailAddress" },
    );
  });

  it("lets a draft be saved in part, and asks for what is missing when there is nothing to save", () => {
    expect(check(oidcDraft(), { issuer: "https://id.acme.example" })).toEqual({});
    expect(check(oidcDraft(), {})).toEqual({
      issuer: "Enter the issuer's URL.",
      client_id: "Enter the client ID.",
      client_secret: "Enter the client secret.",
    });
    expect(Object.keys(check(oauth2Draft(), {}))).toEqual([
      "authorization_url",
      "token_url",
      "userinfo_url",
      "client_id",
      "client_secret",
    ]);
    expect(check(presetDraft("yandex"), {})).toEqual({
      client_id: "Enter the client ID.",
      client_secret: "Enter the client secret.",
    });
    expect(check(samlDraft(), {})).toEqual({
      idp_metadata_url: "Enter the URL of the identity provider's metadata.",
    });
    expect(check(samlDraft(), { metadata_source: "document" })).toEqual({
      idp_metadata_xml: "Paste the identity provider's metadata.",
    });
  });

  it("does not let a stored value be emptied", () => {
    expect(check(oidcProvider(), { issuer: "", client_secret: "again" })).toEqual({
      issuer: "Enter the issuer's URL.",
    });
    expect(check(samlProvider(), { idp_metadata_url: " " })).toEqual({
      idp_metadata_url: "Enter the URL of the identity provider's metadata.",
    });
    expect(check(samlProvider(), { metadata_source: "document" })).toEqual({
      idp_metadata_xml: "Paste the identity provider's metadata.",
    });
    expect(check(samlProvider({ idp_metadata_url: undefined }), {})).toEqual({});
  });

  it("asks for the secret again when it would go elsewhere or serve another client", () => {
    const again = (provider: AuthProvider, changes: Partial<ConnectionForm>) =>
      check(provider, changes).client_secret;
    expect(again(oidcProvider(), {})).toBeUndefined();
    expect(again(oidcProvider(), { issuer: "https://id.acme.example" })).toMatch(
      /current issuer and client ID only/,
    );
    expect(again(presetReady("github"), { client_id: "other" })).toMatch(/current client ID only/);
    const oauth2 = oauth2Draft({
      token_url: "https://id.acme.example/token",
      client_id: "flagnetic",
      client_secret_set: true,
    });
    expect(again(oauth2, { token_url: "https://id.other.example/token" })).toMatch(
      /current token URL and client ID only/,
    );
    expect(again(oauth2, { userinfo_url: "https://id.acme.example/me" })).toBeUndefined();
    expect(again(oidcProvider(), { client_id: "other", client_secret: "s3cret" })).toBeUndefined();
    expect(again(oidcProvider(), { client_secret: "  " })).toBe("Enter the client secret.");
  });

  it("refuses an address that is no URL, and an empty claim name", () => {
    expect(check(oauth2Draft(), { token_url: "id.acme.example", claim_email: "" })).toEqual({
      token_url: "Enter an absolute URL, such as https://login.example.com.",
      claim_email: "Enter a field name.",
    });
    expect(check(oidcProvider(), { claim_name: "" })).toEqual({
      claim_name: "Enter a claim name.",
    });
    expect(check(samlProvider(), { claim_groups: "" })).toEqual({
      claim_groups: "Enter an attribute name.",
    });
  });
});

describe("who may sign in through a provider", () => {
  const edit = (provider: AuthProvider, changes: Partial<AdmissionForm>) => ({
    ...admissionForm(provider),
    ...changes,
  });
  const patch = (provider: AuthProvider, changes: Partial<AdmissionForm>) =>
    admissionPatch(provider, edit(provider, changes));
  const check = (provider: AuthProvider, changes: Partial<AdmissionForm>) =>
    messages(admissionSchema(i18n, provider).safeParse(edit(provider, changes)));

  it("sends only what changed, the word still being typed included", () => {
    expect(patch(oidcProvider(), {})).toEqual({});
    expect(
      patch(oidcProvider(), {
        domains: { items: ["acme.example"], typing: "*.ACME.example" },
        required_groups: { items: [], typing: " Sales, EMEA " },
        auto_provision: true,
        link_by_email: true,
        require_verified_email: false,
      }),
    ).toEqual({
      domains: ["acme.example", "*.acme.example"],
      required_groups: ["Sales, EMEA"],
      auto_provision: true,
      link_by_email: true,
      require_verified_email: false,
    });
  });

  it("empties the required groups, and never names what a preset fixes", () => {
    expect(
      patch(presetReady("github", { required_groups: ["acme"] }), {
        required_groups: { items: [], typing: "" },
        require_verified_email: false,
      }),
    ).toEqual({ required_groups: [] });
    expect(patch(presetReady("yandex"), { require_verified_email: false })).toEqual({
      require_verified_email: false,
    });
  });

  it("asks for a domain, and refuses one the server would", () => {
    const none = { items: [], typing: "" };
    expect(check(oidcDraft(), {})).toEqual({ domains: "Enter at least one email domain." });
    expect(check(oidcDraft(), { auto_provision: true })).toEqual({});
    expect(check(oidcProvider(), { domains: none })).toEqual({
      domains: "Enter at least one email domain.",
    });
    expect(check(oidcDraft(), { domains: { items: [], typing: "acme" } }).domains).toMatch(
      /host names/,
    );
    expect(check(oidcDraft(), { domains: { items: [], typing: "acme.example" } })).toEqual({});
  });
});

describe("what a saved step still lacks", () => {
  it("is told by the step each missing field belongs to", () => {
    const draft = oidcDraft({ missing: ["domains"] });
    expect(stepLacks(draft, 2)).toBe(false);
    expect(stepLacks(draft, 3)).toBe(true);
  });
});

describe("the addresses of the instance", () => {
  it("are read from what the provider is registered with", () => {
    expect(instanceAddress(presetDraft("github"))).toBe("https://flags.example");
    expect(instanceAddress(presetDraft("github", { redirect_uri: undefined }))).toBeUndefined();
    expect(spMetadataPath("acme")).toBe("/sso/acme/metadata");
  });
});
