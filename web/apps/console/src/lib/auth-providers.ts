import {
  type AuthProvider,
  type AuthProviderCreateWritable,
  type AuthProviderPatchWritable,
  completeAuthProviderCertificateRotation,
  createAuthProvider,
  deleteAuthProvider,
  disableAuthProvider,
  enableAuthProvider,
  getAuthProvider,
  listAuthProviders,
  rotateAuthProviderCertificate,
  testAuthProvider,
  updateAuthProvider,
} from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { ApiError, unwrap } from "./errors";
import { withinCodePoints } from "./forms";
import { ifMatch } from "./http";
import { violationMessage } from "./problem-messages";

/** Every query of the instance's auth providers, so a change invalidates by prefix. */
export const authProvidersKey = ["instance", "auth-providers"] as const;

/** The instance's auth providers, ordered by display name. */
export const authProvidersQuery = queryOptions<AuthProvider[]>({
  queryKey: authProvidersKey,
  queryFn: async () => (await unwrap(listAuthProviders())).items,
});

/** One auth provider by its slug. */
export function authProviderQuery(slug: string) {
  return queryOptions<AuthProvider>({
    queryKey: [...authProvidersKey, slug],
    queryFn: () => unwrap(getAuthProvider({ path: { provider: slug } })),
  });
}

/** The operations on auth providers, through the generated client. */
export const authProviderApi = {
  get: (slug: string) => unwrap(getAuthProvider({ path: { provider: slug } })),
  create: (body: AuthProviderCreateWritable) => unwrap(createAuthProvider({ body })),
  update: (provider: Pick<AuthProvider, "slug" | "version">, body: AuthProviderPatchWritable) =>
    unwrap(
      updateAuthProvider({
        path: { provider: provider.slug },
        body,
        headers: ifMatch(provider.version),
      }),
    ),
  remove: (slug: string) => unwrap(deleteAuthProvider({ path: { provider: slug } })),
  enable: (slug: string) => unwrap(enableAuthProvider({ path: { provider: slug } })),
  disable: (slug: string) => unwrap(disableAuthProvider({ path: { provider: slug } })),
  test: (slug: string) => unwrap(testAuthProvider({ path: { provider: slug } })),
  /** Starts a SAML provider's certificate rotation: the next key pair beside the current one. */
  rotate: (slug: string) => unwrap(rotateAuthProviderCertificate({ path: { provider: slug } })),
  /** Makes the next key pair current and destroys the retired one. */
  completeRotation: (slug: string) =>
    unwrap(completeAuthProviderCertificateRotation({ path: { provider: slug } })),
};

/** The scopes and claim names a provider is created with unless told otherwise. */
const defaultScopes = ["openid", "email", "profile"] as const;
export const defaultClaims = { email: "email", name: "name", groups: "groups" } as const;

/** The slug that cannot name a provider: `/sso/complete/…` finishes a sign-in. */
const reservedSlug = "complete";
const slugPattern = /^[a-z][a-z0-9_-]{0,63}$/;
const domainPattern = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** What a list typed into one field holds: its words, once each, in the order typed. */
export function wordsOf(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter((word) => word !== ""))];
}

/** A domain as the server stores it: lowercase, without a trailing dot. */
function domainOf(word: string): string {
  return word.toLowerCase().replace(/\.$/, "");
}

/** The domains a field holds, in the form the server stores them. */
export function domainsOf(text: string): string[] {
  return [...new Set(wordsOf(text).map(domainOf))];
}

/** An OIDC provider as its form holds it; lists are the text a member types. */
export type OidcProviderForm = {
  slug: string;
  display_name: string;
  issuer: string;
  client_id: string;
  /** Write-only: empty keeps the stored secret. */
  client_secret: string;
  scopes: string;
  claim_email: string;
  claim_name: string;
  claim_groups: string;
  domains: string;
  link_by_email: boolean;
  auto_provision: boolean;
  require_verified_email: boolean;
  /** Only a new provider chooses; an existing one is enabled and disabled apart. */
  enabled: boolean;
};

/** A new provider's form, or an existing one's, never carrying its secret. */
export function formOf(provider?: AuthProvider): OidcProviderForm {
  return {
    slug: provider?.slug ?? "",
    display_name: provider?.display_name ?? "",
    issuer: provider?.issuer ?? "",
    client_id: provider?.client_id ?? "",
    client_secret: "",
    scopes: provider?.scopes?.join(" ") ?? defaultScopes.join(" "),
    claim_email: provider?.claims?.email ?? defaultClaims.email,
    claim_name: provider?.claims?.name ?? defaultClaims.name,
    claim_groups: provider?.claims?.groups ?? defaultClaims.groups,
    domains: provider?.domains.join(" ") ?? "",
    link_by_email: provider?.link_by_email ?? false,
    auto_provision: provider?.auto_provision ?? false,
    require_verified_email: provider?.require_verified_email ?? true,
    enabled: provider?.enabled ?? false,
  };
}

