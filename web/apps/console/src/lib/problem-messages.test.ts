import { i18n } from "@lingui/core";
import { describe, expect, it } from "vitest";

import { activateForTests } from "@/test/render";

import { ApiError } from "./errors";
import {
  formRefusal,
  problemMessage,
  referenceNames,
  violationMessage,
  violationsByPointer,
} from "./problem-messages";

function refusal(status: number, problem: Record<string, unknown>) {
  return new ApiError(status, { request_id: "req-1", ...problem });
}

describe("a refusal in the member's language", () => {
  it("is written from its code, never from the server's English detail", () => {
    const error = refusal(401, { code: "invalid_credentials", detail: "wrong email or password" });

    expect(problemMessage(i18n, error)).toBe("The email or the password is not right.");
  });

  it("takes the wait from the problem's extension member", () => {
    expect(problemMessage(i18n, refusal(429, { code: "locked", retry_after: 90 }))).toBe(
      "Too many failed attempts for this email. Try again in 2 minutes.",
    );
  });

  it("says too many requests for any request refused as rate limited, not only a sign-in", () => {
    // Every mutation's toast reads this table; the sign-in form says more.
    expect(problemMessage(i18n, refusal(429, { code: "rate_limited", retry_after: 30 }))).toBe(
      "Too many requests. Try again in 30 seconds.",
    );
    expect(problemMessage(i18n, refusal(429, { code: "rate_limited" }))).toBe(
      "Too many requests. Try again later.",
    );
  });

  it("says too many requests for a repeated invitation, with the wait beside rate_limited", () => {
    expect(problemMessage(i18n, refusal(429, { code: "too_many_requests", retry_after: 60 }))).toBe(
      "Too many requests. Try again in 1 minute.",
    );
    expect(problemMessage(i18n, refusal(429, { code: "too_many_requests" }))).toBe(
      "Too many requests. Try again later.",
    );
  });

  it("explains a control character, a change that met another and the refusals of an experiment's rules and a sink", () => {
    expect(problemMessage(i18n, refusal(422, { code: "invalid_character" }))).toBe(
      "Some text holds a control character. Remove it: text holds visible characters, tabs and line breaks only.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "concurrent_change" }))).toBe(
      "Someone else changed this at the same moment. Try again.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "experiment_rules_changed" }))).toBe(
      "A rule that serves an experiment would change. Change it from the experiment instead.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "sink_changed" }))).toBe(
      "The sink was changed or removed meanwhile. Reload it and try again.",
    );
  });

  it("explains the refusals of passkeys", () => {
    expect(problemMessage(i18n, refusal(401, { code: "second_factor_required" }))).toBe(
      "You hold a passkey, so your password alone is not enough. Use the passkey.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "no_passkey" }))).toBe(
      "You hold no passkey. Use your password, or go through your auth provider instead.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "passkey_limit", limit: 10 }))).toBe(
      "You hold as many passkeys as a member may. Remove one first.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "passkeys_unavailable" }))).toBe(
      "Passkeys are unavailable on this instance: they need FLAGNETIC_BASE_URL set to an address with a domain name.",
    );
    expect(
      problemMessage(
        i18n,
        refusal(403, { code: "experimental_feature_disabled", feature: "passkeys" }),
      ),
    ).toBe(
      "This is an experimental feature, and it is off on this instance. An instance admin can switch it on.",
    );
    expect(problemMessage(i18n, refusal(403, { code: "passkey_sign_in_disabled" }))).toBe(
      "This instance signs nobody in with a passkey alone. Sign in another way instead.",
    );
  });

  it("says that a passkey proved nothing, and leaves its name to the field", () => {
    const unverified = "The passkey could not be verified. Start again.";
    const credential = { pointer: "/credential", code: "invalid_passkey", detail: "" };
    const name = { pointer: "/name", code: "invalid_name", detail: "" };
    expect(
      problemMessage(i18n, refusal(422, { code: "invalid_passkey", errors: [credential] })),
    ).toBe(unverified);
    expect(problemMessage(i18n, refusal(422, { code: "invalid_passkey", errors: [name] }))).toBe(
      "Some fields need correcting.",
    );
    expect(violationMessage(i18n, { ...credential, code: "invalid_credentials" })).toBe(unverified);
    expect(
      violationMessage(i18n, { pointer: "/password", code: "invalid_credentials", detail: "" }),
    ).toBe("That is not your current password.");
  });

  it("explains the refusals of deleting or changing an environment or a declaration", () => {
    expect(problemMessage(i18n, refusal(409, { code: "last_environment" }))).toBe(
      "This is the project's last environment. A project always keeps one to serve from.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "environment_protected" }))).toBe(
      "A protected environment cannot be deleted. Stop protecting it on its page first.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "standard_attribute" }))).toBe(
      "Standard attributes are part of every project, so they cannot be deleted.",
    );
    expect(problemMessage(i18n, refusal(422, { code: "type_immutable" }))).toBe(
      "An attribute's type is fixed once it is declared.",
    );
  });

  it("explains the refusals of an experiment's transitions", () => {
    expect(problemMessage(i18n, refusal(409, { code: "not_running" }))).toBe(
      "Only a running experiment can be stopped.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "running" }))).toBe(
      "A running experiment is stopped with a decision before it is archived.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "not_stopped" }))).toBe(
      "Only a stopped experiment has a decision note.",
    );
    expect(problemMessage(i18n, refusal(422, { code: "experiment_not_ready" }))).toBe(
      "The experiment is not ready to start.",
    );
  });

  it("asks to reload when someone else saved since the form was opened", () => {
    expect(
      problemMessage(i18n, refusal(412, { code: "version_mismatch", current_version: 3 })),
    ).toBe(
      "Someone else changed this since you opened it. Reload to see their changes, then make yours again.",
    );
  });

  it("explains the refusals of administering members and accepting an invitation", () => {
    expect(problemMessage(i18n, refusal(409, { code: "last_instance_admin" }))).toBe(
      "This is the instance's last active instance admin. Make another member instance admin first.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "member_not_invited" }))).toBe(
      "Only an invited member has an invitation to replace.",
    );
    expect(problemMessage(i18n, refusal(410, { code: "invitation_gone" }))).toBe(
      "This invitation link no longer works: it was used, replaced by a newer one, or it expired.",
    );
  });

  it("explains why a way to sign in cannot be removed", () => {
    expect(problemMessage(i18n, refusal(409, { code: "last_auth_method" }))).toMatch(
      /^That is the only usable way to sign in left/,
    );
    expect(problemMessage(i18n, refusal(409, { code: "provider_enforced" }))).toMatch(
      /signs in through this provider only/,
    );
    expect(problemMessage(i18n, refusal(409, { code: "member_provisioned" }))).toMatch(
      /provider manages this member/,
    );
  });

  it("names the missing permission by its display name", () => {
    expect(
      problemMessage(i18n, refusal(403, { code: "forbidden", permission: "environment.manage" })),
    ).toBe("You need the permission to manage environments.");
  });

  it("shows the server's detail only for a code it does not know", () => {
    expect(
      problemMessage(i18n, refusal(409, { code: "brand_new", detail: "Something new." })),
    ).toBe("Something new.");
  });

  it("is translated, numbers and waits included, when the console reads Russian", () => {
    activateForTests("ru");

    expect(problemMessage(i18n, refusal(429, { code: "locked", retry_after: 300 }))).toBe(
      "Слишком много неудачных попыток для этого адреса. Попробуйте ещё раз через 5 минут.",
    );
    expect(
      violationMessage(i18n, {
        pointer: "/name",
        code: "too_long",
        detail: "at most 200",
        params: { max: 1200 },
      }),
    ).toBe("Не более 1 200 символов.");
  });

  it("names the fields a draft provider lacks by the labels of its form", () => {
    const incomplete = refusal(409, {
      code: "provider_incomplete",
      detail: "the auth provider cannot be enabled",
      missing: ["client_id", "client_secret", "idp_metadata", "domains", "issuer", "later_field"],
    });

    activateForTests("en");
    expect(problemMessage(i18n, incomplete)).toBe(
      "Fill in what the provider still lacks first: Client ID, Client secret, Identity provider metadata, Email domains, Issuer, and later_field.",
    );
    expect(problemMessage(i18n, refusal(409, { code: "provider_incomplete" }))).toBe(
      "Fill in what the provider still lacks first.",
    );
    activateForTests("ru");
    expect(
      problemMessage(
        i18n,
        refusal(409, { code: "provider_incomplete", missing: ["client_id", "domains"] }),
      ),
    ).toBe("Сначала заполните то, чего не хватает провайдеру: ID клиента и Почтовые домены.");
  });

  it("says a field the provider's preset fixes cannot be changed", () => {
    activateForTests("en");
    const violation = { pointer: "/issuer", code: "preset_fixed", detail: "leave it out" };
    expect(violationMessage(i18n, violation)).toBe(
      "The provider's preset fixes this field, so it cannot be changed.",
    );
    expect(problemMessage(i18n, refusal(422, { code: "preset_fixed", errors: [violation] }))).toBe(
      "The provider's preset fixes some of these fields. Leave them as they are.",
    );
  });

  it("tells of masks where a domain may be one", () => {
    activateForTests("en");
    const at = (pointer: string) =>
      violationMessage(i18n, { pointer, code: "invalid_domain", detail: "" });
    expect(at("/domains/0")).toContain("*.example.com for its subdomains");
    expect(at("/sso_enforced_domains/0/domain")).not.toContain("*");
  });

  it("writes each use of a provider in Russian as an item inside the sentence", () => {
    activateForTests("ru");

    expect(
      problemMessage(
        i18n,
        refusal(409, { code: "provider_in_use", used_by: ["identities", "SCIM tokens"] }),
      ),
    ).toBe(
      "Провайдер всё ещё используется: привязанные учётные записи и токены SCIM. Отключите его: входы через него прекратятся, а участники, учётные записи и выданные роли сохранятся.",
    );
  });
});

