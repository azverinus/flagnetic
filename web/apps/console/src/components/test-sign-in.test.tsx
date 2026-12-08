import type { AuthProvider, TestSignIn } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { oidcDraft, oidcProvider, presetReady, samlProvider } from "@/test/auth-providers";
import { problem } from "@/test/fake-server";
import { openProviderPage, step, stepHeading } from "@/test/provider-page";

const test = "0192f0c4-0000-7000-8000-00000000000a";
const startURL = "https://login.acme.example/auth?state=1";
const started = { status: 200, body: { start_url: startURL } };
const ivan = { id: "m1", email: "ivan@acme.example", display_name: "Ivan Petrov" };

function result(changes: Partial<TestSignIn> = {}): TestSignIn {
  return {
    id: test,
    claims: {
      subject: "583231",
      email: ivan.email,
      email_verified: true,
      name: ivan.display_name,
      groups: ["eng", "everyone"],
    },
    verdict: {
      outcome: "provision",
      member: { email: ivan.email, display_name: ivan.display_name },
    },
    required_groups: { required: [], matched: [] },
    grants: [],
    instance_admin: false,
    expires_at: "2026-12-08T12:10:00Z",
    ...changes,
  };
}

const refusal = (code: string, changes: Partial<TestSignIn> = {}) =>
  result({ verdict: { outcome: "refuse", code }, ...changes });

/** Opens the page as the browser comes back to it, and waits for the result. */
async function comeBack(
  provider: AuthProvider,
  answer: TestSignIn,
  routes: NonNullable<Parameters<typeof openProviderPage>[1]>["routes"] = {},
) {
  const at = `/instance/auth-providers/${provider.slug}`;
  const page = await openProviderPage(provider, {
    test,
    routes: {
      [`GET ${at}/test-sign-ins/${test}`]: { status: 200, body: answer },
      [`POST ${at}/test-sign-in`]: started,
      ...routes,
    },
  });
  const region = await screen.findByRole("region", { name: "Result of the test sign-in" });
  return {
    ...page,
    region,
    verdict: () => within(region).getByRole("heading", { level: 3 }),
    row: (name: string) => within(region).getByRole("definition", { name }),
  };
}

describe("starting a test sign-in", () => {
  it("sends this tab to the identity provider", async () => {
    const provider = oidcProvider();
    const { user, left } = await openProviderPage(provider, {
      routes: { "POST /instance/auth-providers/acme/test-sign-in": started },
    });
    await user.click(stepHeading("Test"));

    await user.click(within(step(/^Test/)).getByRole("button", { name: "Test sign-in" }));

    await waitFor(() => expect(left).toEqual([startURL]));
  });

  it("works on a draft that only lacks its domains", async () => {
    const { user, left } = await openProviderPage(
      oidcProvider({ enabled: false, complete: false, missing: ["domains"], domains: [] }),
      { routes: { "POST /instance/auth-providers/acme/test-sign-in": started } },
    );
    await user.click(stepHeading("Test and enable"));

    await user.click(within(step(/^Test/)).getByRole("button", { name: "Test sign-in" }));

    await waitFor(() => expect(left).toEqual([startURL]));
  });

  it("waits for the connection of a draft", async () => {
    const { user, server } = await openProviderPage(oidcDraft());
    await user.click(stepHeading("Test and enable"));
    const button = within(step(/^Test/)).getByRole("button", { name: "Test sign-in" });

    expect(button).toHaveAccessibleDescription("Fill in the connection in step 2 first.");
    await user.click(button);
    expect(server.requests.some((request) => request.method === "POST")).toBe(false);
  });

  it("is offered above the steps once nothing is missing, and says in the last one why it did not start", async () => {
    const { user, left } = await openProviderPage(presetReady("github"), {
      routes: {
        "POST /instance/auth-providers/github/test-sign-in": problem(502, "provider_unreachable"),
      },
    });
    const checklist = within(screen.getByRole("region", { name: "Nothing is missing" }));
    await user.click(stepHeading("Connection"));

    await user.click(checklist.getByRole("button", { name: "Test sign-in" }));

    const alert = await within(step(/^Test/)).findByRole("alert");
    expect(alert).toBeVisible();
    expect(alert).toHaveTextContent("The test sign-in did not start");
    expect(alert).toHaveTextContent("The identity provider could not be reached");
    expect(left).toEqual([]);
  });
});

