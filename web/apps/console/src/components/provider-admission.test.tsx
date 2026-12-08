import type { AuthProvider, GroupMapping } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  oauth2Draft,
  oidcDraft,
  oidcProvider,
  presetDraft,
  presetReady,
  samlProvider,
} from "@/test/auth-providers";
import { problem } from "@/test/fake-server";
import { openProviderPage, step, stepHeading } from "@/test/provider-page";

async function openAdmission(
  provider: AuthProvider,
  options?: Parameters<typeof openProviderPage>[1],
) {
  const page = await openProviderPage(provider, options);
  const heading = stepHeading("Who may sign in");
  if (heading.getAttribute("aria-expanded") !== "true") await page.user.click(heading);
  return { ...page, admission: within(step(/^Who may sign in/)) };
}

/** The line of "As set now" under a term. */
const line = (term: "Gets in" | "The first time" | "Refused") =>
  within(screen.getByRole("region", { name: "As set now" })).getByRole("definition", {
    name: term,
  });

describe("who may sign in through a provider", () => {
  it("takes domains with masks, one or several at a time", async () => {
    const { admission, user, sent } = await openAdmission(presetDraft("github"));

    await user.type(
      admission.getByLabelText(/^Email domains/),
      "ACME.example{Enter}*.acme.example, acme.test",
    );
    await user.click(admission.getByRole("button", { name: "Save and continue" }));

    await waitFor(() =>
      expect(sent).toEqual([{ domains: ["acme.example", "*.acme.example", "acme.test"] }]),
    );
  });

  it("says what is wrong with a domain and leaves it to be corrected", async () => {
    const { admission, user, sent } = await openAdmission(presetDraft("github"));

    const domains = admission.getByLabelText(/^Email domains/);
    await user.type(domains, "ada@acme.example{Enter}");

    expect(domains).toBeInvalid();
    expect(domains).toHaveValue("ada@acme.example");
    await user.click(admission.getByRole("button", { name: "Save and continue" }));
    expect(sent).toEqual([]);
  });

  it("says the server's refusal of one domain under the list", async () => {
    const { admission, user } = await openAdmission(presetDraft("github"), {
      routes: {
        "PATCH /instance/auth-providers/github": problem(422, "invalid_auth_provider", {
          errors: [{ pointer: "/domains/0", code: "invalid_domain", detail: "not a domain" }],
        }),
      },
    });

    await user.type(admission.getByLabelText(/^Email domains/), "acme.example{Enter}");
    await user.click(admission.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(admission.getByLabelText(/^Email domains/)).toBeInvalid());
  });

  it.each<[string, AuthProvider, string | null, boolean]>([
    ["GitHub", presetDraft("github"), "Only these organizations or teams", false],
    ["Google", presetDraft("google"), null, false],
    ["Yandex", presetDraft("yandex"), null, true],
    ["OpenID Connect", oidcDraft(), "Only these groups", true],
    ["OAuth 2.0", oauth2Draft(), "Only these groups", true],
    ["SAML", samlProvider(), "Only these groups", false],
  ])("asks %s only what it can answer", async (_, provider, groups, verified) => {
    const { admission } = await openAdmission(provider);

    expect(admission.queryByLabelText(/^Only these/) !== null).toBe(groups !== null);
    if (groups !== null) expect(admission.getByLabelText(groups)).toBeVisible();
    expect(admission.queryByRole("switch", { name: "Require a verified email" }) !== null).toBe(
      verified,
    );
    expect(
      admission.getByRole("switch", { name: "Create members on first sign-in" }),
    ).toBeVisible();
    expect(admission.getByRole("switch", { name: "Link existing members by email" })).toBeVisible();
  });

  it("shows groups required of Google through the API, which let nobody in, to be taken away", async () => {
    const { admission, user, sent } = await openAdmission(
      presetReady("google", { required_groups: ["staff"] }),
    );

    expect(line("Gets in")).toHaveTextContent(
      "Nobody: Google sends no groups, and one is required above.",
    );
    expect(admission.getByLabelText("Only these groups")).toHaveAccessibleDescription(
      "Google sends no groups, so everybody is refused until you remove these",
    );
    await user.click(admission.getByRole("button", { name: "Remove staff" }));
    await user.click(admission.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(sent).toEqual([{ required_groups: [] }]));
  });

  it("says nobody new gets in without a domain", async () => {
    await openAdmission(presetDraft("github"));

    expect(line("Gets in")).toHaveTextContent("Nobody new yet. Add a domain above.");
  });

  it("says what the settings come to as they are edited, before a save", async () => {
    const { admission, user } = await openAdmission(
      oidcProvider({ domains: ["acme.example", "*.acme.example"] }),
    );

    expect(line("Gets in")).toHaveTextContent(
      "Somebody with an account at Acme and a verified address at acme.example or any subdomain of acme.example.",
    );
    expect(line("The first time")).toHaveTextContent("Only an invited person gets in this way.");
    expect(line("Refused")).toHaveTextContent(
      "An account already linked to a member keeps working whatever its address.",
    );

    await user.click(admission.getByRole("switch", { name: "Link existing members by email" }));
    expect(line("The first time")).toHaveTextContent(
      "Anybody who is not a member or invited is refused.",
    );
    await user.click(admission.getByRole("switch", { name: "Create members on first sign-in" }));
    expect(line("The first time")).toHaveTextContent("Otherwise a new member is created.");
    await user.click(admission.getByRole("switch", { name: "Link existing members by email" }));
    expect(line("The first time")).toHaveTextContent(
      "If a member already has that address, they are refused",
    );
    await user.click(admission.getByRole("switch", { name: "Require a verified email" }));
    expect(line("Gets in")).toHaveTextContent("and an address at acme.example");

    await user.type(admission.getByLabelText("Only these groups"), "staff{Enter}ops{Enter}");
    expect(line("Gets in")).toHaveTextContent("They must be in staff or ops.");
    expect(line("Refused")).toHaveTextContent(
      "Leaving staff or ops stops the next sign-in, even of a linked account.",
    );
  });

  it("says a Workspace account counts at Google", async () => {
    await openAdmission(presetReady("google"));

    expect(line("Gets in")).toHaveTextContent(
      "Somebody with a Google Workspace account and an address at acme.example.",
    );
  });

  it("says Yandex ID recognises nobody by their address until a verified email is not required", async () => {
    const { admission, user } = await openAdmission(presetReady("yandex"));

    expect(line("Gets in")).toHaveTextContent(
      "Only an account that a member linked themself in Personal settings.",
    );
    await user.click(admission.getByRole("switch", { name: "Require a verified email" }));
    expect(line("Gets in")).toHaveTextContent(
      "Somebody with an account at Yandex and an address at acme.example.",
    );
  });

  it.each<[string, AuthProvider]>([
    ["OpenID Connect", oidcProvider({ claims: { email: "upn", name: "name", groups: "groups" } })],
    [
      "OAuth 2.0",
      oauth2Draft({
        domains: ["acme.example"],
        claims: { ...oauth2Draft().claims!, email: "upn" },
      }),
    ],
  ])("says an address %s reads from another claim is never verified", async (_, provider) => {
    const { admission, user } = await openAdmission(provider);

    expect(line("Gets in")).toHaveTextContent(
      "Only an account that a member linked themself in Personal settings.",
    );
    expect(line("The first time")).toHaveTextContent(
      "because email_verified says nothing about an address read from upn.",
    );
    await user.click(admission.getByRole("switch", { name: "Require a verified email" }));
    expect(line("Gets in")).toHaveTextContent("and an address at acme.example");
  });

  it.each<[string, GroupMapping[], string]>([
    ["no role", [], "A new member sees no project until somebody gives them a role."],
    [
      "roles for groups",
      [{ group: "staff", project: "checkout", role: "viewer" }],
      "A new member gets the roles that step 4 gives their groups.",
    ],
    [
      "a role for every member",
      [{ all_members: true, project: "checkout", role: "viewer" }],
      "A new member gets Viewer in Checkout.",
    ],
    [
      "both",
      [
        { all_members: true, project: "checkout", role: "viewer" },
        { group: "staff", project: "search", role: "developer" },
      ],
      "A new member gets Viewer in Checkout, and the roles that step 4 gives their groups.",
    ],
  ])("says what a new member gets with %s", async (_, mappings, text) => {
    await openAdmission(oidcProvider({ auto_provision: true }), { mappings });

    await waitFor(() => expect(line("The first time")).toHaveTextContent(text));
  });
});