describe("an in_use refusal", () => {
  it("names the rule of each flag's environment that still names what the write removes", () => {
    activateForTests("en");
    const rule = (position: number) => ({
      id: `0192a000-0000-7000-8000-00000000090${position}`,
      position,
      description: "Beta testers",
    });

    expect(
      referenceNames(
        i18n,
        refusal(409, {
          code: "in_use",
          references: [
            { kind: "flag", key: "checkout", environment: "staging", rule: rule(2) },
            { kind: "flag", key: "checkout", environment: "staging", rule: rule(3) },
            { kind: "flag", key: "search", environment: "production" },
            { kind: "segment", key: "staff", environment: null },
          ],
        }),
      ),
    ).toEqual([
      "the flag checkout in staging, rule 2",
      "the flag checkout in staging, rule 3",
      "the flag search in production",
      "the segment staff",
    ]);
  });
});

describe("a refusal to change who an identity is, or to act without a recent sign-in", () => {
  it("is explained from its code", () => {
    expect(problemMessage(i18n, refusal(409, { code: "provider_identities_linked" }))).toContain(
      "Unlink those identities first",
    );
    expect(problemMessage(i18n, refusal(403, { code: "recent_sign_in_required" }))).toBe(
      "Sign out and sign in again, then link the provider.",
    );
    expect(problemMessage(i18n, refusal(403, { code: "reauthentication_required" }))).toBe(
      "You proved who you are too long ago for this. Start it again, and confirm it is you.",
    );
  });
});