describe("the result of a test sign-in", () => {
  it("says first whom a sign-in would create and with which roles, then why, then what was sent", async () => {
    const { region, verdict, row } = await comeBack(
      oidcProvider({ auto_provision: true }),
      result({
        required_groups: { required: ["eng", "ops"], matched: ["eng"] },
        grants: [
          { project: "checkout", role: "viewer", groups: [], all_members: true },
          { project: "search", role: "developer", groups: ["eng"], all_members: false },
        ],
      }),
    );

    expect(region).toBeVisible();
    expect(region).toHaveFocus();
    expect(verdict()).toHaveTextContent("Would create the member Ivan Petrov (ivan@acme.example)");
    expect(region).toHaveTextContent("and give them Viewer in Checkout and Developer in Search");
    expect(
      within(region)
        .getAllByRole("heading")
        .slice(1)
        .map((heading) => heading.textContent),
    ).toEqual(["How it was decided", "What Acme sent"]);
    expect(row("Email domain")).toHaveTextContent("Matches acme.example");
    expect(row("Required groups")).toHaveTextContent("In eng");
    expect(
      within(row("Roles"))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Viewer in Checkout · every member", "Developer in Search · eng"]);
    expect(row("Account ID")).toHaveTextContent("583231");
    expect(row("Email")).toHaveTextContent("ivan@acme.example");
    expect(row("Email verified")).toHaveTextContent("Yes");
    expect(row("Name")).toHaveTextContent("Ivan Petrov");
    expect(row("Groups")).toHaveTextContent("eng, everyone");
  });

  it("counts the roles it would give once there are many, and lists them all below", async () => {
    const grants = ["viewer", "developer", "owner"].map((role) => ({
      project: "checkout",
      role,
      groups: ["eng"],
      all_members: false,
    }));
    const { region, row } = await comeBack(
      oidcProvider(),
      result({ grants, instance_admin: true }),
    );

    expect(region).toHaveTextContent("and give them 4 roles");
    expect(within(row("Roles")).getAllByRole("listitem")).toHaveLength(4);
    expect(row("Roles")).toHaveTextContent("Instance admin");
  });

  it("warns that a new member would see nothing, and leads to the roles", async () => {
    const { region, row, user } = await comeBack(oidcProvider(), result());

    expect(region).toHaveTextContent("with no role, so they would see no project.");
    expect(row("Roles")).toHaveTextContent("None through this provider");
    await user.click(within(region).getByRole("button", { name: "step 4" }));
    expect(stepHeading("Access")).toHaveAttribute("aria-expanded", "true");
  });

  it.each([
    [
      "sign_in",
      oidcProvider(),
      "Would sign in as Ivan Petrov (ivan@acme.example)",
      "because this Acme account is linked to them already",
      "Not asked: the account is linked already",
    ],
    [
      "link",
      oidcProvider({ link_by_email: true }),
      "Would sign in as the existing member Ivan Petrov (ivan@acme.example)",
      "because the address matches",
      "Matches acme.example",
    ],
    [
      "link",
      oidcProvider({ domains: ["other.example"] }),
      "Would sign in as the existing member Ivan Petrov (ivan@acme.example)",
      "because the directory created them for it",
      "Not asked: the directory created the member for this account",
    ],
    [
      "link",
      oidcProvider({ link_by_email: true, domains: ["other.example"] }),
      "Would sign in as the existing member Ivan Petrov (ivan@acme.example)",
      "because the directory created them for it",
      "Not asked: the directory created the member for this account",
    ],
    [
      "activate_invitation",
      oidcProvider(),
      "Would accept the invitation of Ivan Petrov (ivan@acme.example)",
      "and make them an active member",
      "Matches acme.example",
    ],
  ] as const)("tells %s of a member who exists", async (outcome, provider, title, why, domain) => {
    const { region, verdict, row } = await comeBack(
      provider,
      result({ verdict: { outcome, member: ivan } }),
    );

    expect(verdict()).toHaveTextContent(title);
    expect(region).toHaveTextContent(why);
    expect(row("Email domain")).toHaveTextContent(domain);
  });

  it("quotes the sign-in page to a person outside the required groups, and leads to them", async () => {
    const { region, verdict, row, user } = await comeBack(
      presetReady("github"),
      refusal("group_not_allowed", { required_groups: { required: ["acme", "lab"], matched: [] } }),
    );

    expect(verdict()).toHaveTextContent("Would be refused: not in acme or lab");
    expect(region).toHaveTextContent(
      "The sign-in page would say: “Your GitHub account is not in a group that may sign in here”",
    );
    expect(region).toHaveTextContent("check that the organization lets this OAuth app see");
    expect(row("Required groups")).toHaveTextContent("In none of acme, lab");
    expect(row("Organizations and teams")).toHaveTextContent("eng, everyone");
    expect(within(region).queryByRole("definition", { name: "Roles" })).toBeNull();
    await user.click(within(region).getByRole("button", { name: "step 3" }));
    expect(stepHeading("Who may sign in")).toHaveAttribute("aria-expanded", "true");
  });

  const claims = result().claims!;
  it.each([
    [
      "an address outside the domains",
      oidcProvider({ domains: ["other.example"] }),
      refusal("email_not_allowed"),
      "Would be refused: the address is outside your domains",
      /“Only work addresses can sign in this way”.*If ivan@acme\.example should get in, add its domain in step 3/,
    ],
    [
      "a draft without domains",
      oidcDraft({ missing: ["domains"] }),
      refusal("email_not_allowed"),
      "Would be refused: no email domain is set yet",
      /Add the domains whose addresses you trust in step 3/,
    ],
    [
      "a personal Google account",
      presetReady("google"),
      refusal("email_not_allowed"),
      "Would be refused: not a Workspace account of your domains",
      /the Google account is personal.*only when the person is invited, or is a member who linked it/,
    ],
    [
      "an account of a Workspace whose own domain is not listed",
      presetReady("google"),
      refusal("email_not_allowed", { claims: { ...claims, hd: "acme-group.example" } }),
      "Would be refused: not a Workspace account of your domains",
      /of the Workspace acme-group\.example\..*add acme-group\.example in step 3/,
    ],
    [
      "a personal Google account outside the domains",
      presetReady("google"),
      refusal("email_not_allowed", { claims: { ...claims, email: "ivan@mail.example" } }),
      "Would be refused: the address is outside your domains",
      /personal Google account, so adding its domain would not let it in/,
    ],
    [
      "a Google account of another Workspace",
      presetReady("google"),
      refusal("email_not_allowed", {
        claims: { ...claims, email: "ivan@other.example", hd: "other.example" },
      }),
      "Would be refused: the address is outside your domains",
      /If ivan@other\.example should get in, add its domain in step 3/,
    ],
    [
      "a provider that sent no groups",
      oidcProvider(),
      refusal("group_not_allowed", {
        claims: { ...claims, groups: undefined },
        required_groups: { required: ["eng"], matched: [] },
      }),
      "Would be refused: not in eng",
      /Acme sent no list of groups.*groups claim in step 2/,
    ],
    [
      "a SAML provider that sent no groups",
      samlProvider(),
      refusal("group_not_allowed", {
        claims: { ...claims, groups: undefined },
        required_groups: { required: ["eng"], matched: [] },
      }),
      "Would be refused: not in eng",
      /Acme SAML sent no list of groups\. .*name of the groups attribute in step 2/,
    ],
    [
      "groups required of a service that has none",
      presetReady("yandex"),
      refusal("group_not_allowed", { required_groups: { required: ["eng"], matched: [] } }),
      "Would be refused: not in eng",
      /Yandex sends no groups, so everybody is refused/,
    ],
    [
      "an address nobody has",
      oidcProvider(),
      refusal("member_not_found"),
      "Would be refused: nobody here has this address",
      /“No member of this instance matches.*Invite the person, or turn on “Create members/,
    ],
    [
      "a member who did not link the account",
      oidcProvider(),
      refusal("member_not_found", {
        verdict: { outcome: "refuse", code: "member_not_found", member: ivan },
      }),
      "Would be refused: the account is not linked to Ivan Petrov (ivan@acme.example)",
      /Turn on “Link existing members by email” in step 3/,
    ],
    [
      "an unverified address",
      oidcProvider(),
      refusal("member_not_found", { claims: { ...claims, email_verified: false } }),
      "Would be refused: the address is not verified",
      /turn off “Require a verified email” in step 3/,
    ],
    [
      "no address",
      oidcProvider(),
      refusal("member_not_found", { claims: { ...claims, email: "" } }),
      "Would be refused: Acme sent no email address",
      /name of the email claim in step 2/,
    ],
    [
      "a user name in place of the address",
      samlProvider(),
      refusal("member_not_found", { claims: { ...claims, email: "ivan" } }),
      "Would be refused: Acme SAML sent no email address",
      /name of the email attribute in step 2/,
    ],
    [
      "an address no member can have",
      oidcProvider(),
      refusal("sso_failed"),
      "Would be refused: no member can have this address",
      /Check the email that Acme sent/,
    ],
    [
      "a code it does not know",
      oidcProvider(),
      refusal("something_new"),
      "Would be refused",
      /something_new/,
    ],
  ])("explains a refusal of %s", async (_, provider, answer, title, advice) => {
    const { region, verdict } = await comeBack(provider, answer);

    expect(verdict().textContent).toBe(title);
    expect(region).toHaveTextContent(advice);
  });

  it.each([
    ["matches none of the domains", oidcProvider({ domains: ["other.example"] }), "No match"],
    ["has no domain to match", oidcDraft({ missing: ["domains"] }), "No domain is set"],
  ])("says the address decided it when it %s", async (_, provider, decided) => {
    const { region, row } = await comeBack(provider, refusal("email_not_allowed"));

    expect(within(region).getByRole("group", { name: "How it was decided" })).toBeVisible();
    expect(row("Email domain").textContent).toBe(decided);
  });

  it("leads to the page of a deactivated member", async () => {
    const { region, verdict } = await comeBack(
      oidcProvider(),
      refusal("member_deactivated", {
        verdict: { outcome: "refuse", code: "member_deactivated", member: ivan },
      }),
    );

    expect(verdict()).toHaveTextContent("Ivan Petrov (ivan@acme.example) is deactivated");
    expect(within(region).getByRole("link", { name: "their page" })).toHaveAttribute(
      "href",
      "/admin/members/m1",
    );
  });

  it("names the provider the domain is enforced to", async () => {
    const { region, verdict } = await comeBack(
      oidcProvider(),
      refusal("sso_required", {
        verdict: { outcome: "refuse", code: "sso_required", provider: "okta" },
      }),
      {
        "GET /instance/auth-providers": {
          status: 200,
          body: { items: [oidcProvider({ slug: "okta", display_name: "Okta" })] },
        },
      },
    );

    await waitFor(() =>
      expect(verdict()).toHaveTextContent(
        "Would be refused: acme.example signs in through Okta only",
      ),
    );
    expect(region).toHaveTextContent("“Your email address signs in through Okta only.");
    expect(within(region).getByRole("link", { name: "Auth settings" })).toHaveAttribute(
      "href",
      "/admin/auth-settings",
    );
  });

  it.each([
    [
      "idp_error",
      oidcProvider(),
      /denied access, or Acme does not let them use this app.*server's log has the cause.*idp_error/,
    ],
    [
      "idp_error",
      presetReady("github"),
      /denied access, or GitHub did not answer their addresses, organizations or teams/,
    ],
    [
      "idp_error",
      samlProvider(),
      /refused the sign-in.*Acme SAML does not let them use this app.*server's log has the cause.*idp_error/,
    ],
    ["sso_failed", oidcProvider(), /failed\. Try again.*client secret in step 2.*sso_failed/],
    [
      "sso_failed",
      samlProvider(),
      /failed\. Try again.*metadata in step 2.*entity ID.*step 1.*sso_failed/,
    ],
    ["attempt_mismatch", oidcProvider(), /started in another browser or window/],
  ])("explains %s, after which nobody came back", async (code, provider, why) => {
    const { region, verdict } = await comeBack(
      provider,
      refusal(code, { claims: undefined, required_groups: undefined }),
    );

    expect(verdict()).toHaveTextContent("The sign-in did not come back with an account");
    expect(region).toHaveTextContent(why);
    expect(within(region).queryByText("How it was decided")).toBeNull();
    expect(within(region).queryByText(/^What .* sent$/)).toBeNull();
  });

  it("says of each claim that was not sent", async () => {
    const { row } = await comeBack(
      presetReady("google"),
      refusal("email_not_allowed", {
        claims: { subject: "1048", email: "", email_verified: false, name: "" },
      }),
    );

    expect(row("Email")).toHaveTextContent("Not sent");
    expect(row("Email verified")).toHaveTextContent("No, or not sent");
    expect(row("Name")).toHaveTextContent("Not sent");
    expect(row("Workspace domain")).toHaveTextContent("Not sent");
    expect(screen.queryByRole("definition", { name: "Groups" })).toBeNull();
  });

  it("tells no groups from no list of them", async () => {
    const { row, unmount } = await comeBack(
      oidcProvider(),
      result({ claims: { ...claims, groups: [] } }),
    );
    expect(row("Groups")).toHaveTextContent("None");
    unmount();

    const other = await comeBack(
      samlProvider(),
      result({ claims: { ...claims, groups: undefined } }),
    );
    expect(other.row("Groups")).toHaveTextContent("No list of them was sent");
    expect(other.row("Email verified")).toHaveTextContent("Not sent");
  });

  it("tries again from the result", async () => {
    const { region, user, left } = await comeBack(oidcProvider(), result());

    await user.click(within(region).getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(left).toEqual([startURL]));
  });

  it("is forgotten once the settings it was for are saved", async () => {
    const { user } = await comeBack(oidcProvider(), result());

    await user.click(stepHeading("Connection"));
    const connection = within(step(/^Connection/));
    await user.type(connection.getByLabelText("Client secret"), "again");
    await user.click(connection.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByText("What Acme sent")).toBeNull());
  });

  it("is forgotten once the roles are saved, and kept when there was nothing to save", async () => {
    const draft = oidcProvider({ enabled: false, enabled_at: undefined });
    const { user } = await comeBack(draft, result(), {
      "GET /instance/auth-providers/acme/group-mappings": {
        status: 200,
        body: { items: [{ group: "eng", project: "checkout", role: "viewer" }] },
        headers: { ETag: '"1"' },
      },
      "PUT /instance/auth-providers/acme/group-mappings": {
        status: 200,
        body: { granted: 0, revoked: 1, kept_instance_admin: 0 },
        headers: { ETag: '"2"' },
      },
    });
    const access = within(step(/^Access/));

    await user.click(stepHeading("Access"));
    await user.click(await access.findByRole("button", { name: "Save and continue" }));
    expect(screen.getByText("What Acme sent")).toBeVisible();

    await user.click(stepHeading("Access"));
    await user.click(access.getByRole("button", { name: "Remove row 1" }));
    await user.click(access.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(screen.queryByText("What Acme sent")).toBeNull());
  });

  it("marks the last step of a draft done only by a test that got in", async () => {
    const draft = oidcProvider({ enabled: false, enabled_at: undefined });
    const { unmount } = await comeBack(draft, refusal("member_not_found"));
    expect(step(/^Test/)).toHaveTextContent(/^5/);
    unmount();

    await comeBack(draft, result());
    expect(step(/^Test/)).not.toHaveTextContent(/^5/);
  });

  it("says that the result is gone", async () => {
    await openProviderPage(oidcProvider(), {
      test,
      routes: {
        [`GET /instance/auth-providers/acme/test-sign-ins/${test}`]: problem(404, "not_found"),
      },
    });

    expect(await screen.findByText("The result of this test is gone")).toBeVisible();
  });

  it("offers to read a result again that could not be read", async () => {
    await openProviderPage(oidcProvider(), {
      test,
      routes: {
        [`GET /instance/auth-providers/acme/test-sign-ins/${test}`]: problem(500, "internal"),
      },
    });

    const alert = await within(step(/^Test/)).findByRole("alert");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeVisible();
  });

  it("is not read while the provider's feature is off, which the page says", async () => {
    const { server } = await openProviderPage(presetReady("github"), { test, features: [] });

    expect(
      screen.getByText("The result of your test sign-in cannot be read until then either."),
    ).toBeVisible();
    expect(server.requests.some((request) => request.url.includes("test-sign-ins"))).toBe(false);
  });
});
