import type { Environment, FlagListItem, FlagState, Project } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { lastEnvironment, rememberLastEnvironment } from "@/lib/preferences";
import { fakeServer, problem, reply } from "@/test/fake-server";
import { activateForTests, renderRoute } from "@/test/render";

// The first render of a route loads the whole route tree, which on a loaded
// runner takes longer than a test is allowed; loading it here keeps that cost
// out of whichever test happens to run first.
beforeAll(async () => {
  activateForTests("en");
  await import("@/routeTree.gen");
}, 60_000);

beforeEach(() => localStorage.clear());

const project: Project = {
  id: "0192a000-0000-7000-8000-000000000100",
  key: "checkout",
  name: "Checkout",
  description: "",
  member_count: 1,
  flag_count: 2,
  environment_count: 3,
  version: 1,
};

function environment(key: string, name: string, isProtected = false): Environment {
  return { key, name, protected: isProtected } as Environment;
}

const environments = [
  environment("development", "Development"),
  environment("staging", "Staging"),
  environment("production", "Production", true),
];

function state(environment: string, over: Partial<FlagState> = {}): FlagState {
  return {
    environment,
    on: false,
    has_rules: false,
    has_rollout: false,
    has_experiment: false,
    last_evaluated_at: null,
    ...over,
  };
}

function flag(key: string, name: string, over: Partial<FlagListItem> = {}): FlagListItem {
  return {
    id: `0192a000-0000-7000-8000-${key.replace(/\W/g, "").padStart(12, "0").slice(-12)}`,
    key,
    name,
    type: "boolean",
    description: "",
    owner: "m1",
    tags: [],
    lifetime: "temporary",
    expected_removal_at: null,
    archived_at: null,
    created_at: "2026-10-25T10:00:00Z",
    updated_at: "2026-10-25T10:00:00Z",
    version: 1,
    variations: [],
    states: environments.map((env) => state(env.key)),
    stale_reasons: [],
    ...over,
  } as FlagListItem;
}

const banner = flag("banner", "Home banner", {
  tags: ["web", "home", "promo"],
  states: [
    state("development", { on: true }),
    state("staging", { on: true, has_rules: true, has_rollout: true }),
    state("production"),
  ],
});
const legacy = flag("legacy-cart", "Legacy cart", {
  type: "string",
  stale_reasons: ["lifetime_exceeded", "owner_inactive"],
});

/** What every page under the project reads, answered with nothing in particular. */
const shell = {
  "GET /projects/checkout": reply(project),
  "GET /projects/checkout/me": reply({ grants: [], permissions: ["flag.edit"] }),
  "GET /roles": reply({ items: [] }),
  "GET /projects/checkout/environments": reply({ items: environments }),
  "GET /projects/checkout/change-requests": problem(404, "not_found"),
  "GET /projects/checkout/members": reply({
    items: [
      { member: "m1", display_name: "Mira Kovač", email: "mira@example.com", status: "active" },
    ],
  }),
} as const;

/** The flags route answering every list with `items`, its requests kept to read their filters. */
function listing(items: FlagListItem[], total = items.length) {
  const asked: URLSearchParams[] = [];
  return {
    asked,
    route: {
      "GET /projects/checkout/flags": (request: Request) => {
        asked.push(new URL(request.url).searchParams);
        return reply({ items, next_cursor: null, total });
      },
    },
  };
}