describe("a field violation", () => {
  it("is explained from its code and params", () => {
    expect(
      violationMessage(i18n, {
        pointer: "/password",
        code: "weak_password",
        detail: "too short",
        params: { rule: "length", min: 12, max: 128 },
      }),
    ).toBe("Use 12 to 128 characters.");
    expect(
      violationMessage(i18n, {
        pointer: "/password",
        code: "weak_password",
        detail: "common",
        params: { rule: "common" },
      }),
    ).toBe("This password is too common. Choose another.");
  });

  it("names how deep a variation's value may nest", () => {
    expect(
      violationMessage(i18n, {
        pointer: "/variations/0/value",
        code: "too_deep",
        detail: "at most 32 deep",
        params: { max: 32 },
      }),
    ).toBe("Nest arrays and objects at most 32 deep.");
  });

  it("says a pattern repeats too much", () => {
    expect(
      violationMessage(i18n, {
        pointer: "/rules/0/conditions/0/value",
        code: "too_complex",
        detail: "the pattern repeats too much",
        params: { max: 1000 },
      }),
    ).toBe("The pattern repeats too much. Shorten its repetitions or split it into conditions.");
  });

  it("names the bound of a token's expiry the instance allows", () => {
    expect(
      violationMessage(i18n, {
        pointer: "/expires_at",
        code: "beyond_max_lifetime",
        detail: "too far",
        params: { max_lifetime_seconds: 90 * 86_400 },
      }),
    ).toBe("This instance allows a token at most 90 days ahead.");
    expect(
      violationMessage(i18n, { pointer: "/locale", code: "unknown_locale", detail: "x" }),
    ).toBe("Choose one of the offered languages.");
    expect(
      violationMessage(i18n, {
        pointer: "/current_password",
        code: "invalid_credentials",
        detail: "wrong",
      }),
    ).toBe("That is not your current password.");
  });

  it("forbids a query only in a URL that cannot carry one", () => {
    const invalid = (pointer: string) =>
      violationMessage(i18n, { pointer, code: "invalid_url", detail: "bad" });
    expect(invalid("/clickhouse/url")).toBe(
      "Enter an absolute http or https URL without credentials, a query or a fragment.",
    );
    for (const pointer of ["/url", "/webhook/url"]) {
      expect(invalid(pointer)).toBe(
        "Enter an absolute http or https URL without credentials or a fragment.",
      );
    }
  });

  it("falls back to the server's detail for a code it does not know", () => {
    expect(violationMessage(i18n, { pointer: "/x", code: "novel", detail: "Novel rule." })).toBe(
      "Novel rule.",
    );
  });

  it("is found by the JSON Pointer of the field it concerns", () => {
    const error = refusal(422, {
      code: "invalid_project",
      errors: [
        { pointer: "/key", code: "invalid_key", detail: "bad key" },
        { pointer: "/name", code: "invalid_name", detail: "empty" },
      ],
    });

    const byPointer = violationsByPointer(i18n, error);

    expect(byPointer.get("/name")).toBe("Enter a name.");
    expect(byPointer.get("/key")).toMatch(/^Start with a lowercase letter/);
    expect(problemMessage(i18n, error)).toBe("Some fields need correcting.");
  });
});

describe("the refusal a form explains above its actions", () => {
  const fields = ["/email", "/display_name"];
  const violation = (pointer: string) => ({ pointer, code: "too_long", detail: "", params: {} });

  it("is none when one of the form's fields shows it", () => {
    const error = refusal(422, { code: "invalid_member", errors: [violation("/email")] });

    expect(formRefusal(error, fields)).toBeUndefined();
  });

  it("is the refusal when no field of the form shows it", () => {
    const elsewhere = refusal(422, { code: "invalid_member", errors: [violation("/locale")] });
    const conflict = refusal(409, { code: "last_instance_admin" });

    expect(formRefusal(elsewhere, fields)).toBe(elsewhere);
    expect(formRefusal(conflict, fields)).toBe(conflict);
    expect(formRefusal(null, fields)).toBeNull();
  });

  it("is none when the violation lies inside one of the form's fields", () => {
    const deep = refusal(422, {
      code: "invalid_character",
      errors: [violation("/email/domain")],
    });

    expect(formRefusal(deep, fields)).toBeUndefined();
    expect(formRefusal(deep, ["/emailx"])).toBe(deep);
  });
});
