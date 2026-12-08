import {
  type AuthProvider,
  type AuthProviderCreateWritable,
  type AuthProviderKind,
  type AuthProviderPatchWritable,
  type AuthProviderPreset,
  completeAuthProviderCertificateRotation,
  createAuthProvider,
  deleteAuthProvider,
  disableAuthProvider,
  enableAuthProvider,
  type ExperimentalFeatureName,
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

/** What an instance admin chooses a provider to be: a preset, or the protocol it speaks. */
export type ProviderType = AuthProviderPreset | AuthProviderKind;

/** The presets, in the order they are offered. */
export const presetTypes = ["github", "google", "yandex"] as const satisfies ProviderType[];

/** The protocols a provider without a preset speaks, in the order they are offered. */
export const protocolTypes = ["oidc", "oauth2", "saml"] as const satisfies ProviderType[];

/** What the provider was created as. */
export function providerType(provider: Pick<AuthProvider, "kind" | "preset">): ProviderType {
  return provider.preset ?? provider.kind;
}

/** Whether the type is a preset, whose addresses, scopes and field names the server holds. */
export function isPreset(type: ProviderType): type is AuthProviderPreset {
  return (presetTypes as readonly ProviderType[]).includes(type);
}

/** The experimental feature a type belongs to, which must be on to offer it; none for the others. */
export function featureOfType(type: ProviderType): ExperimentalFeatureName | null {
  return type === "oidc" || type === "saml" ? null : type;
}

/**
 * Whether the identity provider can say which groups a person is in. Google
 * and Yandex ID never do, so a required group there would refuse everybody.
 */
export function sendsGroups(type: ProviderType): boolean {
  return type !== "google" && type !== "yandex";
}

/**
 * Whether requiring a verified email is the admin's to decide: GitHub and
 * Google are asked for verified addresses alone, and SAML has no such notion.
 */
export function choosesVerifiedEmail(type: ProviderType): boolean {
  return type === "oidc" || type === "oauth2" || type === "yandex";
}

/**
 * Whether no address the provider sends can count as verified. Yandex ID
 * never says that one is; elsewhere the standard verification speaks of the
 * standard email claim alone, so it says nothing of an address read from
 * another claim, which people may be able to set themselves. Only plain
 * OAuth2 can name a verification of its own for that one.
 */
export function neverVerifiesEmail(
  provider: Pick<AuthProvider, "kind" | "preset" | "claims">,
): boolean {
  const type = providerType(provider);
  if (type === "yandex") return true;
  if (type !== "oidc" && type !== "oauth2") return false;
  const { email = "email", email_verified: verification = "email_verified" } =
    provider.claims ?? {};
  return email !== "email" && (type === "oidc" || verification === "email_verified");
}

/**
 * Whether the provider, complete as it is, lets nobody new in: it requires a
 * group or a verified email that it never sends.
 */
export function admitsNobodyNew(provider: AuthProvider): boolean {
  return (
    (provider.required_groups.length > 0 && !sendsGroups(providerType(provider))) ||
    (provider.require_verified_email !== false && neverVerifiesEmail(provider))
  );
}

/** Where a provider is in its life, as its row and its page say it. */
export type ProviderState = "draft" | "enabled" | "disabled" | "feature_off";

/**
 * Where the provider is in its life. The server does not say whether a
 * disabled provider was ever enabled, so it is a draft while it lacks
 * something or nobody has signed in through it.
 */
export function providerState(
  provider: AuthProvider,
  features: readonly ExperimentalFeatureName[],
): ProviderState {
  const feature = provider.experimental_feature;
  if (feature !== null && !features.includes(feature)) return "feature_off";
  if (provider.enabled) return "enabled";
  const used = provider.member_count > 0 || provider.last_sign_in_at !== undefined;
  return provider.complete && used ? "disabled" : "draft";
}

/** The steps of a provider's setup, as its page numbers them. */
export type GuideStepNumber = 1 | 2 | 3 | 4 | 5;

/** What each type needs before it can be enabled, by the names the server gives what is missing. */
export function neededFields(type: ProviderType): string[] {
  const client = ["client_id", "client_secret"];
  switch (type) {
    case "oidc":
      return ["issuer", ...client, "domains"];
    case "oauth2":
      return ["authorization_url", "token_url", "userinfo_url", ...client, "domains"];
    case "saml":
      return ["idp_metadata", "domains"];
    default:
      return [...client, "domains"];
  }
}

/** The step a missing field is filled in at: the domains say who may sign in, the rest is the connection. */
export function stepOfField(field: string): GuideStepNumber {
  return field === "domains" ? 3 : 2;
}

/** Whether nothing of the connection is missing, so the identity provider can be asked. */
export function connected(provider: AuthProvider): boolean {
  return provider.missing.every((field) => stepOfField(field) !== 2);
}

/**
 * The step a provider's page opens on: for a draft the first with something
 * left, the registration until anything of the connection is known; none for
 * one that is or was in use, which is mostly read.
 */
export function firstStep(provider: AuthProvider, state: ProviderState): GuideStepNumber | null {
  if (state !== "draft") return null;
  if (!connected(provider)) {
    const needed = neededFields(providerType(provider)).filter((field) => stepOfField(field) === 2);
    return needed.every((field) => provider.missing.includes(field)) ? 1 : 2;
  }
  return provider.complete ? 5 : 3;
}

/** The slug that cannot name a provider: `/sso/complete/…` finishes a sign-in. */
const reservedSlug = "complete";
const slugPattern = /^[a-z][a-z0-9_-]{0,63}$/;
const domainPattern =
  /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** A whole domain name is at most this long, as the DNS has it. */
const maxDomainLength = 253;

/**
 * The slug a provider's name suggests; empty when nothing of it can stand in
 * one, as a name in Cyrillic, or when the slug is taken by the sign-in itself.
 */
export function slugOf(name: string): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return slug === reservedSlug ? "" : slug;
}

