import { i18n } from "@lingui/core";
import { beforeEach, describe, expect, it } from "vitest";

import { activateForTests } from "@/test/render";

import { linkErrorMessage, reauthenticationErrorMessage, ssoErrorMessage } from "./sso-errors";

beforeEach(() => activateForTests("en"));

describe("the sentence for an error the sign-in page was sent with", () => {
  it.each([
    ["sso_failed", "Signing in through the identity provider failed"],
    ["idp_error", "The identity provider refused the sign-in"],
    ["member_not_found", "No member of this instance matches that account"],
    ["member_deactivated", "You are deactivated here"],
    ["attempt_mismatch", "That sign-in was started in another browser"],
  ])("explains %s", (code, start) => {
    expect(ssoErrorMessage(i18n, code)).toMatch(new RegExp(`^${start}`));
  });

  it("names the provider an enforced email must sign in through", () => {
    expect(ssoErrorMessage(i18n, "sso_required", "Acme SSO")).toBe(
      "Your email address signs in through Acme SSO only. Use its button.",
    );
    expect(ssoErrorMessage(i18n, "sso_required")).toBe(
      "Your email address signs in through your company's identity provider only. Use its button.",
    );
  });

  it("says that signing in did not work for a code it does not know, showing the code", () => {
    expect(ssoErrorMessage(i18n, "something_new")).toBe(
      "Signing in did not work (something_new). Try again, or ask your instance admin.",
    );
  });
});

describe("the sentence for an error the personal settings were sent with after linking", () => {
  it.each([
    [
      "identity_linked",
      "That account at the identity provider is already linked to another member",
    ],
    ["attempt_mismatch", "That linking was started in another browser"],
    ["sso_failed", "Linking through the identity provider failed"],
    ["idp_error", "The identity provider refused the request"],
    ["group_not_allowed", "That account is not in a group"],
  ])("explains %s, and says nothing was linked", (code, start) => {
    const sentence = linkErrorMessage(i18n, code);
    expect(sentence).toMatch(new RegExp(`^${start}`));
    expect(sentence).toContain("nothing was linked");
  });

  it("explains that an enforced email links no other provider", () => {
    expect(linkErrorMessage(i18n, "sso_required")).toBe(
      "Your email address signs in only through the auth provider its domain is enforced to, so nothing was linked.",
    );
  });

  it("shows the code of an error it does not know", () => {
    expect(linkErrorMessage(i18n, "something_new")).toBe(
      "Linking did not work (something_new). Try again, or ask your instance admin.",
    );
  });
});

it("names the provider whose required groups refused a linking or a re-authentication", () => {
  expect(linkErrorMessage(i18n, "group_not_allowed", "GitHub")).toMatch(
    /^Your GitHub account is not in a group that may sign in here, so nothing was linked\./,
  );
  expect(reauthenticationErrorMessage(i18n, "group_not_allowed", "GitHub")).toMatch(
    /^Your GitHub account is no longer in a group that may sign in here, so nothing was changed\./,
  );
});

describe("the sentence for an error the personal settings were sent with after re-authenticating", () => {
  it.each([
    ["attempt_mismatch", "You signed in at the provider as somebody else"],
    ["sso_failed", "The identity provider did not confirm it is you"],
    ["idp_error", "The identity provider refused to confirm it is you"],
    ["group_not_allowed", "The identity provider no longer lists you in a group"],
    ["sso_required", "Your email address signs in only through the auth provider"],
    ["something_new", "Confirming it is you did not work (something_new)"],
  ])("explains %s, and says nothing was changed", (code, start) => {
    const sentence = reauthenticationErrorMessage(i18n, code);
    expect(sentence.startsWith(start)).toBe(true);
    expect(sentence).toContain("nothing was changed");
    expect(sentence).not.toContain("link");
  });
});
