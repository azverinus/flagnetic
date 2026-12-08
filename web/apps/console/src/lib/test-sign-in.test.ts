import type { AuthProvider, TestSignIn, TestSignInClaims, TestSignInVerdict } from "@flagnetic/api";
import { describe, expect, it } from "vitest";

import { oidcProvider, presetReady, samlProvider } from "@/test/auth-providers";

import {
  linkedByAddress,
  matchedDomain,
  saidVerified,
  testedMember,
  testRefusal,
  validateTestSignInSearch,
} from "./test-sign-in";

const ivan: TestSignInClaims = {
  subject: "583231",
  email: "ivan@acme.example",
  email_verified: true,
  name: "Ivan Petrov",
};
const known = { id: "m1", email: ivan.email, display_name: ivan.name };

const refused = (
  code: string,
  claims: Partial<TestSignInClaims> = {},
  verdict: Partial<TestSignInVerdict> = {},
): Pick<TestSignIn, "claims" | "verdict"> => ({
  claims: { ...ivan, ...claims },
  verdict: { outcome: "refuse", code, ...verdict },
});

describe("the test sign-in an address names", () => {
  it("is taken only when it can be one", () => {
    const test = "0192f0c4-0000-7000-8000-00000000000a";
    expect(validateTestSignInSearch({ test })).toEqual({ test });
    expect(validateTestSignInSearch({ test: "../members" })).toEqual({});
    expect(validateTestSignInSearch({ test: 7 })).toEqual({});
    expect(validateTestSignInSearch({})).toEqual({});
  });
});

describe("the domain an address is in", () => {
  it("is the one listed, or the mask that covers it", () => {
    const provider = { domains: ["acme.example", "*.corp.example"] };
    expect(matchedDomain(provider, "ivan@ACME.example")).toBe("acme.example");
    expect(matchedDomain(provider, "ivan@eu.corp.example")).toBe("*.corp.example");
    expect(matchedDomain(provider, "ivan@corp.example")).toBeUndefined();
    expect(matchedDomain(provider, "ivan@notacme.example")).toBeUndefined();
    expect(matchedDomain(provider, "ivan")).toBeUndefined();
  });
});

describe("the member a test concerns", () => {
  it("is named with the address, or by the address alone", () => {
    const verdict = { outcome: "provision" } as const;
    expect(testedMember({ verdict: { ...verdict, member: known }, claims: ivan })).toBe(
      "Ivan Petrov (ivan@acme.example)",
    );
    expect(
      testedMember({ verdict: { ...verdict, member: { ...known, display_name: known.email } } }),
    ).toBe("ivan@acme.example");
    expect(testedMember({ verdict, claims: ivan })).toBe("ivan@acme.example");
  });
});

describe("why a test sign-in was refused", () => {
  const cases: [string, AuthProvider, Pick<TestSignIn, "claims" | "verdict">][] = [
    ["no_account", oidcProvider(), { verdict: { outcome: "refuse", code: "idp_error" } }],
    ["no_domains", oidcProvider({ domains: [] }), refused("email_not_allowed")],
    ["outside_domains", oidcProvider(), refused("email_not_allowed", { email: "i@mail.example" })],
    ["outside_workspace", presetReady("google"), refused("email_not_allowed")],
    [
      "outside_workspace",
      presetReady("google"),
      refused("email_not_allowed", { hd: "other.example" }),
    ],
    [
      "outside_domains",
      presetReady("google"),
      refused("email_not_allowed", { email: "i@mail.example" }),
    ],
    ["outside_groups", oidcProvider(), refused("group_not_allowed", { groups: ["staff"] })],
    ["no_groups_sent", oidcProvider(), refused("group_not_allowed")],
    ["outside_groups", presetReady("yandex"), refused("group_not_allowed")],
    ["enforced_elsewhere", oidcProvider(), refused("sso_required", {}, { provider: "okta" })],
    ["deactivated", oidcProvider(), refused("member_deactivated", {}, { member: known })],
    ["no_email", oidcProvider(), refused("member_not_found", { email: "", email_verified: false })],
    ["no_email", samlProvider(), refused("member_not_found", { email: "ivan" })],
    ["unverified_email", oidcProvider(), refused("member_not_found", { email_verified: false })],
    [
      "not_a_member",
      oidcProvider({ require_verified_email: false }),
      refused("member_not_found", { email_verified: false }),
    ],
    ["not_a_member", samlProvider(), refused("member_not_found", { email_verified: false })],
    ["not_linked", oidcProvider(), refused("member_not_found", {}, { member: known })],
    ["not_a_member", oidcProvider(), refused("member_not_found")],
    // The settings no longer explain it, so nothing is made up.
    ["unknown", oidcProvider(), refused("email_not_allowed")],
    ["unknown", presetReady("google"), refused("email_not_allowed", { hd: "acme.example" })],
    [
      "unknown",
      oidcProvider({ link_by_email: true }),
      refused("member_not_found", {}, { member: known }),
    ],
    ["unknown", oidcProvider({ auto_provision: true }), refused("member_not_found")],
    ["cannot_be_created", oidcProvider(), refused("sso_failed")],
    ["unknown", oidcProvider(), refused("something_new")],
  ];
  it.each(cases)("is %s", (reason, provider, result) => {
    expect(testRefusal(provider, result)).toBe(reason);
  });
});

describe("whether a link is made for the address", () => {
  const link = { outcome: "link", member: known } as const;
  const byEmail = { link_by_email: true };
  const cases: [string, boolean, AuthProvider, Partial<TestSignInClaims>][] = [
    ["the address is the member's", true, oidcProvider(byEmail), {}],
    ["its case differs", true, oidcProvider(byEmail), { email: "Ivan@Acme.example" }],
    ["the provider does not link by email", false, oidcProvider(), {}],
    ["the member has another", false, oidcProvider(byEmail), { email: "petrov@acme.example" }],
    [
      "it is outside the domains",
      false,
      oidcProvider({ ...byEmail, domains: ["other.example"] }),
      {},
    ],
    ["it is not verified", false, oidcProvider(byEmail), { email_verified: false }],
    ["the Google account is personal", false, presetReady("google", byEmail), {}],
    ["it is of the Workspace", true, presetReady("google", byEmail), { hd: "acme.example" }],
  ];
  it.each(cases)("when %s: %s", (_, expected, provider, claims) => {
    expect(linkedByAddress(provider, { claims: { ...ivan, ...claims }, verdict: link })).toBe(
      expected,
    );
  });
});

describe("whether the provider said the address is verified", () => {
  it("is unknown where the protocol or the service never says it", () => {
    expect(saidVerified(oidcProvider(), ivan)).toBe(true);
    expect(saidVerified(samlProvider(), ivan)).toBeUndefined();
    expect(saidVerified(presetReady("yandex"), ivan)).toBeUndefined();
  });
});
