import type { ExperimentalFeatureName } from "@flagnetic/api";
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
  changedFieldNames,
  domainProblem,
  domainsOf,
  draftBody,
  firstStep,
  groupsOf,
  neededFields,
  neverVerifiesEmail,
  newProviderSchema,
  providerState,
  providerType,
  reauthenticateStartPath,
  signInStartPath,
  slugOf,
  wordsOf,
} from "./auth-providers";

beforeEach(() => activateForTests("en"));

const every: ExperimentalFeatureName[] = ["passkeys", "github", "google", "yandex", "oauth2"];

describe("what a provider is", () => {
  it("is its preset, or the protocol it speaks", () => {
    expect(providerType(presetDraft("github"))).toBe("github");
    expect(providerType(presetDraft("google"))).toBe("google");
    expect(providerType(oauth2Draft())).toBe("oauth2");
    expect(providerType(samlDraft())).toBe("saml");
  });

  it.each([oidcDraft(), oauth2Draft(), samlDraft(), presetDraft("github"), presetDraft("google")])(
    "needs what the server says a new $slug lacks",
    (draft) => {
      expect(neededFields(providerType(draft))).toEqual(draft.missing);
    },
  );
});

describe("whether an address can count as verified", () => {
  const claims = {
    subject: "id",
    email: "email",
    email_verified: "email_verified",
    name: "name",
    groups: "groups",
  };

  it.each([
    ["Yandex ID", presetReady("yandex"), true],
    ["GitHub", presetReady("github"), false],
    ["OIDC with the standard claim", oidcProvider(), false],
    ["OIDC with another claim", oidcProvider({ claims: { ...claims, email: "upn" } }), true],
    ["OAuth2 with the default fields", oauth2Draft(), false],
    [
      "OAuth2 with another email field",
      oauth2Draft({ claims: { ...claims, email: "mail" } }),
      true,
    ],
    [
      "OAuth2 with a verification of its own",
      oauth2Draft({ claims: { ...claims, email: "mail", email_verified: "mail_confirmed" } }),
      false,
    ],
    ["SAML", samlProvider({ claims: { ...claims, email: "mail" } }), false],
  ])("knows of %s whether it never does", (_, provider, never) => {
    expect(neverVerifiesEmail(provider)).toBe(never);
  });
});

describe("where a provider is in its life", () => {
  it("is enabled, or a draft until it has everything and somebody used it", () => {
    expect(providerState(oidcProvider(), every)).toBe("enabled");
    expect(providerState(oidcDraft(), every)).toBe("draft");
    expect(providerState(presetReady("github"), every)).toBe("draft");
    expect(providerState(presetReady("github", { member_count: 2 }), every)).toBe("disabled");
    expect(
      providerState(presetReady("github", { last_sign_in_at: "2026-12-01T00:00:00Z" }), every),
    ).toBe("disabled");
  });

  it("is off with its experimental feature, enabled or not", () => {
    expect(providerState(presetReady("github", { enabled: true }), ["google"])).toBe("feature_off");
    expect(providerState(oauth2Draft(), [])).toBe("feature_off");
    expect(providerState(samlProvider(), [])).toBe("enabled");
  });
});

describe("the step a provider's page opens on", () => {
  const opens = (provider = oidcDraft()) => firstStep(provider, providerState(provider, every));

  it("is the first with something left for a draft", () => {
    expect(opens()).toBe(1);
    expect(opens(oidcDraft({ missing: ["client_secret", "domains"] }))).toBe(2);
    expect(opens(oidcDraft({ missing: ["domains"] }))).toBe(3);
    expect(opens(presetReady("google"))).toBe(5);
    expect(opens(samlDraft())).toBe(1);
  });

  it("is none for one in use", () => {
    expect(opens(oidcProvider())).toBeNull();
    expect(opens(oidcProvider({ enabled: false, member_count: 1 }))).toBeNull();
  });
});