/** What a list typed into one field holds: its words, once each, in the order typed. */
export function wordsOf(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter((word) => word !== ""))];
}

/** The domains a text holds, in the form the server stores them: lowercase, without a trailing dot. */
export function domainsOf(text: string): string[] {
  return [...new Set(wordsOf(text).map((word) => word.toLowerCase().replace(/\.$/, "")))];
}

/** Whether a provider's domain, or the mask of one, is or covers the domain wanted, given in lowercase. */
export function domainCovers(listed: string, wanted: string): boolean {
  const domain = listed.toLowerCase();
  return domain.startsWith("*.") ? wanted.endsWith(domain.slice(1)) : domain === wanted;
}

/** What is wrong with a domain or a mask of one, in the words the server's violation is shown in. */
export function domainProblem(i18n: I18n, domain: string): string | undefined {
  if (domain.length <= maxDomainLength && domainPattern.test(domain)) return undefined;
  return domain.startsWith("*")
    ? i18n._(msg`Write a star only in front of a whole domain, such as *.example.com.`)
    : violationMessage(i18n, { pointer: "/domains/0", code: "invalid_domain", detail: "" });
}

/** The groups a text holds: one a line, since a group's name may have spaces and commas. */
export function groupsOf(text: string): string[] {
  return [...new Set(text.split(/\r?\n/).map((line) => line.trim()))].filter((line) => line !== "");
}

/** Whether the pointer is the field's or inside it, as `/domains/2` is inside `/domains`. */
export function within(pointer: string, field: string): boolean {
  return pointer === field || pointer.startsWith(`${field}/`);
}

/** The sentence for the server's violation of the field at a pointer, or inside it. */
export function violationWithin(i18n: I18n, refusal: unknown, pointer: string): string | undefined {
  if (!(refusal instanceof ApiError)) return undefined;
  const violation = refusal.violations.find((v) => within(v.pointer, pointer));
  return violation && violationMessage(i18n, violation);
}

