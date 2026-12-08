import type { AuthProvider } from "@flagnetic/api";

const registered = (slug: string) => `https://flags.example/sso/${slug}`;

const common = {
  id: "0192f0c4-0000-7000-8000-000000000010",
  enabled: false,
  complete: true,
  missing: [],
  experimental_feature: null,
  member_count: 0,
  domains: ["acme.example"],
  link_by_email: false,
  auto_provision: false,
  required_groups: [],
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
  version: 3,
} as const;

/** An OIDC provider with everything set, enabled. */
export function oidcProvider(changes: Partial<AuthProvider> = {}): AuthProvider {
  const slug = changes.slug ?? "acme";
  return {
    ...common,
    missing: [],
    domains: ["acme.example"],
    required_groups: [],
    slug,
    kind: "oidc",
    icon: "key",
    display_name: "Acme",
    enabled: true,
    enabled_at: "2026-11-02T00:00:00Z",
    issuer: "https://login.acme.example",
    client_id: "flagnetic",
    client_secret_set: true,
    scopes: ["openid", "email", "profile"],
    claims: { email: "email", name: "name", groups: "groups" },
    require_verified_email: true,
    redirect_uri: `${registered(slug)}/callback`,
    ...changes,
  };
}

/** What a provider created a moment ago lacks: nothing but its name is known. */
const unset = { complete: false, domains: [] as string[], enabled: false, enabled_at: undefined };

/** An OIDC provider as New provider leaves it. */
export function oidcDraft(changes: Partial<AuthProvider> = {}): AuthProvider {
  return oidcProvider({
    ...unset,
    missing: ["issuer", "client_id", "client_secret", "domains"],
    issuer: undefined,
    client_id: undefined,
    client_secret_set: false,
    version: 1,
    ...changes,
  });
}

const presets = {
  github: { kind: "oauth2", display_name: "GitHub" },
  google: { kind: "oidc", display_name: "Google" },
  yandex: { kind: "oauth2", display_name: "Yandex" },
} as const;

/** A preset's provider as New provider leaves it: its addresses are known, its client is not. */
export function presetDraft(
  preset: keyof typeof presets,
  changes: Partial<AuthProvider> = {},
): AuthProvider {
  return oidcDraft({
    slug: preset,
    preset,
    icon: preset,
    experimental_feature: preset,
    missing: ["client_id", "client_secret", "domains"],
    ...presets[preset],
    ...changes,
  });
}

/** A preset's provider with everything set and not enabled. */
export function presetReady(
  preset: keyof typeof presets,
  changes: Partial<AuthProvider> = {},
): AuthProvider {
  return presetDraft(preset, {
    complete: true,
    missing: [],
    domains: ["acme.example"],
    client_id: "Ov23li",
    client_secret_set: true,
    ...changes,
  });
}

/** An OAuth2 provider without a preset, as New provider leaves it. */
export function oauth2Draft(changes: Partial<AuthProvider> = {}): AuthProvider {
  return oidcDraft({
    slug: "acme-id",
    kind: "oauth2",
    display_name: "Acme ID",
    experimental_feature: "oauth2",
    missing: [
      "authorization_url",
      "token_url",
      "userinfo_url",
      "client_id",
      "client_secret",
      "domains",
    ],
    scopes: [],
    claims: {
      subject: "id",
      email: "email",
      email_verified: "email_verified",
      name: "name",
      groups: "groups",
    },
    ...changes,
  });
}

const samlOnly = {
  kind: "saml",
  icon: "shield",
  display_name: "Acme SAML",
  issuer: undefined,
  client_id: undefined,
  client_secret_set: undefined,
  scopes: undefined,
  require_verified_email: undefined,
  redirect_uri: undefined,
  sign_requests: true,
  name_id_format: "unspecified",
  sp_certificates: [{ status: "current", sha256: "7cd2", not_after: "2029-09-02T00:00:00Z" }],
  rotation_pending: false,
} as const satisfies Partial<AuthProvider>;

/** A SAML provider whose metadata is fetched from a URL, enabled. */
export function samlProvider(changes: Partial<AuthProvider> = {}): AuthProvider {
  const slug = changes.slug ?? "acme-saml";
  return oidcProvider({
    ...samlOnly,
    sp_certificates: [...samlOnly.sp_certificates],
    slug,
    acs_url: `${registered(slug)}/acs`,
    entity_id: `${registered(slug)}/metadata`,
    metadata_url: `${registered(slug)}/metadata`,
    idp_metadata_url: "https://idp.acme.example/metadata",
    idp_metadata_refreshed_at: "2026-12-01T04:00:00Z",
    idp_entity_id: "https://idp.acme.example/",
    idp_sso_url: "https://idp.acme.example/sso",
    idp_certificates: [{ sha256: "4b1e", not_after: "2028-08-14T00:00:00Z" }],
    ...changes,
  });
}

/** A SAML provider as New provider leaves it. */
export function samlDraft(changes: Partial<AuthProvider> = {}): AuthProvider {
  return samlProvider({
    ...unset,
    missing: ["idp_metadata", "domains"],
    idp_metadata_url: undefined,
    idp_metadata_refreshed_at: undefined,
    idp_entity_id: undefined,
    idp_sso_url: undefined,
    idp_certificates: undefined,
    version: 1,
    ...changes,
  });
}
