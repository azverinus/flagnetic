import type { AuthProvider } from "@flagnetic/api";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { authProviderQuery } from "@/lib/auth-providers";
import {
  oauth2Draft,
  oidcDraft,
  oidcProvider,
  presetDraft,
  presetReady,
  samlDraft,
} from "@/test/auth-providers";
import { fakeServer, problem } from "@/test/fake-server";
import { openProviderPage, step, stepHeading } from "@/test/provider-page";
import { renderWithRouter } from "@/test/render";

import { AuthProviderScreen } from "./auth-provider-detail";

const steps = [
  /^Register this instance/,
  /^Connection/,
  /^Who may sign in/,
  /^Access/,
  /^Test/,
] as const;

/** The numbers of the steps that are unfolded. */
const openSteps = () =>
  steps.flatMap((title, index) => {
    const heading = within(step(title)).getAllByRole("button", { name: title })[0]!;
    return heading.getAttribute("aria-expanded") === "true" ? [index + 1] : [];
  });

const checklist = () => screen.getByRole("region", { name: /before you can enable|Nothing is/ });

describe("an auth provider's page", () => {
  it("opens a new draft on its first step, with the others folded to a line", async () => {
    await openProviderPage(presetDraft("github"));

    expect(openSteps()).toEqual([1]);
    expect(step(/^Connection/)).toHaveTextContent("The client ID and the client secret");
    expect(step(/^Connection/)).toHaveTextContent("2 missing");
    expect(step(/^Who may sign in/)).toHaveTextContent("1 missing");
    expect(step(/^Access/)).toHaveTextContent("optional");
    expect(await screen.findByText("Nobody gets a role through it yet")).toBeVisible();
  });

  it("opens a draft on the first step with something left once it was begun", async () => {
    await openProviderPage(
      presetDraft("github", {
        missing: ["domains"],
        client_id: "Ov23li",
        client_secret_set: true,
      }),
    );

    expect(openSteps()).toEqual([3]);
    expect(step(/^Connection/)).toHaveTextContent("Client Ov23li, secret stored");
  });

  it("starts an enabled provider with every step folded, each saying what is set", async () => {
    await openProviderPage(
      oidcProvider({
        domains: ["acme.example", "*.acme.example"],
        required_groups: ["staff"],
        member_count: 5,
        last_sign_in_at: "2026-11-03T00:00:00Z",
      }),
      { mappings: [{ all_members: true, project: "checkout", role: "viewer" }] },
    );

    expect(openSteps()).toEqual([]);
    expect(step(/^Register/)).toHaveTextContent("Redirect URI /sso/acme/callback");
    expect(step(/^Connection/)).toHaveTextContent(
      "https://login.acme.example, client flagnetic, secret stored",
    );
    expect(step(/^Who may sign in/)).toHaveTextContent("acme.example, *.acme.example · only staff");
    await waitFor(() =>
      expect(step(/^Access/)).toHaveTextContent("Every member: Viewer in Checkout"),
    );
    expect(screen.getByText(/^Since/)).toHaveTextContent("Since Nov 2, 2026");
    expect(screen.getByText("5 members")).toBeVisible();
    expect(screen.getByText(/^Last sign-in/)).toHaveTextContent("Last sign-in Nov 3, 2026");
    expect(screen.queryByRole("region", { name: /before you can enable/ })).toBeNull();
  });

  it("keeps one step open at a time, and folds the open one", async () => {
    const { user } = await openProviderPage(oidcDraft());

    await user.click(stepHeading("Connection"));
    expect(openSteps()).toEqual([2]);
    await user.click(stepHeading("Connection"));
    expect(openSteps()).toEqual([]);
  });

  it.each<[string, AuthProvider, string[]]>([
    ["a preset", presetDraft("yandex"), ["Client ID", "Client secret", "Email domains"]],
    ["OIDC", oidcDraft(), ["Issuer", "Client ID", "Client secret", "Email domains"]],
    [
      "OAuth 2.0",
      oauth2Draft(),
      [
        "Authorization URL",
        "Token URL",
        "User info URL",
        "Client ID",
        "Client secret",
        "Email domains",
      ],
    ],
    ["SAML", samlDraft(), ["Identity provider metadata", "Email domains"]],
  ])("lists what a draft of %s lacks, each leading to its step", async (_, provider, names) => {
    const { user } = await openProviderPage(provider);

    const items = within(checklist()).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(
      names.map((name) => `${name}, missingstep ${name === "Email domains" ? 3 : 2}`),
    );
    expect(checklist()).toHaveTextContent(`${names.length} things left before you can enable it`);

    await user.click(within(checklist()).getByRole("button", { name: /Email domains/ }));
    expect(openSteps()).toEqual([3]);
    expect(stepHeading("Who may sign in")).toHaveFocus();
  });

  it("keeps Enable off while something is missing, saying what", async () => {
    const { user, server } = await openProviderPage(
      oidcDraft({ missing: ["client_secret", "domains"], issuer: "https://login.acme.example" }),
    );

    const enable = screen.getAllByRole("button", { name: "Enable" })[0]!;
    expect(enable).toHaveAttribute("aria-disabled", "true");
    expect(enable).toHaveAccessibleDescription("Missing: Client secret and Email domains");
    await user.click(enable);
    expect(server.requests.some((request) => request.method === "POST")).toBe(false);
  });

  it("goes from step to step as a draft is saved, until nothing is missing", async () => {
    const { user, sent } = await openProviderPage(presetDraft("github"));

    await user.click(screen.getByRole("button", { name: "I have the client ID and secret" }));
    expect(openSteps()).toEqual([2]);

    const connection = within(step(/^Connection/));
    await user.type(connection.getByLabelText(/^Client ID/), "Ov23li");
    await user.type(connection.getByLabelText(/^Client secret/), "s3cret");
    await user.click(connection.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(openSteps()).toEqual([3]));
    expect(sent).toEqual([{ client_id: "Ov23li", client_secret: "s3cret" }]);
    expect(checklist()).toHaveTextContent("1 thing left before you can enable it");
    expect(checklist()).toHaveTextContent("Client ID, set");

    const admission = within(step(/^Who may sign in/));
    await user.type(admission.getByLabelText(/^Email domains/), "acme.example");
    await user.click(admission.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(openSteps()).toEqual([4]));
    expect(sent[1]).toEqual({ domains: ["acme.example"] });

    await user.click(within(step(/^Access/)).getByRole("button", { name: "Save and continue" }));
    expect(openSteps()).toEqual([5]);
  });

  it("stays on a step that still lacks something once it is saved", async () => {
    const { user } = await openProviderPage(presetDraft("github"));

    await user.click(stepHeading("Connection"));
    const connection = within(step(/^Connection/));
    await user.type(connection.getByLabelText(/^Client ID/), "Ov23li");
    await user.click(connection.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(checklist()).toHaveTextContent("2 things left"));
    expect(openSteps()).toEqual([2]);
  });

  it("enables a draft with nothing missing, and folds its steps", async () => {
    const ready = presetReady("github");
    const { user, held } = await openProviderPage(ready, {
      routes: {
        "POST /instance/auth-providers/github/enable": () => {
          held.provider = { ...ready, enabled: true, enabled_at: "2026-12-01T00:00:00Z" };
          return { status: 200, body: held.provider };
        },
      },
    });

    expect(checklist()).toHaveTextContent("Nothing is missing");
    expect(openSteps()).toEqual([5]);
    await user.click(within(step(/^Test/)).getByRole("button", { name: "Enable" }));

    expect(await screen.findByRole("button", { name: "Disable" })).toBeVisible();
    expect(openSteps()).toEqual([]);
    expect(screen.queryByRole("region", { name: "Nothing is missing" })).toBeNull();
  });

  it.each<[string, AuthProvider]>([
    ["Yandex ID, which verifies no email", presetReady("yandex")],
    ["Google with a required group", presetReady("google", { required_groups: ["staff"] })],
    [
      "an email read from another claim",
      oidcProvider({ enabled: false, claims: { email: "upn", name: "name", groups: "groups" } }),
    ],
  ])("warns that nobody new gets in through %s", async (_, provider) => {
    const { user } = await openProviderPage(provider);

    expect(checklist()).toHaveTextContent("But as set in step 3, nobody new gets in.");
    await user.click(within(checklist()).getByRole("button", { name: "step 3" }));
    expect(openSteps()).toEqual([3]);
  });

  it("reads the provider again when the server finds something missing after all", async () => {
    const { held, user } = await openProviderPage(presetReady("github"), {
      routes: {
        "POST /instance/auth-providers/github/enable": () => {
          held.provider = presetReady("github", { complete: false, missing: ["domains"] });
          return problem(409, "provider_incomplete", { missing: ["domains"] });
        },
      },
    });

    await user.click(screen.getAllByRole("button", { name: "Enable" })[0]!);

    await waitFor(() => expect(checklist()).toHaveTextContent("1 thing left"));
  });

  it("says a provider that was in use is disabled, and enables it", async () => {
    const was = oidcProvider({ enabled: false, member_count: 2 });
    const { user, held } = await openProviderPage(was, {
      routes: {
        "POST /instance/auth-providers/acme/enable": () => {
          held.provider = { ...was, enabled: true };
          return { status: 200, body: held.provider };
        },
      },
    });

    expect(screen.getByText("This provider is disabled")).toBeVisible();
    expect(openSteps()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Enable" }));

    expect(await screen.findByRole("button", { name: "Disable" })).toBeVisible();
  });

  it("keeps an edit when the provider is disabled meanwhile, which left the step's fields alone", async () => {
    const was = oidcProvider({ member_count: 1 });
    const { user, held, sent } = await openProviderPage(was, {
      routes: {
        "POST /instance/auth-providers/acme/disable": () => {
          held.provider = { ...was, enabled: false, version: was.version + 1 };
          return { status: 200, body: held.provider };
        },
      },
    });

    await user.click(stepHeading("Connection"));
    const id = within(step(/^Connection/)).getByLabelText("Client ID");
    await user.type(id, "-two");
    await user.click(screen.getByRole("button", { name: "Disable" }));
    await screen.findByRole("button", { name: "Enable" });

    expect(id).toHaveValue("flagnetic-two");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.type(within(step(/^Connection/)).getByLabelText("Client secret"), "s3cret");
    await user.click(within(step(/^Connection/)).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent).toEqual([{ client_id: "flagnetic-two", client_secret: "s3cret" }]),
    );
  });

  it("keeps an edit and offers the conflict when someone changed the same step", async () => {
    const was = oidcProvider();
    const { user, held, queryClient } = await openProviderPage(was, {
      routes: {
        "GET /instance/audit": { status: 200, body: { items: [] } },
      },
    });

    await user.click(stepHeading("Connection"));
    const id = within(step(/^Connection/)).getByLabelText("Client ID");
    await user.type(id, "-two");
    held.provider = { ...was, client_id: "theirs", version: was.version + 1 };
    await act(() => queryClient.refetchQueries({ queryKey: authProviderQuery("acme").queryKey }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Someone saved a change");
    expect(id).toHaveValue("flagnetic-two");
  });

  it("takes the whole page to the newer version a refused save was reloaded from", async () => {
    const was = oidcProvider();
    const { user, held } = await openProviderPage(was, {
      routes: {
        "PATCH /instance/auth-providers/acme": problem(412, "version_mismatch"),
      },
    });
    held.provider = { ...was, display_name: "Acme ID", version: was.version + 1 };

    await user.click(stepHeading("Who may sign in"));
    const admission = within(step(/^Who may sign in/));
    await user.click(admission.getByRole("switch", { name: "Link existing members by email" }));
    await user.click(admission.getByRole("button", { name: "Save" }));
    await user.click(await admission.findByRole("button", { name: "Reload and lose my edits" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Acme ID" })).toBeVisible();
    expect(admission.queryByRole("alert")).toBeNull();
  });

  it("keeps the page and its edits when a later read fails", async () => {
    let failing = false;
    const was = oidcProvider();
    const { user, queryClient } = await openProviderPage(was, {
      routes: {
        "GET /instance/auth-providers/acme": () =>
          failing ? problem(500, "internal") : { status: 200, body: was },
      },
    });

    await user.click(stepHeading("Connection"));
    const id = within(step(/^Connection/)).getByLabelText("Client ID");
    await user.type(id, "-two");
    failing = true;
    await act(() => queryClient.refetchQueries({ queryKey: authProviderQuery("acme").queryKey }));
    await waitFor(() =>
      expect(queryClient.getQueryState(authProviderQuery("acme").queryKey)?.status).toBe("error"),
    );
    await act(async () => {});

    expect(id).toBeVisible();
    expect(id).toHaveValue("flagnetic-two");
  });

  it("starts over for a provider created anew under the same slug", async () => {
    const was = oidcDraft();
    const { user, held, queryClient } = await openProviderPage(was);

    await user.click(stepHeading("Access"));
    const access = within(step(/^Access/));
    await user.click(await access.findByRole("button", { name: "Add a group" }));
    await user.type(access.getByLabelText("Group"), "staff");
    held.provider = { ...was, id: "0192f0c4-0000-7000-8000-000000000011" };
    await act(() => queryClient.refetchQueries({ queryKey: authProviderQuery("acme").queryKey }));

    await waitFor(() => expect(openSteps()).toEqual([1]));
    expect(screen.queryByDisplayValue("staff")).toBeNull();
  });

  it("says on a folded step that its edits are not saved, and keeps them", async () => {
    const { user } = await openProviderPage(oidcProvider());

    await user.click(stepHeading("Connection"));
    await user.type(within(step(/^Connection/)).getByLabelText("Client ID"), "-two");
    await user.click(stepHeading("Who may sign in"));

    expect(step(/^Connection/)).toHaveTextContent("Not saved");
    await user.click(stepHeading("Connection"));
    expect(within(step(/^Connection/)).getByLabelText("Client ID")).toHaveValue("flagnetic-two");
  });

  it("shows only why, the roles and the deletion while the provider's feature is off", async () => {
    await openProviderPage(presetReady("github", { member_count: 1 }), { features: ["passkeys"] });

    expect(screen.getByText("Feature off")).toBeVisible();
    expect(screen.getByText("The experimental feature GitHub is off")).toBeVisible();
    expect(screen.getByRole("link", { name: "Experimental features" })).toHaveAttribute(
      "href",
      "/admin/experimental-features",
    );
    expect(step(/^Access/)).toBeVisible();
    expect(screen.queryByRole("region", { name: /^Connection/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Enable" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete provider" })).toBeVisible();
  });

  it("marks a provider of an experimental feature, and no other", async () => {
    const { unmount } = await openProviderPage(presetDraft("google"));
    expect(screen.getByText("Experimental")).toBeVisible();
    unmount();

    await openProviderPage(oidcDraft());
    expect(screen.queryByText("Experimental")).toBeNull();
  });

  it("renames the provider from its menu", async () => {
    const { user, sent } = await openProviderPage(oidcProvider());

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Name and icon" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Name and icon" }));
    await user.clear(dialog.getByLabelText("Name"));
    await user.type(dialog.getByLabelText("Name"), "Acme ID");
    await user.click(dialog.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Acme ID" })).toBeVisible();
    expect(sent).toEqual([{ display_name: "Acme ID" }]);
  });

  it("deletes the provider and goes to the list, never saying it was not found", async () => {
    let deleted = false;
    let notFound = 0;
    const { router, user } = await openProviderPage(oidcProvider(), {
      routes: {
        "GET /instance/auth-providers/acme": () => {
          if (!deleted) return { status: 200, body: oidcProvider() };
          notFound++;
          return problem(404, "not_found");
        },
        "DELETE /instance/auth-providers/acme": () => {
          deleted = true;
          return { status: 204 };
        },
      },
    });

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Acme" });
    await user.click(within(dialog).getByRole("button", { name: "Delete provider" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/auth-providers"));
    expect(screen.queryByText("Auth provider not found")).not.toBeInTheDocument();
    // The page was not read again while shown, which would have said so.
    expect(notFound).toBe(0);
  });

  it("says why a provider that members signed in through cannot be deleted", async () => {
    const { user } = await openProviderPage(oidcProvider({ member_count: 3 }));

    const remove = screen.getByRole("button", { name: "Delete provider" });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription(/Members have signed in through it/);
    await user.click(remove);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says there is no such provider", async () => {
    fakeServer({ "GET /instance/auth-providers/acme": problem(404, "not_found") });
    await renderWithRouter(() => <AuthProviderScreen slug="acme" />);

    expect(await screen.findByRole("heading", { name: "Auth provider not found" })).toBeVisible();
  });
});
