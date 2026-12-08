import {
  type AuthProvider,
  getTestSignIn,
  startTestSignIn,
  type TestSignIn,
  type TestSignInClaims,
} from "@flagnetic/api";
import { queryOptions } from "@tanstack/react-query";

import { authProvidersKey, domainCovers, providerType, sendsGroups } from "./auth-providers";
import { unwrap } from "./errors";

/** The search parameter a test sign-in returns to the provider's page with. */
export type TestSignInSearch = {
  /** The result to show. */
  test?: string;
};

const testPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Reads which test sign-in the address names, dropping anything that cannot be one. */
export function validateTestSignInSearch(search: Record<string, unknown>): TestSignInSearch {
  return typeof search.test === "string" && testPattern.test(search.test)
    ? { test: search.test }
    : {};
}

/** Starts a test sign-in, answering where the browser goes to sign in. */
export async function beginTestSignIn(slug: string): Promise<string> {
  return (await unwrap(startTestSignIn({ path: { provider: slug } }))).start_url;
}

/**
 * The result of a test sign-in. It never changes, so it is read once: the
 * server forgets it after ten minutes, and a page still showing it then is
 * not to lose it to a read it did not need.
 */
export function testSignInQuery(slug: string, test: string) {
  return queryOptions<TestSignIn>({
    queryKey: [...authProvidersKey, slug, "test-sign-ins", test],
    queryFn: () => unwrap(getTestSignIn({ path: { provider: slug, test } })),
    staleTime: Infinity,
  });
}

/** The member a test concerns, by name with the address that tells two apart, or the address claimed. */
export function testedMember({ verdict, claims }: Pick<TestSignIn, "claims" | "verdict">): string {
  const { display_name: name = "", email = claims?.email ?? "" } = verdict.member ?? {};
  return name === "" || name === email ? email : `${name} (${email})`;
}

/** The part of an address after its `@`; empty when it has none. */
export function emailDomain(email: string): string {
  return email.includes("@") ? email.slice(email.lastIndexOf("@") + 1).toLowerCase() : "";
}

/** The provider's domain, or mask, the address is in; undefined when it is in none. */
export function matchedDomain(
  provider: Pick<AuthProvider, "domains">,
  email: string,
): string | undefined {
  return coveringDomain(provider, emailDomain(email));
}

function coveringDomain(
  provider: Pick<AuthProvider, "domains">,
  domain: string,
): string | undefined {
  return domain === ""
    ? undefined
    : provider.domains.find((listed) => domainCovers(listed, domain.toLowerCase()));
}

/** Whether the account is of a Workspace of the provider's domains, which only Google is asked. */
function inWorkspace(provider: AuthProvider, claims: TestSignInClaims): boolean {
  return (
    providerType(provider) !== "google" || coveringDomain(provider, claims.hd ?? "") !== undefined
  );
}

/**
 * Whether a link would be made for the address. The result does not say, and
 * the other way to one is the directory having created the member for this
 * account, which asks neither the address nor its domain.
 */
export function linkedByAddress(
  provider: AuthProvider,
  { claims, verdict }: Pick<TestSignIn, "claims" | "verdict">,
): boolean {
  return (
    claims !== undefined &&
    provider.link_by_email &&
    verdict.member?.email.toLowerCase() === claims.email.toLowerCase() &&
    matchedDomain(provider, claims.email) !== undefined &&
    (claims.email_verified || !asksVerifiedEmail(provider)) &&
    inWorkspace(provider, claims)
  );
}

/**
 * Why a test sign-in was refused, finer than its code: one code covers
 * several settings, and the admin has to be sent to the one that decided.
 */
export type TestRefusal =
  | "no_account"
  | "no_domains"
  | "outside_domains"
  | "outside_workspace"
  | "outside_groups"
  | "no_groups_sent"
  | "enforced_elsewhere"
  | "deactivated"
  | "no_email"
  | "unverified_email"
  | "not_linked"
  | "not_a_member"
  | "cannot_be_created"
  | "unknown";

/** Why the test was refused, told from its code, what was sent and the provider's settings. */
export function testRefusal(
  provider: AuthProvider,
  { claims, verdict }: Pick<TestSignIn, "claims" | "verdict">,
): TestRefusal {
  if (claims === undefined) return "no_account";
  const type = providerType(provider);
  switch (verdict.code) {
    case "email_not_allowed":
      if (provider.domains.length === 0) return "no_domains";
      if (matchedDomain(provider, claims.email) === undefined) return "outside_domains";
      // Inside the domains, only Google asks for more than the address.
      return inWorkspace(provider, claims) ? "unknown" : "outside_workspace";
    case "group_not_allowed":
      return claims.groups === undefined && sendsGroups(type) ? "no_groups_sent" : "outside_groups";
    case "sso_required":
      return "enforced_elsewhere";
    case "member_deactivated":
      return "deactivated";
    case "member_not_found":
      // Such as a user name, read from a claim that is not the address.
      if (!claims.email.includes("@")) return "no_email";
      if (!claims.email_verified && asksVerifiedEmail(provider)) return "unverified_email";
      if (verdict.member !== undefined) return provider.link_by_email ? "unknown" : "not_linked";
      return provider.auto_provision ? "unknown" : "not_a_member";
    case "sso_failed":
      return "cannot_be_created";
    default:
      return "unknown";
  }
}

function asksVerifiedEmail(provider: AuthProvider): boolean {
  return provider.kind !== "saml" && provider.require_verified_email !== false;
}

/**
 * Whether the provider said the address is verified. Yandex ID and SAML have
 * no such statement, so nothing was sent, whatever the instance made of it.
 */
export function saidVerified(
  provider: AuthProvider,
  claims: TestSignInClaims,
): boolean | undefined {
  const type = providerType(provider);
  return type === "saml" || type === "yandex" ? undefined : claims.email_verified;
}
