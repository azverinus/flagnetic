import type { Environment, Me, Project, ProjectSummary } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import { meQuery } from "@/lib/queries";
import { fakeServer, problem, reply } from "@/test/fake-server";
import { activateForTests, renderRoute, signedInClient } from "@/test/render";

// The first render of a route loads the whole route tree, which on a loaded
// runner takes longer than a test is allowed; loading it here keeps that cost
// out of whichever test happens to run first.
beforeAll(async () => {
  activateForTests("en");
  await import("@/routeTree.gen");
}, 60_000);

const checkout: Project = {
  id: "0192a000-0000-7000-8000-000000000100",
  key: "checkout",
  name: "Checkout",
  description: "Cart, payment and order confirmation",
  member_count: 9,
  flag_count: 37,
  environment_count: 2,
  version: 1,
};

const storefront: Project = {
  ...checkout,
  id: "0192a000-0000-7000-8000-000000000101",
  key: "storefront",
  name: "Storefront",
  description: "Catalogue and search",
  member_count: 1,
  flag_count: 1,
  environment_count: 1,
};

const environment = (key: string, sort: number, isProtected = false): Environment =>
  ({
    id: `0192a000-0000-7000-8000-00000000020${sort}`,
    key,
    name: key,
    protected: isProtected,
    sort_order: sort,
  }) as unknown as Environment;

const summary: ProjectSummary = {
  flags: { total: 37, temporary: 21, stale: 4, archived: 2 },
  experiments: { draft: 1, running: 2, stopped: 5, archived: 0 },
  segments: 6,
  change_requests_awaiting_me: 3,
  sdks_seen_24h: { server: 5, client: 9 },
  environments: [
    {
      key: "staging",
      flags_on: 12,
      experiments_running: 0,
      sdks_seen_24h: { server: 1, client: 2 },
      sdk_keys: 2,
      ruleset_version: 7,
      last_changed_at: "2026-11-01T10:00:00Z",
    },
    {
      key: "production",
      flags_on: 30,
      experiments_running: 2,
      sdks_seen_24h: { server: 4, client: 7 },
      sdk_keys: 3,
      ruleset_version: 9,
      last_changed_at: "2026-11-02T10:00:00Z",
    },
  ],
};

/** What the project's shell and overview read, answered with the fixtures. */
const projectShell = {
  "GET /projects": reply({ items: [checkout] }),
  "GET /projects/checkout": reply(checkout),
  "GET /projects/checkout/me": reply({ grants: [], permissions: ["project.read"] }),
  "GET /roles": reply({ items: [] }),
  "GET /webhooks": reply({ items: [] }),
  "GET /projects/checkout/environments": reply({
    items: [environment("staging", 1), environment("production", 2, true)],
  }),
  "GET /projects/checkout/summary": reply(summary),
  "GET /projects/checkout/experiments": reply({ items: [], next_cursor: null }),
  "GET /projects/checkout/change-requests": reply({ items: [], next_cursor: null }),
} as const;

/** A signed-in member, an instance admin when asked. */
function member(instanceAdmin: boolean) {
  const client = signedInClient();
  const me = client.getQueryData<Me>(meQuery.queryKey)!;
  client.setQueryData(meQuery.queryKey, {
    ...me,
    member: { ...me.member!, instance_admin: instanceAdmin },
  });
  return client;
}

describe("the project overview", () => {
  it("shows the project summary's figures as stat cards, each opening its list", async () => {
    fakeServer(projectShell);
    await renderRoute("/projects/checkout");

    const flags = await screen.findByRole("link", { name: /Flags\s*37\s*21 temporary · 4 stale/ });
    expect(flags).toHaveAttribute("href", "/projects/checkout/flags");
    expect(
      screen.getByRole("link", { name: /Experiments running\s*2\s*1 draft · 5 stopped/ }),
    ).toHaveAttribute("href", "/projects/checkout/experiments");
    expect(
      screen.getByRole("link", { name: /Change requests\s*3\s*awaiting your decision/ }),
    ).toHaveAttribute("href", "/projects/checkout/change-requests?tab=awaiting");
    expect(screen.getByText("SDKs seen, 24 h")).toBeVisible();
    expect(screen.getByText("5 server · 9 client")).toBeVisible();
    expect(screen.getByRole("link", { name: "Go to flags" })).toHaveAttribute(
      "href",
      "/projects/checkout/flags",
    );
  });

  it("lists each environment as a card with its figures, opening the environment", async () => {
    fakeServer(projectShell);
    await renderRoute("/projects/checkout");

    const list = await screen.findByRole("list", { name: "Environments" });
    const cards = within(list).getAllByRole("listitem");
    expect(cards.map((card) => card.textContent)).toEqual([
      expect.stringContaining("staging"),
      expect.stringContaining("production"),
    ]);
    expect(within(cards[1]!).getByRole("link", { name: /production/ })).toHaveAttribute(
      "href",
      "/projects/checkout/environments/production",
    );
    const production = cards[1]!;
    await waitFor(() => expect(production).toHaveTextContent("30 of 37"));
    expect(production).toHaveTextContent("Protected");
    expect(production).toHaveTextContent("2 running");
    expect(production).toHaveTextContent(/SDKs seen\s*11/);
    expect(screen.getByRole("link", { name: "Manage environments" })).toHaveAttribute(
      "href",
      "/projects/checkout/environments",
    );
  });

  it("lists what needs attention from the summary, and no recent activity", async () => {
    const server = fakeServer(projectShell);
    await renderRoute("/projects/checkout");

    expect(
      await screen.findByRole("link", { name: /3 change requests await your decision/ }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: /4 stale flags/ })).toBeVisible();
    expect(screen.queryByText("Recent activity")).toBeNull();
    const paths = server.requests.map((request) => new URL(request.url).pathname);
    expect(paths).not.toContain("/api/v1/projects/checkout/audit");
  });

  it("says where the summary failed, with a way to ask again, and still lists the environments", async () => {
    let refuse = true;
    fakeServer({
      ...projectShell,
      "GET /projects/checkout/summary": () =>
        refuse ? problem(500, "internal") : { status: 200, body: summary },
    });
    await renderRoute("/projects/checkout");

    const failure = await screen.findByRole("alert");
    const environments = await screen.findByRole("list", { name: "Environments" });
    expect(within(environments).getAllByRole("listitem")).toHaveLength(2);
    expect(environments).not.toHaveTextContent("Flags on");

    refuse = false;
    await userEvent.click(within(failure).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: /Flags\s*37/ })).toBeVisible();
  });
});

