import type { AuditEntry, Environment, Experiment, Flag, Project } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { activateForTests, renderRoute } from "@/test/render";

// The first render of a route loads the whole route tree, which on a loaded
// runner takes longer than a test is allowed; loading it here keeps that cost
// out of whichever test happens to run first.
beforeAll(async () => {
  activateForTests("en");
  await import("@/routeTree.gen");
}, 60_000);

const project: Project = {
  id: "0192a000-0000-7000-8000-000000000100",
  key: "checkout",
  name: "Checkout",
  description: "",
  member_count: 1,
  flag_count: 1,
  environment_count: 2,
  version: 1,
};

function environment(key: string, name: string, isProtected = false): Environment {
  return {
    id: `0192a000-0000-7000-8000-${key.length.toString().padStart(12, "0")}`,
    key,
    name,
    protected: isProtected,
  } as Environment;
}

const development = environment("development", "Development");
const production = environment("production", "Production", true);

const draft: Experiment = {
  id: "0192a000-0000-7000-8000-000000000300",
  key: "new-checkout",
  name: "New checkout",
  hypothesis: "Fewer steps convert better",
  owner: "ada",
  tags: ["growth"],
  flag: "checkout-flow",
  unit_type: "user",
  variations: [
    { variation: "control", weight: 5000 },
    { variation: "treatment", weight: 5000 },
  ],
  traffic_allocation: 10000,
  inclusion_salt: "inclusion-salt",
  variation_salt: "variation-salt",
  status: "draft",
  expected_end_at: null,
  started_at: null,
  stopped_at: null,
  archived_at: null,
  decision: null,
  created_by: "ada",
  created_at: "2026-10-25T10:00:00Z",
  updated_at: "2026-10-25T10:00:00Z",
  version: 1,
  environments: [],
  active_alerts: 0,
};

const running: Experiment = {
  ...draft,
  status: "running",
  started_at: "2026-10-26T10:00:00Z",
  expected_end_at: "2026-11-01",
  environments: ["production"],
  active_alerts: 2,
  version: 2,
};

const flag = {
  id: "0192a000-0000-7000-8000-000000000400",
  key: "checkout-flow",
  name: "Checkout flow",
  archived_at: null,
  variations: [
    { key: "control", value: "a", name: "Control", description: "" },
    { key: "treatment", value: "b", name: "Treatment", description: "" },
  ],
  environments: [
    { environment: "development", on: false, rules: [] },
    {
      environment: "production",
      on: true,
      rules: [
        {
          id: "r1",
          description: "",
          serve: { kind: "variation", variation: "control" },
        },
        {
          id: "r2",
          description: "",
          serve: { kind: "experiment", experiment: "new-checkout" },
        },
      ],
    },
  ],
} as unknown as Flag;

function entry(over: Partial<AuditEntry>): AuditEntry {
  return {
    id: "0192a000-0000-7000-8000-000000000900",
    occurred_at: "2026-10-25T10:00:00Z",
    project_id: project.id,
    environment_id: null,
    actor: { kind: "member", id: "m1", name: "Mira Kovač", member_id: null },
    action: "experiment.updated",
    entity: { kind: "experiment", id: draft.id, key: "new-checkout" },
    before: null,
    after: null,
    kill_switch: false,
    request_id: null,
    change_request_id: null,
    ...over,
  } as AuditEntry;
}

const empty = { status: 200, body: { items: [], next_cursor: null } } as const;

/** What every page under the project reads, answered with nothing in particular. */
function shell(experiment: Experiment = draft) {
  return {
    "GET /projects/checkout": { status: 200, body: project },
    "GET /projects/checkout/me": {
      status: 200,
      body: {
        grants: [],
        permissions: ["experiment.create", "experiment.edit", "experiment.delete"],
      },
    },
    "GET /roles": { status: 200, body: { items: [] } },
    "GET /projects/checkout/unit-types": {
      status: 200,
      body: { items: [{ key: "user", name: "User" }] },
    },
    "GET /projects/checkout/environments": {
      status: 200,
      body: { items: [development, production] },
    },
    "GET /projects/checkout/members": { status: 200, body: { items: [] } },
    "GET /projects/checkout/flags": { status: 200, body: { items: [flag], next_cursor: null } },
    "GET /projects/checkout/flags/checkout-flow": { status: 200, body: flag },
    "GET /projects/checkout/experiments": {
      status: 200,
      body: { items: [experiment], next_cursor: null, total: 1 },
    },
    "GET /projects/checkout/experiment-tags": {
      status: 200,
      body: { items: ["growth", "search"] },
    },
    "GET /projects/checkout/experiments/new-checkout": { status: 200, body: experiment },
    "GET /projects/checkout/experiments/new-checkout/alerts": empty,
    // The summary of an environment's exposures: units first exposed in production only.
    "GET /projects/checkout/experiments/new-checkout/exposures": (request: Request) => ({
      status: 200,
      body: {
        variations:
          new URL(request.url).searchParams.get("environment") === "production"
            ? [
                {
                  variation: "control",
                  first_exposures: 7,
                  exposures: 9,
                  overridden: 0,
                  observed_share: 1,
                  expected_share: 0.5,
                },
              ]
            : [],
        conflicts: { total: 0, units: 0 },
        rejections: [],
        as_of: "2026-10-27T09:30:00Z",
        sample_ratio: null,
      },
    }),
    "GET /projects/checkout/experiments/new-checkout/exposures/timeline": empty,
    "GET /projects/checkout/experiments/new-checkout/conflicts": empty,
    "GET /projects/checkout/audit": empty,
    "GET /projects/checkout/change-requests": problem(404, "not_found"),
  } as const;
}