/** The request that creates the provider a form describes. */
export function bodyOf(values: OidcProviderForm): AuthProviderCreateWritable {
  return {
    slug: values.slug.trim(),
    kind: "oidc",
    display_name: values.display_name.trim(),
    enabled: values.enabled,
    domains: domainsOf(values.domains),
    link_by_email: values.link_by_email,
    auto_provision: values.auto_provision,
    issuer: values.issuer.trim(),
    client_id: values.client_id.trim(),
    client_secret: values.client_secret,
    scopes: wordsOf(values.scopes),
    claims: {
      email: values.claim_email.trim(),
      name: values.claim_name.trim(),
      groups: values.claim_groups.trim(),
    },
    require_verified_email: values.require_verified_email,
  };
}

/** The names of the fields that differ between two versions of a provider, for the conflict banner. */
export function changedFieldNames(i18n: I18n, before: AuthProvider, after: AuthProvider): string[] {
  const differs = (a: unknown, b: unknown) =>
    JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
  const fields: [boolean, string][] = [
    [differs(before.display_name, after.display_name), i18n._(msg`Name`)],
    [differs(before.issuer, after.issuer), i18n._(msg`Issuer`)],
    [differs(before.client_id, after.client_id), i18n._(msg`Client ID`)],
    [before.client_secret_set !== after.client_secret_set, i18n._(msg`Client secret`)],
    [differs(before.scopes, after.scopes), i18n._(msg`Scopes`)],
    [differs(before.claims, after.claims), i18n._(msg`Claims`)],
    [
      differs(before.idp_metadata_url, after.idp_metadata_url) ||
        differs(before.sign_requests, after.sign_requests) ||
        differs(before.name_id_format, after.name_id_format),
      i18n._(msg`Metadata and requests`),
    ],
    [differs(before.domains, after.domains), i18n._(msg`Email domains`)],
    [before.link_by_email !== after.link_by_email, i18n._(msg`Link members by email`)],
    [before.auto_provision !== after.auto_provision, i18n._(msg`Create members on first sign-in`)],
    [
      before.require_verified_email !== after.require_verified_email,
      i18n._(msg`Require a verified email`),
    ],
    [before.enabled !== after.enabled, i18n._(msg`Enabled`)],
  ];
  return fields.filter(([changed]) => changed).map(([, name]) => name);
}

export function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * The request that changes provider into what a form describes: only the
 * properties that differ, so a save never overwrites what someone else
 * set, and a secret only when a new one was typed.
 */
export function patchOf(
  provider: AuthProvider,
  values: OidcProviderForm,
): AuthProviderPatchWritable {
  const patch: AuthProviderPatchWritable = {};
  const displayName = values.display_name.trim();
  if (displayName !== provider.display_name) patch.display_name = displayName;
  const domains = domainsOf(values.domains);
  if (!sameList(domains, provider.domains)) patch.domains = domains;
  if (values.link_by_email !== provider.link_by_email) patch.link_by_email = values.link_by_email;
  if (values.auto_provision !== provider.auto_provision) {
    patch.auto_provision = values.auto_provision;
  }
  const issuer = values.issuer.trim();
  if (issuer !== provider.issuer) patch.issuer = issuer;
  const clientId = values.client_id.trim();
  if (clientId !== provider.client_id) patch.client_id = clientId;
  if (values.client_secret !== "") patch.client_secret = values.client_secret;
  const scopes = wordsOf(values.scopes);
  if (!sameList(scopes, provider.scopes ?? [])) patch.scopes = scopes;
  const claims: NonNullable<AuthProviderPatchWritable["claims"]> = {};
  for (const [field, key] of [
    ["claim_email", "email"],
    ["claim_name", "name"],
    ["claim_groups", "groups"],
  ] as const) {
    const claim = values[field].trim();
    if (claim !== provider.claims?.[key]) claims[key] = claim;
  }
  if (Object.keys(claims).length > 0) patch.claims = claims;
  if (values.require_verified_email !== provider.require_verified_email) {
    patch.require_verified_email = values.require_verified_email;
  }
  return patch;
}

/** The JSON Pointer of each field of the form in the request body. */
export const pointerOf = {
  slug: "/slug",
  display_name: "/display_name",
  issuer: "/issuer",
  client_id: "/client_id",
  client_secret: "/client_secret",
  scopes: "/scopes",
  claim_email: "/claims/email",
  claim_name: "/claims/name",
  claim_groups: "/claims/groups",
  domains: "/domains",
} as const satisfies Partial<Record<keyof OidcProviderForm, string>>;

type PointedField = keyof typeof pointerOf;

/** Whether pointer is the field's or inside it, as `/domains/2` is inside `/domains`. */
export function within(pointer: string, field: string): boolean {
  return pointer === field || pointer.startsWith(`${field}/`);
}