describe("the projects screen", () => {
  it("shows each project as a card with its counts, opening its overview", async () => {
    fakeServer({ "GET /projects": reply({ items: [checkout, storefront] }) });
    await renderRoute("/?all=true", member(false));

    const list = await screen.findByRole("list", { name: "Projects" });
    const card = within(list).getAllByRole("listitem")[0]!;
    expect(within(card).getByRole("link", { name: "Checkout" })).toHaveAttribute(
      "href",
      "/projects/checkout",
    );
    expect(card).toHaveTextContent("Cart, payment and order confirmation");
    expect(card).toHaveTextContent("37 flags · 2 environments");
    expect(card).toHaveTextContent("9 members");
    expect(screen.queryByRole("button", { name: "New project" })).toBeNull();
  });

  it("finds a project by its key, keeping the search in the address", async () => {
    fakeServer({ "GET /projects": reply({ items: [checkout, storefront] }) });
    const { router } = await renderRoute("/?all=true", member(false));
    const user = userEvent.setup();

    await screen.findByRole("link", { name: "Checkout" });
    await user.type(screen.getByRole("searchbox"), "storef");

    await waitFor(() => expect(screen.queryByRole("link", { name: "Checkout" })).toBeNull());
    expect(screen.getByRole("link", { name: "Storefront" })).toBeVisible();
    await waitFor(() => expect(router.state.location.search).toEqual({ all: true, q: "storef" }));

    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "nothing like it");
    expect(await screen.findByText("No project matches the search.")).toBeVisible();
  });

  it("creates a project in a dialog for an instance admin, then opens it", async () => {
    const server = fakeServer({
      ...projectShell,
      "GET /projects": reply({ items: [storefront] }),
      "POST /projects": reply(checkout, 201),
    });
    const { router } = await renderRoute("/?all=true", member(true));
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "New project" }));
    const dialog = screen.getByRole("dialog", { name: "New project" });
    await user.type(within(dialog).getByLabelText("Name"), "Checkout");
    await user.type(within(dialog).getByLabelText("Key"), "checkout");
    await user.click(within(dialog).getByRole("button", { name: "Create project" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/checkout"));
    const post = server.requests.find((request) => request.method === "POST")!;
    expect(await post.json()).toEqual({ key: "checkout", name: "Checkout", description: "" });
  });

  it("offers the first project's dialog from the empty state", async () => {
    fakeServer({ "GET /projects": reply({ items: [] }) });
    await renderRoute("/?all=true", member(true));
    const user = userEvent.setup();

    expect(await screen.findByText("No projects yet")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "New project" }));
    expect(screen.getByRole("dialog", { name: "New project" })).toBeVisible();
  });
});

describe("the instance's projects", () => {
  it("lists every project with its counts, and creates one in a dialog", async () => {
    fakeServer({
      "GET /projects": reply({ items: [checkout, storefront] }),
      "GET /webhooks": reply({ items: [] }),
    });
    await renderRoute("/admin/projects", member(true));
    const user = userEvent.setup();

    const table = await screen.findByRole("table", { name: "All projects" });
    await within(table).findByRole("link", { name: "Checkout" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((header) => header.textContent);
    expect(headers).toEqual(["Name", "Key", "Flags", "Environments", "Members"]);
    const row = within(table).getAllByRole("row")[1]!;
    expect(
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["CheckoutCart, payment and order confirmation", "checkout", "37", "2", "9"]);

    await user.click(screen.getByRole("button", { name: "New project" }));
    expect(screen.getByRole("dialog", { name: "New project" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Create from a document" }));
    expect(screen.getByRole("dialog", { name: "Create from a document" })).toBeVisible();
    expect(screen.getByLabelText("Project document")).toBeVisible();
  });
});