describe("a list typed into a field", () => {
  it.each([
    ["a b  c", ["a", "b", "c"]],
    ["a, b,c\nd", ["a", "b", "c", "d"]],
    ["  ", []],
    ["a a", ["a"]],
  ])("reads the words of %j as %j", (text, words) => {
    expect(wordsOf(text)).toEqual(words);
  });

  it("reads domains as the server stores them", () => {
    expect(domainsOf("ACME.example, acme.example. *.Acme.example")).toEqual([
      "acme.example",
      "*.acme.example",
    ]);
  });

  it("reads groups one a line, since a name may hold spaces and commas", () => {
    expect(groupsOf(" Sales, EMEA \nacme/backend\n\nacme/backend")).toEqual([
      "Sales, EMEA",
      "acme/backend",
    ]);
  });
});

describe("a domain the server would refuse", () => {
  it.each(["acme.example", "*.acme.example", "a-b.c1.example"])("is not %s", (domain) => {
    expect(domainProblem(i18n, domain)).toBeUndefined();
  });

  it.each(["acme", "@acme.example", "https://acme.example", `${"a.".repeat(130)}example`])(
    "is %s, which is no host name",
    (domain) => {
      expect(domainProblem(i18n, domain)).toMatch(/host names such as example\.com/);
    },
  );

  it.each(["*", "*.example", "*acme.example", "*.*.acme.example"])(
    "is %s, whose star covers too much",
    (domain) => {
      expect(domainProblem(i18n, domain)).toMatch(/\*\.example\.com/);
    },
  );
});

describe("a new provider", () => {
  it.each([
    ["GitHub", "github"],
    ["Entra ID", "entra-id"],
    ["  Keycloak (staging) ", "keycloak-staging"],
    ["2nd Café", "nd-cafe"],
    ["Яндекс", ""],
    ["Complete", ""],
  ])("takes from the name %j the slug %j", (name, slug) => {
    expect(slugOf(name)).toBe(slug);
  });

  it("is created as a draft of its preset or its protocol", () => {
    const values = { display_name: " GitHub ", slug: "github" };
    expect(draftBody("github", values)).toEqual({
      preset: "github",
      display_name: "GitHub",
      slug: "github",
      enabled: false,
    });
    expect(draftBody("oauth2", values)).toMatchObject({ kind: "oauth2" });
  });

  it("needs a name and a slug the server accepts", () => {
    const messages = (display_name: string, slug: string) =>
      newProviderSchema(i18n)
        .safeParse({ display_name, slug })
        .error?.issues.map((issue) => issue.message) ?? [];
    expect(messages("Acme", "acme")).toEqual([]);
    expect(messages("𝒜".repeat(200), "acme")).toEqual([]);
    expect(messages("", "")).toEqual(["Enter a name.", "Enter a slug."]);
    expect(messages("Acme", "complete")).toEqual(["This slug is reserved."]);
    expect(messages("Acme", "Acme")[0]).toMatch(/Start with a lowercase letter/);
    expect(messages("a".repeat(201), "acme")).toEqual(["Enter a name of 1 to 200 characters."]);
  });
});

describe("what changed between two versions", () => {
  it("is named by the fields' labels", () => {
    const before = oauth2Draft();
    expect(changedFieldNames(i18n, before, before)).toEqual([]);
    expect(
      changedFieldNames(i18n, before, {
        ...before,
        token_url: "https://id.acme.example/token",
        required_groups: ["staff"],
        icon: "building",
      }),
    ).toEqual(["Icon", "Token URL", "Required groups"]);
  });
});

describe("the sign-in address of a provider", () => {
  it("names the provider and keeps where the member was going", () => {
    expect(signInStartPath("acme")).toBe("/sso/acme/start");
    expect(signInStartPath("acme", "/p/shop?tab=a")).toBe(
      "/sso/acme/start?return_to=%2Fp%2Fshop%3Ftab%3Da",
    );
    expect(reauthenticateStartPath("acme", "/settings")).toBe(
      "/sso/acme/start?intent=reauthenticate&return_to=%2Fsettings",
    );
  });
});
