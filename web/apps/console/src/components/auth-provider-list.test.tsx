import type { AuthProvider, ExperimentalFeatureName } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { oidcDraft, oidcProvider, presetReady, samlProvider } from "@/test/auth-providers";
import { fakeServer, problem } from "@/test/fake-server";
import { renderWithRouter, signedInClient } from "@/test/render";

import { AuthProviderList } from "./auth-provider-list";

const acme = oidcProvider({ domains: ["acme.example", "*.acme.example"] });
const globex = samlProvider({
  slug: "globex",
  display_name: "Globex",
  enabled: false,
  member_count: 7,
});
const github = presetReady("github", { enabled: true });

const every: ExperimentalFeatureName[] = ["github", "google", "yandex", "oauth2"];

async function open(
  items: AuthProvider[],
  {
    features = every,
    routes = {},
  }: { features?: ExperimentalFeatureName[]; routes?: Parameters<typeof fakeServer>[0] } = {},
) {
  const held = { items };
  const server = fakeServer({
    "GET /instance/auth-providers": () => ({ status: 200, body: { items: held.items } }),
    ...routes,
  });
  const rendered = await renderWithRouter(
    () => <AuthProviderList />,
    "/",
    signedInClient("ada", { experimental_features: features }),
  );
  await screen.findAllByRole("button", { name: /New provider/ });
  return { ...rendered, server, held, user: userEvent.setup() };
}

/** Opens a provider's row menu. */
async function menuOf(user: ReturnType<typeof userEvent.setup>, provider: string) {
  await user.click(await screen.findByRole("button", { name: `Actions for ${provider}` }));
  return within(await screen.findByRole("menu"));
}

describe("the auth provider list", () => {
  it("shows what each provider is, whom it vouches for, its members and its state", async () => {
    await open([acme, globex, github, oidcDraft({ slug: "keycloak", display_name: "Keycloak" })]);

    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Name",
      "Protocol",
      "Domains",
      "Members",
      "Status",
      "Actions",
    ]);
    const row = (name: RegExp) =>
      within(screen.getByRole("row", { name }))
        .getAllByRole("cell")
        .slice(0, 5)
        .map((cell) => cell.textContent);
    expect(row(/Acme/)).toEqual([
      "Acmeacme",
      "OpenID Connect",
      "acme.example,*.acme.example",
      "0",
      "Enabled",
    ]);
    expect(row(/Globex/)).toEqual(["Globexglobex", "SAML", "acme.example", "7", "Disabled"]);
    expect(row(/GitHub/)).toEqual([
      "GitHubExperimentalgithub",
      "GitHub",
      "acme.example",
      "0",
      "Enabled",
    ]);
    expect(row(/Keycloak/)).toEqual([
      "Keycloakkeycloak",
      "OpenID Connect",
      "None yet",
      "0",
      "Draft",
    ]);
  });

  it("says so when there is none, and offers to add one", async () => {
    await open([]);

    expect(screen.getByText("No auth provider yet.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New provider" })).toHaveLength(1);
  });

  it.each([[[]], [[acme]]])("speaks of passkeys only while they are on", async (items) => {
    const { unmount } = await open(items, { features: ["passkeys"] });
    expect(screen.getByText(/passkey/)).toBeVisible();
    unmount();

    await open(items, { features: [] });
    expect(screen.getByText(/with (a|their) password/)).toBeVisible();
    expect(screen.queryByText(/passkey/)).toBeNull();
  });

  it("goes on with a draft's setup from its row", async () => {
    const { user, router } = await open([oidcDraft()]);

    const menu = await menuOf(user, "Acme");
    expect(menu.queryByRole("menuitem", { name: /Enable/ })).toBeNull();
    await user.click(menu.getByRole("menuitem", { name: "Continue setup of Acme" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/auth-providers/acme"));
  });

  it("keeps the row of a provider whose feature is off, with the switch and Delete", async () => {
    const { user } = await open([{ ...github, enabled: false }], { features: [] });

    const row = within(screen.getByRole("row", { name: /GitHub/ }));
    expect(row.getByText("Feature off")).toBeVisible();
    expect(row.getByRole("link", { name: "Switch it on" })).toHaveAttribute(
      "href",
      "/admin/experimental-features",
    );
    const menu = await menuOf(user, "GitHub");
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Delete"]);
  });

  it("enables and disables a provider in a click", async () => {
    const { user, held, server } = await open([acme, globex], {
      routes: {
        "POST /instance/auth-providers/globex/enable": () => {
          held.items = [acme, { ...globex, enabled: true }];
          return { status: 200, body: held.items[1] };
        },
        "POST /instance/auth-providers/acme/disable": {
          status: 200,
          body: { ...acme, enabled: false },
        },
      },
    });

    await user.click(
      (await menuOf(user, "Globex")).getByRole("menuitem", { name: "Enable Globex" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("row", { name: /Globex/ })).toHaveTextContent("Enabled"),
    );
    await user.click((await menuOf(user, "Acme")).getByRole("menuitem", { name: "Disable Acme" }));

    await waitFor(() =>
      expect(server.requests.some((r) => r.url.endsWith("/auth-providers/acme/disable"))).toBe(
        true,
      ),
    );
  });

  it("says why a provider that members signed in through is not deleted", async () => {
    const { user } = await open([globex]);

    const remove = (await menuOf(user, "Globex")).getByRole("menuitem", { name: /Delete Globex/ });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription(/Members have signed in through it/);
  });

  it("explains a refused deletion, and keeps the provider", async () => {
    const { user } = await open([acme], {
      routes: {
        "DELETE /instance/auth-providers/acme": problem(409, "provider_in_use", {
          used_by: ["identities"],
        }),
      },
    });

    await user.click((await menuOf(user, "Acme")).getByRole("menuitem", { name: "Delete Acme" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Acme" });
    await user.click(screen.getByRole("button", { name: "Delete provider" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The provider is still used by linked identities. Disable it instead",
    );
    expect(dialog).toBeInTheDocument();
  });

  it("deletes a provider nothing depends on", async () => {
    const { user, held, server } = await open([acme], {
      routes: {
        "DELETE /instance/auth-providers/acme": () => {
          held.items = [];
          return { status: 204 };
        },
      },
    });

    await user.click((await menuOf(user, "Acme")).getByRole("menuitem", { name: "Delete Acme" }));
    await screen.findByRole("dialog", { name: "Delete Acme" });
    await user.click(screen.getByRole("button", { name: "Delete provider" }));

    expect(await screen.findByText("No auth provider yet.")).toBeInTheDocument();
    expect(server.requests.some((r) => r.method === "DELETE")).toBe(true);
  });

  it("creates a draft in its dialog and goes to the draft's page", async () => {
    const { user, router } = await open([acme], {
      routes: {
        "POST /instance/auth-providers": { status: 201, body: presetReady("github") },
      },
    });

    await user.click(screen.getByRole("button", { name: "New provider" }));
    const dialog = within(await screen.findByRole("dialog", { name: "New auth provider" }));
    await user.click(dialog.getByRole("button", { name: "Create draft" }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/admin/auth-providers/github"),
    );
  });
});