/**
 * Whether every violation of the refusal is of a field the form shows, which
 * then says it under itself.
 */
export function shownAtFields(refusal: unknown, pointers: readonly string[]): boolean {
  if (!(refusal instanceof ApiError) || refusal.violations.length === 0) return false;
  return refusal.violations.every((v) => pointers.some((field) => within(v.pointer, field)));
}

/** The names of the fields that differ between two versions of a provider, for the conflict banner. */
export function changedFieldNames(i18n: I18n, before: AuthProvider, after: AuthProvider): string[] {
  const differs = (a: unknown, b: unknown) =>
    JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
  const fields: [boolean, string][] = [
    [differs(before.display_name, after.display_name), i18n._(msg`Name`)],
    [differs(before.icon, after.icon), i18n._(msg`Icon`)],
    [differs(before.issuer, after.issuer), i18n._(msg`Issuer`)],
    [differs(before.authorization_url, after.authorization_url), i18n._(msg`Authorization URL`)],
    [differs(before.token_url, after.token_url), i18n._(msg`Token URL`)],
    [differs(before.userinfo_url, after.userinfo_url), i18n._(msg`User info URL`)],
    [differs(before.client_id, after.client_id), i18n._(msg`Client ID`)],
    [before.client_secret_set !== after.client_secret_set, i18n._(msg`Client secret`)],
    [differs(before.scopes, after.scopes), i18n._(msg`Scopes`)],
    [differs(before.claims, after.claims), i18n._(msg`Claims`)],
    [
      differs(before.idp_metadata_url, after.idp_metadata_url) ||
        differs(before.idp_entity_id, after.idp_entity_id) ||
        differs(before.sign_requests, after.sign_requests) ||
        differs(before.name_id_format, after.name_id_format),
      i18n._(msg`Metadata and requests`),
    ],
    [differs(before.domains, after.domains), i18n._(msg`Email domains`)],
    [differs(before.required_groups, after.required_groups), i18n._(msg`Required groups`)],
    [before.link_by_email !== after.link_by_email, i18n._(msg`Link existing members by email`)],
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

/** Whether value is an absolute http or https URL. */
function isHttpURL(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** What is wrong with an address typed into a field; nothing for an empty one. */
export function urlProblem(i18n: I18n, value: string): string | undefined {
  return value === "" || isHttpURL(value)
    ? undefined
    : i18n._(msg`Enter an absolute URL, such as https://login.example.com.`);
}

/** The name a sign-in button shows, checked as the server checks it. */
export function displayNameSchema(i18n: I18n) {
  return z
    .string()
    .trim()
    .min(1, i18n._(msg`Enter a name.`))
    .refine(
      (value) => withinCodePoints(value, 200),
      violationMessage(i18n, {
        pointer: "/display_name",
        code: "invalid_display_name",
        detail: "",
      }),
    );
}

/** What the New provider dialog asks: everything else is filled in on the draft's page. */
export type NewProviderForm = { display_name: string; slug: string };

/** The dialog's checks before it asks the server. */
export function newProviderSchema(i18n: I18n) {
  const violation = (code: string) =>
    violationMessage(i18n, { pointer: "/slug", code, detail: "" });
  return z.object({
    display_name: displayNameSchema(i18n),
    slug: z
      .string()
      .trim()
      .min(1, i18n._(msg`Enter a slug.`))
      .superRefine((value, ctx) => {
        if (value === reservedSlug) {
          ctx.addIssue({ code: "custom", message: violation("reserved_slug") });
        } else if (value !== "" && !slugPattern.test(value)) {
          ctx.addIssue({ code: "custom", message: violation("invalid_slug") });
        }
      }),
  });
}

/** The request that creates the draft: what it is, its name and its slug. */
export function draftBody(type: ProviderType, values: NewProviderForm): AuthProviderCreateWritable {
  return {
    ...(isPreset(type) ? { preset: type } : { kind: type }),
    display_name: values.display_name.trim(),
    slug: values.slug.trim(),
    enabled: false,
  };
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