describe("the flags list", () => {
  it("shows one environment's state in full and every environment's in a strip", async () => {
    const list = listing([banner, legacy]);
    fakeServer({ ...shell, ...list.route });
    await renderRoute("/projects/checkout/flags?environment=staging");

    await screen.findByRole("link", { name: "Home banner" });
    const table = screen.getByRole("table", { name: "Flags" });
    expect(within(table).getByRole("columnheader", { name: "State in Staging" })).toBeVisible();
    const row = within(table).getByRole("link", { name: "Home banner" }).closest("tr")!;
    expect(within(row).getByText("Rules · Rollout")).toBeVisible();
    const strip = within(row).getByRole("list", { name: "All environments" });
    expect(
      within(strip)
        .getAllByRole("img")
        .map((dot) => dot.getAttribute("aria-label")),
    ).toEqual([
      "Development · On",
      "Staging · On · Rules, Rollout",
      "Production (protected) · Off",
    ]);
    expect(within(row).getByText("+1")).toBeVisible();
    // A tag stays on one line, cut when long, so the column never narrows
    // to a tower of hyphenated pieces.
    expect(within(row).getByText("web")).toHaveClass("truncate", "max-w-40");
    expect(screen.getByRole("button", { name: /Environment: Staging/ })).toBeVisible();
    expect(screen.getByText("1–2 of 2 flags")).toBeVisible();
  });

  it("marks a stale flag, naming why", async () => {
    const list = listing([legacy]);
    fakeServer({ ...shell, ...list.route });
    await renderRoute("/projects/checkout/flags?environment=staging");

    const row = (await screen.findByRole("link", { name: "Legacy cart" })).closest("tr")!;
    const badge = within(row).getByText("Stale");
    expect(badge).toHaveAccessibleDescription("Stale for: Past expected removal, Owner inactive");
  });

  it("opens in the environment shown last in the project, and remembers another one chosen", async () => {
    rememberLastEnvironment("checkout", "production");
    const list = listing([banner]);
    fakeServer({ ...shell, ...list.route });
    const { router } = await renderRoute("/projects/checkout/flags");
    const user = userEvent.setup();

    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ environment: "production" }),
    );
    await user.click(await screen.findByRole("button", { name: /Environment: Production/ }));
    await user.click(await screen.findByRole("radio", { name: "Development" }));

    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ environment: "development" }),
    );
    expect(lastEnvironment("checkout")).toBe("development");
    await waitFor(() => expect(list.asked.at(-1)?.get("environment")).toBe("development"));
  });

  it("sends each facet's values as the list filter it is, and Reset clears them", async () => {
    const list = listing([banner]);
    fakeServer({ ...shell, ...list.route });
    const { router } = await renderRoute(
      "/projects/checkout/flags?environment=staging&state=on&state=rules&type=string&tag=web",
    );
    const user = userEvent.setup();

    await screen.findByRole("link", { name: "Home banner" });
    const sent = list.asked.at(-1)!;
    expect(sent.getAll("state")).toEqual(["on", "rules"]);
    expect(sent.getAll("type")).toEqual(["string"]);
    expect(sent.getAll("tag")).toEqual(["web"]);
    expect(screen.getByRole("button", { name: /^State\W+2 selected/ })).toBeVisible();

    await user.click(screen.getByRole("button", { name: /^Owner/ }));
    await user.click(await screen.findByRole("checkbox", { name: "Mira Kovač" }));
    await waitFor(() => expect(list.asked.at(-1)?.getAll("owner")).toEqual(["m1"]));

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ environment: "staging" }));
  });

  it("compares the configurations with another environment from the Differs from facet", async () => {
    const list = listing([banner]);
    fakeServer({ ...shell, ...list.route });
    const { router } = await renderRoute("/projects/checkout/flags?environment=staging");
    const user = userEvent.setup();

    await screen.findByRole("link", { name: "Home banner" });
    await user.click(screen.getByRole("button", { name: /^Differs from/ }));
    const options = await screen.findByRole("radiogroup", { name: "Differs from" });
    expect(within(options).queryByRole("radio", { name: "Staging" })).toBeNull();
    await user.click(within(options).getByRole("radio", { name: "Production (protected)" }));

    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        environment: "staging",
        differs_between: "staging,production",
      }),
    );
    await waitFor(() =>
      expect(list.asked.at(-1)?.get("differs_between")).toBe("staging,production"),
    );
  });

  it("drops a comparison whose environment the project no longer has", async () => {
    const list = listing([banner]);
    fakeServer({ ...shell, ...list.route });
    const { router } = await renderRoute("/projects/checkout/flags?differs_between=gone,staging");

    await screen.findByRole("link", { name: "Home banner" });
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ environment: "development" }),
    );
    expect(list.asked.at(-1)?.get("environment")).toBe("development");
    expect(list.asked.every((asked) => !asked.has("differs_between"))).toBe(true);
    expect(screen.getByRole("button", { name: /^Differs from$/ })).toBeVisible();
  });

  it("lists the stale flags in the Stale view, narrowed by the reasons asked for", async () => {
    const list = listing([legacy]);
    fakeServer({ ...shell, ...list.route });
    const { router } = await renderRoute("/projects/checkout/flags?environment=staging");
    const user = userEvent.setup();

    await screen.findByRole("link", { name: "Legacy cart" });
    expect(screen.queryByRole("button", { name: /^Stale for/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Stale" }));
    await waitFor(() => expect(list.asked.at(-1)?.get("stale")).toBe("true"));
    expect(screen.getByRole("button", { name: "Stale" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: /^Stale for/ }));
    await user.click(await screen.findByRole("checkbox", { name: "Owner inactive" }));
    await waitFor(() =>
      expect(list.asked.at(-1)?.getAll("stale_reason")).toEqual(["owner_inactive"]),
    );

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "All" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ environment: "staging" }));
  });

  it("opens the stale flags' old address as the Stale view, keeping its reasons", async () => {
    const list = listing([legacy]);
    fakeServer({ ...shell, ...list.route });
    const { router } = await renderRoute(
      "/projects/checkout/stale-flags?reason=owner_inactive&reason=not_evaluated",
    );

    await screen.findByRole("link", { name: "Legacy cart" });
    expect(router.state.location.pathname).toBe("/projects/checkout/flags");
    expect(router.state.location.search).toMatchObject({
      view: "stale",
      stale_reason: ["not_evaluated", "owner_inactive"],
    });
    expect(screen.getByRole("button", { name: /^Stale for\W+2 selected/ })).toBeVisible();
  });

  it("opens the archived view from an address written before the views", async () => {
    const list = listing([]);
    fakeServer({ ...shell, ...list.route });
    await renderRoute("/projects/checkout/flags?environment=staging&archived=true");

    expect(await screen.findByText("No flag is archived.")).toBeVisible();
    expect(list.asked.at(-1)?.get("archived")).toBe("true");
    expect(screen.getByRole("button", { name: "Archived" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("orders the flags from the column headers", async () => {
    const list = listing([banner, legacy]);
    fakeServer({ ...shell, ...list.route });
    const { router } = await renderRoute("/projects/checkout/flags?environment=staging");
    const user = userEvent.setup();

    await screen.findByRole("link", { name: "Home banner" });
    const flagHeader = screen.getByRole("columnheader", { name: /Flag/ });
    expect(flagHeader).toHaveAttribute("aria-sort", "ascending");
    await user.click(screen.getByRole("button", { name: "Updated" }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ sort: "updated" }));
    expect(screen.getByRole("columnheader", { name: /Updated/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );

    await user.click(screen.getByRole("button", { name: "Flag" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Name" }));
    await waitFor(() => expect(list.asked.at(-1)?.get("sort")).toBe("name"));
  });

  it("creates a flag in a dialog that an outside click leaves open, landing on the new flag", async () => {
    let sent: unknown;
    const list = listing([banner]);
    fakeServer({
      ...shell,
      ...list.route,
      "POST /projects/checkout/flags": async (request) => {
        sent = await request.json();
        return reply(flag("gift-card", "Gift card"), 201);
      },
      // The dialog lands on the new flag's page, which reads the flag and what
      // its targeting names; this test stops at the address, so the reads are
      // answered as briefly as they can be.
      "GET /projects/checkout/flags/gift-card": problem(404, "not_found"),
      "GET /projects/checkout/unit-types": problem(404, "not_found"),
      "GET /projects/checkout/attributes": problem(404, "not_found"),
      "GET /projects/checkout/segments": problem(404, "not_found"),
      "GET /projects/checkout/experiments": problem(404, "not_found"),
    });
    const { router } = await renderRoute("/projects/checkout/flags/-/new");
    // The page under a modal dialog takes no pointer events; the click
    // outside is what a stray one on the overlay sends.
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    const dialog = await screen.findByRole("dialog", { name: "New flag" });
    expect(router.state.location.pathname).toBe("/projects/checkout/flags");
    expect(router.state.location.search).toMatchObject({ create: true });
    await user.type(within(dialog).getByLabelText("Name"), "Gift card");
    await user.type(within(dialog).getByLabelText("Key"), "gift-card");
    await user.click(within(dialog).getByRole("button", { name: "String" }));
    // A click outside the dialog never closes it.
    await user.click(document.body);
    expect(screen.getByRole("dialog", { name: "New flag" })).toBeVisible();

    const values = within(dialog).getAllByLabelText(/Value/);
    await user.type(values[0]!, "a");
    await user.type(values[1]!, "b");
    await user.click(within(dialog).getByRole("button", { name: "Create flag" }));

    await waitFor(() =>
      expect(router.state.location.pathname).toMatch(/^\/projects\/checkout\/flags\/gift-card/),
    );
    expect(sent).toMatchObject({ key: "gift-card", name: "Gift card", type: "string" });
    expect(await screen.findByRole("heading", { level: 1, name: /not found/i })).toBeVisible();
  });

  it("leaves the create dialog closed for a member who may not create a flag", async () => {
    const list = listing([banner]);
    fakeServer({
      ...shell,
      ...list.route,
      "GET /projects/checkout/me": reply({ grants: [], permissions: [] }),
    });
    await renderRoute("/projects/checkout/flags/-/new");

    await screen.findByRole("link", { name: "Home banner" });
    expect(screen.getByRole("button", { name: "New flag" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.queryByRole("dialog", { name: "New flag" })).toBeNull();
  });

  it("asks before Escape discards a dirty create dialog", async () => {
    const list = listing([banner]);
    fakeServer({ ...shell, ...list.route });
    await renderRoute("/projects/checkout/flags?environment=staging&create=true");
    const user = userEvent.setup();

    const dialog = await screen.findByRole("dialog", { name: "New flag" });
    await user.type(within(dialog).getByLabelText("Name"), "Gift card");
    await user.keyboard("{Escape}");

    expect(await screen.findByRole("dialog", { name: "Discard changes?" })).toBeVisible();
  });
});