/** The sentence for the server's violation of a field of the form, if it found one. */
export function fieldViolation(
  i18n: I18n,
  refusal: unknown,
  field: PointedField,
): string | undefined {
  if (!(refusal instanceof ApiError)) return undefined;
  const violation = refusal.violations.find((v) => within(v.pointer, pointerOf[field]));
  return violation ? violationMessage(i18n, violation) : undefined;
}

/** Whether the refusal's violations all sit on fields of the form, which then say it themselves. */
export function fieldsExplain(refusal: unknown): boolean {
  if (!(refusal instanceof ApiError) || refusal.violations.length === 0) return false;
  const fields = Object.values(pointerOf);
  return refusal.violations.every((v) => fields.some((field) => within(v.pointer, field)));
}

/** Whether value is an absolute http or https URL. */
function isHttpURL(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** A field holding an absolute http or https URL, asked for with required. */
export function httpURLField(i18n: I18n, required: string) {
  return z
    .string()
    .trim()
    .min(1, required)
    .refine(isHttpURL, i18n._(msg`Enter an absolute URL, such as https://login.example.com.`));
}

/**
 * The checks every kind of provider shares: its slug while it is new, its
 * name and its domains, in the words the server's violations are shown in.
 */
export function providerFields(i18n: I18n, { creating }: { creating: boolean }) {
  const violation = (pointer: string, code: string) =>
    violationMessage(i18n, { pointer, code, detail: "" });
  return {
    slug: creating
      ? z
          .string()
          .trim()
          .min(1, i18n._(msg`Enter a slug.`))
          .superRefine((value, ctx) => {
            if (value === reservedSlug) {
              ctx.addIssue({ code: "custom", message: violation("/slug", "reserved_slug") });
            } else if (!slugPattern.test(value)) {
              ctx.addIssue({ code: "custom", message: violation("/slug", "invalid_slug") });
            }
          })
      : z.string(),
    display_name: z
      .string()
      .trim()
      .min(1, i18n._(msg`Enter a name.`))
      .refine(
        (value) => withinCodePoints(value, 200),
        violation("/display_name", "invalid_display_name"),
      ),
    domains: z.string().superRefine((value, ctx) => {
      const domains = domainsOf(value);
      if (domains.length === 0) {
        ctx.addIssue({ code: "custom", message: i18n._(msg`Enter at least one email domain.`) });
      } else if (domains.some((domain) => !domainPattern.test(domain))) {
        ctx.addIssue({ code: "custom", message: violation("/domains/0", "invalid_domain") });
      }
    }),
    link_by_email: z.boolean(),
    auto_provision: z.boolean(),
    enabled: z.boolean(),
  };
}

/**
 * The form's checks before it asks the server, in the words the server's
 * violations are shown in. A provider that exists has its slug and keeps
 * its secret, so neither is asked for again, unless the issuer or the client
 * ID changes: the secret does not follow them.
 */
export function oidcFormSchema(
  i18n: I18n,
  { creating, stored }: { creating: boolean; stored?: AuthProvider },
) {
  return z
    .object({
      ...providerFields(i18n, { creating }),
      issuer: httpURLField(i18n, i18n._(msg`Enter the issuer's URL.`)),
      client_id: z
        .string()
        .trim()
        .min(1, i18n._(msg`Enter the client ID.`)),
      // Kept as typed on create and on edit alike, as the server stores it.
      client_secret: creating
        ? z.string().refine((value) => value.trim() !== "", i18n._(msg`Enter the client secret.`))
        : z.string(),
      scopes: z.string(),
      claim_email: z
        .string()
        .trim()
        .min(1, i18n._(msg`Enter a claim name.`)),
      claim_name: z
        .string()
        .trim()
        .min(1, i18n._(msg`Enter a claim name.`)),
      claim_groups: z
        .string()
        .trim()
        .min(1, i18n._(msg`Enter a claim name.`)),
      require_verified_email: z.boolean(),
    })
    .superRefine((values, context) => {
      // The stored secret was given for one issuer and client: it is not
      // sent to another, so the form asks for it again.
      if (
        stored !== undefined &&
        values.client_secret === "" &&
        (values.issuer.trim() !== stored.issuer || values.client_id.trim() !== stored.client_id)
      ) {
        context.addIssue({
          code: "custom",
          path: ["client_secret"],
          message: i18n._(
            msg`Enter the client secret again: it is stored for the current issuer and client ID only.`,
          ),
        });
      }
    });
}

/** The address that starts a sign-in through a provider, keeping where the member was going. */
export function signInStartPath(slug: string, returnTo?: string): string {
  const start = `/sso/${encodeURIComponent(slug)}/start`;
  return returnTo ? `${start}?return_to=${encodeURIComponent(returnTo)}` : start;
}

/**
 * The address that has the signed-in member prove through a provider who
 * they are, and then returns to the page they were on.
 */
export function reauthenticateStartPath(slug: string, returnTo: string): string {
  const query = new URLSearchParams({ intent: "reauthenticate", return_to: returnTo });
  return `/sso/${encodeURIComponent(slug)}/start?${query}`;
}