/** The query of the newest request to the experiments list, as the server read it. */
function listQuery(requests: readonly Request[]): URLSearchParams {
  const listed = requests.filter(
    (request) => new URL(request.url).pathname === "/api/v1/projects/checkout/experiments",
  );
  return new URL(listed.at(-1)!.url).searchParams;
}

describe("the experiments list", () => {
  it("lists each experiment with its alerts, holding environments and overdue end", async () => {
    fakeServer(shell(running));
    await renderRoute("/projects/checkout/experiments");

    const row = (await screen.findByRole("link", { name: "New checkout" })).closest("tr")!;
    expect(within(row).getByText("2 alerts")).toBeVisible();
    expect(within(row).getByText("Production")).toBeVisible();
    expect(within(row).getByText("Overdue")).toBeVisible();
    expect(within(row).getByRole("link", { name: "New checkout" })).toHaveAttribute(
      "href",
      "/projects/checkout/experiments/new-checkout/overview",
    );
    expect(screen.getByText("1–1 of 1 experiment")).toBeVisible();
  });

  it("asks the server for the view, the search and the facets the address names", async () => {
    const { requests } = fakeServer(shell());
    await renderRoute("/projects/checkout/experiments?view=attention&q=check&tag=growth");

    await screen.findByRole("link", { name: "New checkout" });
    const query = listQuery(requests);
    expect(query.get("needs_attention")).toBe("true");
    expect(query.get("q")).toBe("check");
    expect(query.getAll("tag")).toEqual(["growth"]);
    expect(screen.getByRole("button", { name: "Needs attention" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("rewrites an address written before the views to the view it listed", async () => {
    const { requests } = fakeServer(shell());
    const { router } = await renderRoute("/projects/checkout/experiments?archived=true");

    await waitFor(() => expect(router.state.location.search).toEqual({ view: "archived" }));
    await screen.findByRole("link", { name: "New checkout" });
    expect(listQuery(requests).getAll("status")).toEqual(["archived"]);
    // The archived view lists only archived experiments, so the status facet has nothing to narrow.
    expect(screen.queryByRole("button", { name: /^Status/ })).toBeNull();
  });

  it("offers every tag the project's experiments carry, and one the address names", async () => {
    fakeServer(shell());
    await renderRoute("/projects/checkout/experiments?tag=retired");
    const user = userEvent.setup();

    await screen.findByRole("link", { name: "New checkout" });
    await user.click(screen.getByRole("button", { name: /^Tag/ }));
    const options = await screen.findByRole("group", { name: "Tag" });
    for (const tag of ["retired", "growth", "search"]) {
      expect(within(options).getByRole("checkbox", { name: tag })).toBeVisible();
    }
  });

  it("opens the create dialog over the list without reading the list again", async () => {
    const { requests } = fakeServer(shell());
    await renderRoute("/projects/checkout/experiments");
    const user = userEvent.setup();
    const listed = () =>
      requests.filter(
        (request) => new URL(request.url).pathname === "/api/v1/projects/checkout/experiments",
      ).length;

    await screen.findByRole("link", { name: "New checkout" });
    const before = listed();
    await user.click(screen.getByRole("button", { name: "New experiment" }));
    expect(await screen.findByRole("dialog", { name: "New experiment" })).toBeVisible();
    expect(listed()).toBe(before);
  });

  it("asks before discarding what the create dialog holds", async () => {
    fakeServer(shell());
    await renderRoute("/projects/checkout/experiments?create=true");
    const user = userEvent.setup();

    const dialog = await screen.findByRole("dialog", { name: "New experiment" });
    await user.type(await within(dialog).findByRole("textbox", { name: "Key" }), "faster-checkout");
    await user.keyboard("{Escape}");
    expect(await screen.findByRole("dialog", { name: "Discard changes?" })).toBeVisible();
  });

  it("opens the create dialog over the list from the old create address", async () => {
    fakeServer(shell());
    const { router } = await renderRoute("/projects/checkout/experiments/-/new");

    expect(await screen.findByRole("dialog", { name: "New experiment" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/projects/checkout/experiments");
  });
});

describe("an experiment's page", () => {
  it("opens on its overview, with the environments holding it", async () => {
    fakeServer(shell(running));
    const { router } = await renderRoute("/projects/checkout/experiments/new-checkout");

    expect(await screen.findByRole("heading", { level: 1, name: "New checkout" })).toBeVisible();
    expect(router.state.location.pathname).toBe(
      "/projects/checkout/experiments/new-checkout/overview",
    );
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
    // The allocation reads as the percentage it is.
    expect(screen.getByText(/up to the traffic allocation of 100\.00%/)).toBeVisible();
    const holding = await screen.findByRole("table", { name: "Holding environments" });
    const row = (await within(holding).findByRole("link", { name: /Production/ })).closest("tr")!;
    expect(within(row).getByText("Rule 2")).toBeVisible();
    expect(await within(row).findByText("7")).toBeVisible();
    expect(within(row).getByRole("link", { name: /Production/ })).toHaveAttribute(
      "href",
      "/projects/checkout/experiments/new-checkout/results?environment=production",
    );
  });

  it("opens the results of the environment an address written before the tabs names", async () => {
    fakeServer(shell(running));
    const { router } = await renderRoute(
      "/projects/checkout/experiments/new-checkout?environment=production",
    );

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/checkout/experiments/new-checkout/results",
      ),
    );
    expect(router.state.location.search).toEqual({ environment: "production" });
  });

  it("offers on its results only the environments holding it", async () => {
    fakeServer(shell(running));
    await renderRoute("/projects/checkout/experiments/new-checkout/results");

    const chips = await screen.findByRole("group", { name: "Environment" });
    expect(within(chips).getByRole("button", { name: /Production/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(chips).queryByRole("button", { name: /Development/ })).toBeNull();
  });

  it("offers on its results every environment while none holds it", async () => {
    fakeServer(shell(draft));
    await renderRoute("/projects/checkout/experiments/new-checkout/results");

    const chips = await screen.findByRole("group", { name: "Environment" });
    expect(within(chips).getByRole("button", { name: /Development/ })).toBeVisible();
    expect(within(chips).getByRole("button", { name: /Production/ })).toBeVisible();
  });

  it("sets only the Per day card's days by its range", async () => {
    const { requests } = fakeServer(shell(running));
    await renderRoute("/projects/checkout/experiments/new-checkout/results?days=7");

    await screen.findByRole("group", { name: "Environment" });
    const read = (path: string) =>
      waitFor(() => {
        const found = requests.find(
          (request) =>
            new URL(request.url).pathname ===
            `/api/v1/projects/checkout/experiments/new-checkout/${path}`,
        );
        expect(found).toBeDefined();
        return new URL(found!.url).searchParams;
      });
    const timeline = await read("exposures/timeline");
    const days =
      (Date.parse(timeline.get("to")!) - Date.parse(timeline.get("from")!)) / 86_400_000 + 1;
    expect(days).toBe(7);
    for (const path of ["exposures", "conflicts"]) {
      const query = await read(path);
      expect(query.get("from")).toBeNull();
      expect(query.get("to")).toBeNull();
    }
  });

  it("warns in the stop dialog that a protected environment holding it gets a change request", async () => {
    fakeServer(shell(running));
    await renderRoute("/projects/checkout/experiments/new-checkout/overview");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Stop" }));
    const dialog = await screen.findByRole("dialog", { name: /^Stop/ });
    expect(await within(dialog).findByText("Protected: Production")).toBeVisible();
  });

  it("shows its salts on its settings and asks before regenerating them", async () => {
    fakeServer(shell(draft));
    await renderRoute("/projects/checkout/experiments/new-checkout/settings");
    const user = userEvent.setup();

    expect(await screen.findByText("inclusion-salt")).toBeVisible();
    expect(screen.getByText("variation-salt")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Regenerate salts" }));
    expect(
      await screen.findByRole("dialog", { name: "Regenerate the salts of new-checkout?" }),
    ).toBeVisible();
  });

  it("keeps a running experiment's salts and keeps it from being deleted", async () => {
    fakeServer(shell(running));
    await renderRoute("/projects/checkout/experiments/new-checkout/settings");

    expect(await screen.findByRole("button", { name: "Regenerate salts" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete experiment" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Archive experiment" })).toBeDisabled();
  });

  it("opens a history entry in place to what it changed", async () => {
    const renamed = { ...draft, name: "Shorter checkout" };
    fakeServer({
      ...shell(draft),
      "GET /projects/checkout/audit": {
        status: 200,
        body: { items: [entry({ before: draft, after: renamed })], next_cursor: null },
      },
    });
    await renderRoute("/projects/checkout/experiments/new-checkout/history");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /^Changes of/ }));
    expect(screen.getByRole("list", { name: "Changes to the experiment" })).toHaveTextContent(
      "Shorter checkout",
    );
    expect(screen.getAllByText("Every environment")[0]).toBeVisible();
  });

  it("shows the fields before and after an entry that changed only the salts", async () => {
    const salted = { ...draft, inclusion_salt: "fresh-salt" };
    fakeServer({
      ...shell(draft),
      "GET /projects/checkout/audit": {
        status: 200,
        body: {
          items: [entry({ action: "experiment.salts_regenerated", before: draft, after: salted })],
          next_cursor: null,
        },
      },
    });
    await renderRoute("/projects/checkout/experiments/new-checkout/history");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /^Changes of/ }));
    expect(await screen.findByText(/fresh-salt/)).toBeVisible();
  });
});
