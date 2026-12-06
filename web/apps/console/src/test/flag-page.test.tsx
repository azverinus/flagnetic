import type {
  AuditEntry,
  Environment,
  Flag,
  FlagConfiguration,
  FlagListItem,
  Project,
} from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import { fakeServer, problem, reply } from "@/test/fake-server";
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
  flag_count: 2,
  environment_count: 3,
  version: 1,
};

function environment(n: number, key: string, name: string, isProtected = false): Environment {
  return {
    id: `0192a000-0000-7000-8000-00000000060${n}`,
    key,
    name,
    protected: isProtected,
    sort_order: n,
    version: 1,
    created_at: "2026-10-01T10:00:00Z",
  } as Environment;
}

const development = environment(1, "development", "Development");
const staging = environment(2, "staging", "Staging");
const production = environment(3, "production", "Production", true);
const environments = [development, staging, production];

function configuration(key: string, over: Partial<FlagConfiguration> = {}): FlagConfiguration {
  return {
    environment: key,
    on: false,
    off_variation: "off",
    fallthrough: "off",
    prerequisites: [],
    overrides: [],
    rules: [],
    updated_at: "2026-10-25T10:00:00Z",
    updated_by: null,
    version: 3,
    ...over,
  };
}

const flag: Flag = {
  id: "0192a000-0000-7000-8000-000000000700",
  key: "checkout.new-flow",
  name: "New checkout",
  description: "The new checkout flow.",
  type: "boolean",
  owner: "ada",
  tags: ["payments"],
  lifetime: "temporary",
  expected_removal_at: "2027-01-15T00:00:00Z",
  automatic_exposure: false,
  variations: [
    { key: "on", value: true, name: "On", description: "" },
    { key: "off", value: false, name: "Off", description: "" },
  ],
  archived_at: null,
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-25T10:00:00Z",
  version: 4,
  last_evaluated: [{ environment: "production", last_evaluated_at: "2026-10-25T09:00:00Z" }],
  environments: [
    configuration("development", {
      on: true,
      rules: [
        {
          id: "r1",
          description: "Beta",
          conditions: [],
          serve: { kind: "rollout", variation: "on", unit_type: "user", percentage: 2500 },
        },
      ],
    }),
    configuration("staging"),
    configuration("production", { on: true }),
  ],
} as Flag;

const other = {
  key: "checkout.express-pay",
  name: "Express pay",
} as FlagListItem;

const ada = {
  member: "ada",
  display_name: "Ada Lovelace",
  email: "ada@example.com",
  status: "active",
  grants: [],
};

const permissions = [
  "flag.edit",
  "flag.archive",
  "flag_configuration.update",
  "flag_configuration.revert",
  "change_request.create",
];

const base = `GET /projects/checkout/flags/${flag.key}` as const;

/** What every tab of a flag reads, answered with the flag above. */
function shell(over: Record<string, unknown> = {}) {
  return {
    "GET /projects/checkout": reply(project),
    "GET /projects/checkout/me": reply({ grants: [], permissions }),
    "GET /roles": reply({ items: [] }),
    "GET /projects/checkout/environments": reply({ items: environments }),
    "GET /projects/checkout/members": reply({ items: [ada] }),
    "GET /projects/checkout/change-requests": problem(404, "not_found"),
    "GET /projects/checkout/attributes": reply({ items: [] }),
    "GET /projects/checkout/unit-types": reply({ items: [] }),
    "GET /projects/checkout/segments": reply({ items: [] }),
    "GET /projects/checkout/flags": reply({ items: [flag, other], next_cursor: null }),
    "GET /projects/checkout/experiments": reply({ items: [], next_cursor: null }),
    "GET /projects/checkout/audit": reply({ items: [], next_cursor: null }),
    [base]: reply(flag),
    ...over,
  } as Parameters<typeof fakeServer>[0];
}

function entry(over: Partial<AuditEntry>): AuditEntry {
  return {
    id: "0192a000-0000-7000-8000-000000000900",
    occurred_at: "2026-10-25T10:00:00Z",
    project_id: project.id,
    environment_id: development.id,
    actor: { kind: "member", id: "m1", name: "Ada Lovelace", member_id: "ada" },
    action: "flag.configuration_updated",
    entity: { kind: "flag", id: flag.id, key: flag.key },
    before: null,
    after: null,
    kill_switch: false,
    request_id: null,
    change_request_id: null,
    ...over,
  } as AuditEntry;
}

const path = (rest = "") => `/projects/checkout/flags/${flag.key}${rest}`;

describe("the flag's address", () => {
  it("opens the bare address on Targeting, keeping the environment", async () => {
    fakeServer(shell());
    const { router } = await renderRoute(path("?environment=staging"));

    await waitFor(() => expect(router.state.location.pathname).toBe(path("/targeting")));
    expect(router.state.location.search).toMatchObject({ environment: "staging" });
    expect(await screen.findByRole("link", { name: "Targeting" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("opens the History tab from an address written before the tabs", async () => {
    fakeServer(shell());
    const { router } = await renderRoute(path("?tab=history"));

    await waitFor(() => expect(router.state.location.pathname).toBe(path("/history")));
  });

  it("keeps an old History address's environment as the History tab's environment filter", async () => {
    fakeServer(shell());
    const { router } = await renderRoute(path("?tab=history&environment=staging"));

    await waitFor(() => expect(router.state.location.pathname).toBe(path("/history")));
    // One value of a repeatable parameter reads back as a string.
    expect([router.state.location.search.environment].flat()).toEqual([staging.id]);
  });

  it("drops an old History address's environment the project no longer has", async () => {
    fakeServer(shell());
    const { router } = await renderRoute(path("?tab=history&environment=gone"));

    await waitFor(() => expect(router.state.location.pathname).toBe(path("/history")));
    expect(router.state.location.search).not.toHaveProperty("environment");
  });

  it("opens the audit entry an old address had open in the history's drawer", async () => {
    fakeServer(shell({ "GET /projects/checkout/audit/e-1": problem(404, "not_found") }));
    const { router } = await renderRoute(path("?tab=history&entry=e-1"));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/checkout/audit/e-1"),
    );
  });
});

describe("the flag's header", () => {
  it("names the flag with its key, type, owner, lifetime and tags", async () => {
    fakeServer(shell());
    await renderRoute(path("/environments"));

    expect(await screen.findByRole("heading", { level: 1, name: "New checkout" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Copy key" })).toBeVisible();
    expect(screen.getByText("Boolean")).toBeVisible();
    expect(await screen.findByText("Ada Lovelace")).toBeVisible();
    expect(screen.getByText(/^Temporary until/)).toHaveTextContent("2027");
    expect(screen.getByText("payments")).toBeVisible();
    expect(screen.getByRole("link", { name: "Edit" })).toHaveAttribute("href", path("/settings"));
    const tabs = screen.getByRole("navigation", { name: "Flag" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((tab) => tab.textContent),
    ).toEqual(["Targeting", "Environments", "Evaluations", "History", "Settings"]);
  });

  it("shows the first five of many tags and counts the rest", async () => {
    const tags = Array.from({ length: 30 }, (_, n) => `tag-${n}`);
    fakeServer(shell({ [base]: reply({ ...flag, tags }) }));
    await renderRoute(path("/environments"));

    const list = await screen.findByRole("list", { name: "Tags" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(6);
    expect(within(list).getByText("tag-4")).toBeVisible();
    expect(within(list).queryByText("tag-5")).toBeNull();
    expect(within(list).getByText("+25")).toBeVisible();
  });

  it("opens the tester on Targeting from another tab", async () => {
    fakeServer(shell());
    const { router } = await renderRoute(path("/environments"));
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Tester" }));

    await waitFor(() => expect(router.state.location.pathname).toBe(path("/targeting")));
    expect(router.state.location.search).toMatchObject({ tester: true });
  });

  it("leaves `t` to an open menu, which jumps to its items with letters", async () => {
    fakeServer(shell());
    const { router } = await renderRoute(path("/environments"));
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "More actions" }));
    await screen.findByRole("menu");
    await user.keyboard("t");

    expect(router.state.location.pathname).toBe(path("/environments"));
    expect(router.state.location.search).not.toMatchObject({ tester: true });
  });

  it("offers Revert… as the history narrowed to the configuration's changes", async () => {
    fakeServer(shell());
    const { router } = await renderRoute(path("/environments"));
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Revert…" }));

    await waitFor(() => expect(router.state.location.pathname).toBe(path("/history")));
    expect(router.state.location.search.action).toContain("flag.configuration_updated");
    expect(router.state.location.search.action).not.toContain("flag.updated");
  });

  it("copies a configuration into the environment in the address, chosen in a dialog", async () => {
    let sent: { path: string; body: unknown } | undefined;
    fakeServer(
      shell({
        "POST /projects/checkout/flags/checkout.new-flow/environments/staging/copy": async (
          request: Request,
        ) => {
          sent = { path: new URL(request.url).pathname, body: await request.json() };
          return reply(configuration("staging", { version: 4 }));
        },
        [`${base}/environments/staging/evaluations`]: reply({ items: [] }),
      }),
    );
    await renderRoute(path("/evaluations?environment=staging"));
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy configuration from…" }));
    const dialog = await screen.findByRole("dialog", { name: "Copy configuration" });
    expect(within(dialog).getByRole("combobox", { name: "Into" })).toHaveTextContent("Staging");
    expect(within(dialog).getByRole("combobox", { name: "From" })).toHaveTextContent("Development");
    await user.click(within(dialog).getByRole("button", { name: "Copy configuration" }));

    await waitFor(() =>
      expect(sent?.body).toEqual({ from: "development", include_overrides: false }),
    );
  });

  it("moves to another flag's same tab from the breadcrumb", async () => {
    fakeServer(shell());
    await renderRoute(path("/environments"));
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: `Flag ${flag.key}: switch flag` }));
    await user.type(screen.getByRole("searchbox", { name: "Find flag" }), "express");

    const flags = screen.getByRole("navigation", { name: "Flags" });
    expect(
      within(flags)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["checkout.express-pay"]);
    expect(within(flags).getByRole("link")).toHaveAttribute(
      "href",
      "/projects/checkout/flags/checkout.express-pay/environments",
    );
  });
});

describe("the Environments tab", () => {
  it("shows the flag in every environment, opening each on Targeting", async () => {
    fakeServer(shell());
    await renderRoute(path("/environments"));

    await screen.findByRole("link", { name: "Open Staging" });
    const table = screen.getByRole("table", { name: "The flag in every environment" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("Development");
    expect(rows[0]).toHaveTextContent("On");
    expect(rows[0]).toHaveTextContent("on to 25% of user units");
    expect(rows[1]).toHaveTextContent("Off");
    expect(rows[2]).toHaveTextContent("Production");
    expect(within(rows[1]!).getByRole("link", { name: "Open Staging" })).toHaveAttribute(
      "href",
      `${path("/targeting")}?environment=staging`,
    );
  });

  it("refuses a copy into a protected environment, saying why", async () => {
    fakeServer(shell());
    await renderRoute(path("/environments"));

    await screen.findByRole("link", { name: "Open Staging" });
    const table = screen.getByRole("table", { name: "The flag in every environment" });
    const rows = within(table).getAllByRole("row").slice(1);
    const copy = within(rows[2]!).getByRole("button", { name: /Copy from/ });
    expect(copy).toHaveAttribute("aria-disabled", "true");
    expect(within(rows[1]!).getByRole("button", { name: /Copy from/ })).not.toHaveAttribute(
      "aria-disabled",
    );
  });
});

describe("the Evaluations tab", () => {
  it("counts in the environment of the bar, as charts or as a table", async () => {
    const { requests } = fakeServer(
      shell({
        [`${base}/environments/staging/evaluations`]: reply({ items: [] }),
      }),
    );
    const { router } = await renderRoute(path("/evaluations?environment=staging"));
    const user = userEvent.setup();

    expect(await screen.findByRole("region", { name: "Reported by SDKs · Staging" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Staging/, pressed: true })).toBeVisible();
    expect(requests.some((request) => request.url.includes("/staging/evaluations"))).toBe(true);

    await user.click(screen.getByRole("button", { name: "Table" }));

    await waitFor(() => expect(router.state.location.search).toMatchObject({ view: "table" }));
    expect(await screen.findByRole("region", { name: "Evaluations · Staging" })).toBeVisible();
  });
  it("says the environments could not be read, rather than show an empty bar", async () => {
    fakeServer(shell({ "GET /projects/checkout/environments": problem(500, "internal") }));
    await renderRoute(path("/evaluations"));

    expect(await screen.findByRole("button", { name: "Try again" })).toBeVisible();
  });
});

describe("the History tab", () => {
  it("asks for the facets in the address and reverts a configuration from its row", async () => {
    const { requests } = fakeServer(
      shell({
        "GET /projects/checkout/audit": reply({
          items: [
            entry({
              before: { ...configuration("development", { version: 2 }) },
              after: { ...configuration("development", { version: 3, on: true }) },
            }),
          ],
          next_cursor: null,
        }),
      }),
    );
    await renderRoute(
      path(`/history?environment=${development.id}&action=flag.configuration_updated`),
    );
    const user = userEvent.setup();

    const toggle = await screen.findByRole("button", { name: "Changes of Configuration updated" });
    const asked = requests
      .map((request) => new URL(request.url))
      .find((url) => url.pathname.endsWith("/audit") && url.searchParams.has("entity_id"));
    expect(asked?.searchParams.getAll("environment")).toEqual([development.id]);
    expect(asked?.searchParams.getAll("action")).toEqual(["flag.configuration_updated"]);
    expect(screen.getByRole("button", { name: /Environment/ })).toHaveTextContent("Development");
    expect(screen.getByRole("link", { name: "Open the audit entry" })).toHaveAttribute(
      "href",
      "/projects/checkout/audit/0192a000-0000-7000-8000-000000000900",
    );

    await user.click(toggle);

    expect(screen.getByRole("button", { name: "Revert to the version before" })).toBeVisible();
  });

  it("says a change to the definition happened in every environment", async () => {
    fakeServer(
      shell({
        "GET /projects/checkout/audit": reply({
          items: [entry({ action: "flag.updated", environment_id: null })],
          next_cursor: null,
        }),
      }),
    );
    await renderRoute(path("/history"));

    const row = (
      await screen.findByRole("button", { name: "Changes of Flag definition updated" })
    ).closest("tr")!;
    expect(row).toHaveTextContent("Every environment");
  });
});

describe("the Settings tab", () => {
  it("saves what was changed in the definition and stays on the page", async () => {
    let sent: unknown;
    fakeServer(
      shell({
        [`PATCH /projects/checkout/flags/${flag.key}`]: async (request: Request) => {
          sent = await request.json();
          return reply({ ...flag, name: "Newer checkout", version: 5 });
        },
      }),
    );
    await renderRoute(path("/settings"));
    const user = userEvent.setup();

    const card = await screen.findByRole("region", { name: "Definition" });
    const name = within(card).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Newer checkout");
    await user.click(within(card).getByRole("button", { name: "Save definition" }));

    await waitFor(() => expect(sent).toEqual({ name: "Newer checkout" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Newer checkout"),
    );
    expect(within(card).getByLabelText("Name")).toHaveValue("Newer checkout");
  });

  it("archives from the danger zone, deleting only once archived", async () => {
    // Archiving a flag that is on in a protected environment is refused,
    // so this one is off there.
    const offInProduction = {
      ...flag,
      environments: flag.environments.map((each) =>
        each.environment === "production" ? { ...each, on: false } : each,
      ),
    };
    fakeServer(shell({ [base]: reply(offInProduction) }));
    await renderRoute(path("/settings"));
    const user = userEvent.setup();

    const zone = await screen.findByRole("region", { name: "Danger zone" });
    expect(within(zone).getByRole("button", { name: "Delete flag" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(within(zone).getByRole("button", { name: "Archive flag" }));

    expect(await screen.findByRole("dialog", { name: `Archive ${flag.key}` })).toBeVisible();
  });
});

describe("the Settings tab of a flag on in a protected environment", () => {
  it("says why it cannot be archived", async () => {
    fakeServer(shell());
    await renderRoute(path("/settings"));

    const zone = await screen.findByRole("region", { name: "Danger zone" });
    await waitFor(() =>
      expect(within(zone).getByRole("button", { name: "Archive flag" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
  });
});

describe("the Targeting tab", () => {
  const configurationPath = (key: string) =>
    `/projects/checkout/flags/${flag.key}/environments/${key}` as const;
  const user = { key: "user", name: "User", description: "", version: 1 };
  /** The shell with unit types, recording every configuration the tab writes. */
  function targeting(over: Record<string, unknown> = {}) {
    const writes: Array<{ environment: string; body: Record<string, unknown> }> = [];
    const routes = shell({
      "GET /projects/checkout/me": reply({
        grants: [],
        permissions: [...permissions, "change_request.propose", "flag_configuration.kill"],
      }),
      "GET /projects/checkout/unit-types": reply({ items: [user] }),
      [`PUT ${configurationPath("development")}`]: async (request: Request) => {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push({ environment: "development", body });
        return reply(configuration("development", { ...body, version: 4 } as never));
      },
      ...over,
    });
    fakeServer(routes);
    return writes;
  }

  it("names the environment it edits in the pinned bar, the cards' titles and a scope line", async () => {
    targeting();
    await renderRoute(path("/targeting?environment=development"));

    const bar = await screen.findByRole("region", { name: "Editing Development" });
    expect(within(bar).getByRole("button", { name: "Save changes" })).toBeDisabled();
    const titles = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(titles).toEqual(
      expect.arrayContaining([
        "Serving · Development",
        "Prerequisites · Development",
        "Overrides · Development",
        "Rules · Development",
      ]),
    );
    expect(screen.getByText(/Targeting below applies to/)).toHaveTextContent(
      "Targeting below applies to Development only.",
    );
  });

  it("takes the switch and an added override into the draft, saving both in one write", async () => {
    const writes = targeting();
    await renderRoute(path("/targeting?environment=development"));
    const actor = userEvent.setup();

    await actor.click(
      await screen.findByRole("switch", { name: "checkout.new-flow on in Development" }),
    );
    const bar = screen.getByRole("region", { name: "Editing Development" });
    expect(bar).toHaveTextContent("1 unsaved change");

    await actor.click(screen.getByRole("button", { name: "Add override" }));
    const dialog = await screen.findByRole("dialog", { name: "Add override" });
    await actor.type(within(dialog).getByLabelText("Unit ID"), "qa-7");
    await actor.click(within(dialog).getByRole("button", { name: "Add override" }));
    const row = screen
      .getByRole("table", { name: "Overrides in this environment" })
      .querySelector("tbody tr");
    expect(row).toHaveTextContent("qa-7");
    expect(row).toHaveTextContent("Not saved yet");
    expect(bar).toHaveTextContent("2 unsaved changes");
    expect(writes).toEqual([]);

    await actor.click(within(bar).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toMatchObject({
      on: false,
      overrides: [{ unit_type: "user", unit_id: "qa-7", variation: "on", note: null }],
    });
  });

  it("strikes a removed rule through, with Undo, until the draft is saved", async () => {
    targeting();
    await renderRoute(path("/targeting?environment=development"));
    const actor = userEvent.setup();

    await actor.click(await screen.findByRole("button", { name: "Remove rule 1" }));
    expect(screen.getByText("Rule 1, Beta, removed")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Rule 1" })).toBeNull();

    await actor.click(screen.getByRole("button", { name: "Undo removing rule 1" }));
    expect(screen.getByRole("region", { name: "Rule 1" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Editing Development" })).not.toHaveTextContent(
      "unsaved",
    );
  });

  it("copies another environment's targeting into the draft and saves nothing", async () => {
    const writes = targeting();
    await renderRoute(path("/targeting?environment=staging"));
    const actor = userEvent.setup();

    await actor.click(await screen.findByRole("button", { name: "More actions for Staging" }));
    await actor.click(await screen.findByRole("menuitem", { name: "Copy targeting from…" }));
    const dialog = await screen.findByRole("dialog", { name: "Copy targeting into Staging" });
    await actor.click(within(dialog).getByRole("radio", { name: /Development/ }));
    await actor.click(within(dialog).getByRole("button", { name: "Copy into the draft" }));

    expect(await screen.findByRole("region", { name: "Rule 1" })).toBeVisible();
    expect(screen.getByText(/Targeting copied from/)).toHaveTextContent(
      "Targeting copied from Development, not saved yet; its rollouts get new salts when saved. To keep their salts, use Copy configuration from… in the flag's menu.",
    );
    expect(writes).toEqual([]);
  });

  it("asks before leaving a dirty draft, and saves it and goes on when asked to", async () => {
    const writes = targeting();
    const { router } = await renderRoute(path("/targeting?environment=development"));
    const actor = userEvent.setup();

    await actor.click(
      await screen.findByRole("switch", { name: "checkout.new-flow on in Development" }),
    );
    await actor.click(screen.getByRole("link", { name: "History" }));
    const asked = await screen.findByRole("dialog", { name: "Unsaved changes in Development" });
    expect(asked).toHaveTextContent(
      "Not saved yet: 1 change to the targeting of checkout.new-flow in Development.",
    );
    await actor.click(within(asked).getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(router.state.location.pathname).toBe(path("/history")));
    expect(writes).toHaveLength(1);
  });

  it("shows the other environment's targeting after switching from a clean draft", async () => {
    // Every configuration here is at version 3: what the page shows after
    // the switch has to follow the environment, not the version.
    targeting();
    const { router } = await renderRoute(path("/targeting?environment=development"));
    const actor = userEvent.setup();

    expect(await screen.findByRole("region", { name: "Rule 1" })).toBeVisible();
    await actor.click(screen.getByRole("button", { name: /Staging/ }));

    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ environment: "staging" }),
    );
    expect(
      await screen.findByRole("switch", { name: "checkout.new-flow on in Staging" }),
    ).not.toBeChecked();
    expect(screen.queryByRole("region", { name: "Rule 1" })).toBeNull();
  });

  it("asks before switching environment, and stays on Keep editing", async () => {
    targeting();
    const { router } = await renderRoute(path("/targeting?environment=development"));
    const actor = userEvent.setup();

    await actor.click(
      await screen.findByRole("switch", { name: "checkout.new-flow on in Development" }),
    );
    await actor.click(screen.getByRole("button", { name: /Staging/ }));
    const asked = await screen.findByRole("dialog", { name: "Unsaved changes in Development" });
    await actor.click(within(asked).getByRole("button", { name: "Keep editing" }));

    expect(router.state.location.search).toMatchObject({ environment: "development" });
    expect(
      screen.getByRole("switch", { name: "checkout.new-flow on in Development" }),
    ).not.toBeChecked();
  });

  it("proposes in a protected environment, saying what the change request carries", async () => {
    targeting({ [`GET ${configurationPath("production")}`]: reply(flag.environments[2]) });
    await renderRoute(path("/targeting?environment=production"));
    const actor = userEvent.setup();

    await actor.click(
      await screen.findByRole("switch", { name: "checkout.new-flow on in Production" }),
    );
    const bar = screen.getByRole("region", { name: "Editing Production" });
    await actor.click(within(bar).getByRole("button", { name: "Propose changes" }));

    const dialog = await screen.findByRole("dialog", { name: "Propose the change" });
    expect(dialog).toHaveTextContent(
      "1 change to the targeting of checkout.new-flow in Production. You cannot approve your own change request.",
    );
  });

  it("evaluates in every environment, once each, with the draft only where it is edited", async () => {
    const asked: Array<{ environment: string; draft: boolean }> = [];
    const answer = (environment: string) => async (request: Request) => {
      const body = (await request.json()) as { draft?: unknown };
      asked.push({ environment, draft: body.draft !== undefined });
      const on = environment === "development";
      return reply({
        flags: {
          [flag.key]: {
            value: on,
            variation: on ? "on" : "off",
            reason: on ? "fallthrough" : "off",
          },
        },
      });
    };
    targeting(
      Object.fromEntries(
        ["development", "staging", "production"].map((key) => [
          `POST /projects/checkout/environments/${key}/evaluate`,
          answer(key),
        ]),
      ),
    );
    await renderRoute(path("/targeting?environment=development&tester=true"));
    const actor = userEvent.setup();

    const sheet = await screen.findByRole("dialog", { name: "Evaluate for context" });
    await actor.type(within(sheet).getByLabelText("Unit ID (unit 1)"), "someone");
    await actor.click(within(sheet).getByRole("button", { name: "Evaluate in all environments" }));

    const table = await within(sheet).findByRole("table", { name: "Results in every environment" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/Development.*on.*Fallthrough$/),
      expect.stringMatching(/Staging.*off.*Off$/),
      expect.stringMatching(/Production.*off.*Off$/),
    ]);
    expect(asked.map((one) => one.environment).sort()).toEqual([
      "development",
      "production",
      "staging",
    ]);
    expect(asked.every((one) => !one.draft)).toBe(true);
    expect(within(sheet).getByRole("heading", { name: "In Development" })).toBeVisible();
  });
});
