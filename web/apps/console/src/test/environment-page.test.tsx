import type {
  Environment,
  Experiment,
  FlagConfiguration,
  FlagListItem,
  Project,
  ProjectSummary,
} from "@flagnetic/api";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { lastEnvironment } from "@/lib/preferences";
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
  environment_count: 2,
  version: 1,
};

function environment(n: number, key: string, name: string, isProtected = false): Environment {
  return {
    id: `0192a000-0000-7000-8000-00000000060${n}`,
    key,
    name,
    protected: isProtected,
    sort_order: n,
    version: 4,
    created_at: "2026-03-14T10:00:00Z",
  };
}

const staging = environment(1, "staging", "Staging");
const production = environment(2, "production", "Production", true);
const environments = [staging, production];

const summary: ProjectSummary = {
  flags: { total: 37, temporary: 20, stale: 3, archived: 2 },
  experiments: { draft: 1, running: 2, stopped: 0, archived: 0 },
  segments: 4,
  change_requests_awaiting_me: 0,
  sdks_seen_24h: { server: 3, client: 6 },
  environments: [
    {
      key: "staging",
      flags_on: 13,
      experiments_running: 1,
      sdks_seen_24h: { server: 3, client: 6 },
      sdk_keys: 2,
      ruleset_version: 1284,
      last_changed_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    },
    {
      key: "production",
      flags_on: 30,
      experiments_running: 2,
      sdks_seen_24h: { server: 0, client: 0 },
      sdk_keys: 5,
      ruleset_version: 7,
      last_changed_at: "2026-10-01T10:00:00Z",
    },
  ],
};

function listed(key: string, name: string, on: boolean): FlagListItem {
  return {
    id: `id-${key}`,
    key,
    name,
    description: "",
    type: "boolean",
    owner: "ada",
    tags: ["payments"],
    lifetime: "temporary",
    expected_removal_at: null,
    automatic_exposure: false,
    variations: [],
    archived_at: null,
    created_at: "2026-10-01T10:00:00Z",
    updated_at: "2026-10-25T10:00:00Z",
    version: 1,
    stale_reasons: [],
    states: environments.map((each) => ({
      environment: each.key,
      last_evaluated_at: null,
      on: each.key === "staging" ? on : false,
      has_rules: true,
      has_rollout: false,
      has_experiment: false,
    })),
  } as unknown as FlagListItem;
}

const newFlow = listed("checkout.new-flow", "New checkout", false);
const expressPay = listed("checkout.express-pay", "Express pay", true);

function configuration(over: Partial<FlagConfiguration> = {}): FlagConfiguration {
  return {
    environment: "staging",
    on: false,
    off_variation: "off",
    fallthrough: "on",
    prerequisites: [],
    overrides: [],
    rules: [],
    updated_at: "2026-10-25T10:00:00Z",
    updated_by: null,
    version: 9,
    ...over,
  };
}

const ada = {
  member: "ada",
  display_name: "Ada Lovelace",
  email: "ada@example.com",
  status: "active",
  grants: [],
};

const owner = [
  "project.read",
  "environment.manage",
  "environment.protect",
  "flag_configuration.update",
  "sdk_key.manage",
];

/** What every tab of an environment reads. */
function shell(over: Record<string, unknown> = {}, permissions = owner) {
  return {
    "GET /projects/checkout": reply(project),
    "GET /projects/checkout/me": reply({ grants: [], permissions }),
    "GET /roles": reply({ items: [] }),
    "GET /projects/checkout/summary": reply(summary),
    "GET /projects/checkout/environments": reply({ items: environments }),
    "GET /projects/checkout/environments/staging": reply(staging),
    "GET /projects/checkout/environments/production": reply(production),
    "GET /projects/checkout/members": reply({ items: [ada] }),
    "GET /projects/checkout/change-requests": reply({ items: [], next_cursor: null }),
    "GET /projects/checkout/flags": reply({
      items: [newFlow, expressPay],
      next_cursor: null,
      total: 2,
    }),
    "GET /projects/checkout/experiments": reply({ items: [], next_cursor: null, total: 0 }),
    "GET /projects/checkout/environments/staging/sdk-keys": reply({ items: [] }),
    "GET /projects/checkout/environments/staging/sdk-inventory": reply({ items: [] }),
    ...over,
  } as Parameters<typeof fakeServer>[0];
}

/** The tab's read of the flags, the one judged in an environment. */
const listRequest = (server: { requests: Request[] }) =>
  server.requests.find(
    (request) =>
      request.url.includes("/projects/checkout/flags?") && request.url.includes("environment="),
  );

const path = (environment: string, rest = "") =>
  `/projects/checkout/environments/${environment}${rest}`;

describe("the environment's address", () => {
  it("opens the bare address on the Flags tab and remembers the environment", async () => {
    fakeServer(shell());
    const { router } = await renderRoute(path("staging"));

    await waitFor(() => expect(router.state.location.pathname).toBe(path("staging", "/flags")));
    const tabs = await screen.findByRole("navigation", { name: "Environment" });
    expect(within(tabs).getByRole("link", { name: "Flags" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // The flags list and the flags open in it next.
    await waitFor(() => expect(lastEnvironment("checkout")).toBe("staging"));
  });

  it.each([
    ["sdks", "/sdks"],
    ["sdk-keys", "/sdk-keys"],
    ["anything", "/flags"],
  ])("opens the tab an address written before the tabs named (%s)", async (tab, rest) => {
    fakeServer(shell());
    const { router } = await renderRoute(path("staging", `?tab=${tab}`));

    await waitFor(() => expect(router.state.location.pathname).toBe(path("staging", rest)));
  });

  it("says the environment is not there when the project has no such key", async () => {
    fakeServer(shell({ "GET /projects/checkout/environments/gone": problem(404, "not_found") }));
    await renderRoute(path("gone", "/settings"));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Environment not found" }),
    ).toBeVisible();
  });
});

describe("the environment's header", () => {
  it("names the environment with its key and what it serves now, from the summary", async () => {
    fakeServer(shell());
    await renderRoute(path("staging", "/flags"));

    const heading = await screen.findByRole("heading", { level: 1, name: "Staging" });
    const header = heading.closest("header") ?? document.body;
    await within(header).findByText("13 of 37 flags on");
    expect(header).toHaveTextContent("9 SDKs seen in 24 h");
    expect(header).toHaveTextContent(/Last change 3 hours ago/);
    expect(header).not.toHaveTextContent("Protected");
    expect(within(header).getByRole("button", { name: "Download ruleset" })).toBeVisible();
    const tabs = screen.getByRole("navigation", { name: "Environment" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Flags", "Experiments", "SDKs", "SDK keys", "Settings"]);
  });

  it("marks a protected environment", async () => {
    fakeServer(
      shell({ "GET /projects/checkout/flags": reply({ items: [], next_cursor: null, total: 0 }) }),
    );
    await renderRoute(path("production", "/flags"));

    const heading = await screen.findByRole("heading", { level: 1, name: "Production" });
    expect(heading.closest("header")).toHaveTextContent("Protected");
  });

  it("moves to another environment from the breadcrumb on the same tab", async () => {
    fakeServer(
      shell({ "GET /projects/checkout/environments/production/sdk-keys": reply({ items: [] }) }),
    );
    const { router } = await renderRoute(path("staging", "/sdk-keys"));
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Environment staging: switch environment" }),
    );
    await user.type(screen.getByRole("searchbox", { name: "Find environment" }), "prod");
    const choices = screen.getByRole("navigation", { name: "Environments" });
    expect(within(choices).queryByRole("link", { name: "Staging" })).toBeNull();
    await user.click(within(choices).getByRole("link", { name: "Production (protected)" }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(path("production", "/sdk-keys")),
    );
  });
});

describe("the Flags tab", () => {
  it("lists the flags in the environment with a switch each, and the total", async () => {
    const server = fakeServer(shell());
    await renderRoute(path("staging", "/flags"));

    const table = await screen.findByRole("table", { name: "Flags in Staging" });
    const row = await within(table).findByRole("row", { name: /New checkout/ });
    expect(
      within(row).getByRole("switch", { name: "checkout.new-flow on in Staging" }),
    ).not.toBeChecked();
    expect(row).toHaveTextContent("Ada Lovelace");
    expect(row).toHaveTextContent("payments");
    // The flag's column is held in view and cuts a long name short.
    expect(within(row).getByText("New checkout")).toHaveClass("truncate");
    expect(within(row).getAllByRole("cell")[0]).toHaveClass("sticky");
    expect(screen.getByText("1–2 of 2 flags")).toBeVisible();
    expect(new URL(listRequest(server)!.url).searchParams.get("environment")).toBe("staging");
  });

  it("switches a flag on by writing its configuration back on the version read", async () => {
    const written: FlagConfiguration[] = [];
    const server = fakeServer(
      shell({
        "GET /projects/checkout/flags/checkout.new-flow/environments/staging":
          reply(configuration()),
        "PUT /projects/checkout/flags/checkout.new-flow/environments/staging": async (
          request: Request,
        ) => {
          written.push(await request.json());
          return reply(configuration({ on: true, version: 10 }));
        },
      }),
    );
    await renderRoute(path("staging", "/flags"));
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("switch", { name: "checkout.new-flow on in Staging" }),
    );

    expect(await screen.findByText("checkout.new-flow is on in Staging.")).toBeVisible();
    const put = server.requests.find((request) => request.method === "PUT");
    expect(put?.headers.get("If-Match")).toBe('"9"');
    expect(written).toEqual([
      {
        on: true,
        off_variation: "off",
        fallthrough: "on",
        prerequisites: [],
        overrides: [],
        rules: [],
      },
    ]);
  });

  it("says when someone changed the configuration meanwhile", async () => {
    fakeServer(
      shell({
        "GET /projects/checkout/flags/checkout.new-flow/environments/staging":
          reply(configuration()),
        "PUT /projects/checkout/flags/checkout.new-flow/environments/staging": problem(
          412,
          "version_mismatch",
        ),
      }),
    );
    await renderRoute(path("staging", "/flags"));
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("switch", { name: "checkout.new-flow on in Staging" }),
    );

    expect(
      await screen.findByText(/Someone changed this configuration a moment ago/),
    ).toBeVisible();
  });

  it("offers no switch in a protected environment, and says where flags are switched", async () => {
    fakeServer(shell());
    await renderRoute(path("production", "/flags"));

    const table = await screen.findByRole("table", { name: "Flags in Production" });
    await within(table).findByRole("row", { name: /New checkout/ });
    expect(screen.queryAllByRole("switch")).toHaveLength(0);
    expect(screen.getByText("Production is a protected environment.")).toBeVisible();
  });

  it("disables the switch for a member who may not change configurations", async () => {
    fakeServer(shell({}, ["project.read"]));
    await renderRoute(path("staging", "/flags"));

    const toggle = await screen.findByRole("switch", { name: "checkout.new-flow on in Staging" });
    expect(toggle).toHaveAttribute("aria-disabled", "true");
  });

  it("narrows the list by the facets, held in the address and sent as the API takes them", async () => {
    const server = fakeServer(shell());
    const { router } = await renderRoute(path("staging", "/flags?state=on&type=boolean&type=json"));

    await screen.findByRole("table", { name: "Flags in Staging" });
    const asked = new URL(listRequest(server)!.url).searchParams;
    expect(asked.getAll("state")).toEqual(["on"]);
    expect(asked.getAll("type")).toEqual(["boolean", "json"]);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it("offers to clear filters that match no flag", async () => {
    fakeServer(
      shell({ "GET /projects/checkout/flags": reply({ items: [], next_cursor: null, total: 0 }) }),
    );
    const { router } = await renderRoute(path("staging", "/flags?q=nothing"));
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });
});

describe("the Experiments tab", () => {
  const held = {
    id: "x1",
    key: "checkout-copy",
    name: "Checkout copy",
    flag: "checkout.new-flow",
    status: "running",
    expected_end_at: "2020-01-01",
    environments: ["staging"],
    active_alerts: 1,
    tags: [],
  } as unknown as Experiment;

  it("lists the experiments the environment holds, asked for by the environment", async () => {
    const server = fakeServer(
      shell({
        "GET /projects/checkout/experiments": reply({ items: [held], next_cursor: null, total: 1 }),
      }),
    );
    await renderRoute(path("staging", "/experiments"));

    const table = await screen.findByRole("table", { name: "Experiments in Staging" });
    const row = await within(table).findByRole("row", { name: /Checkout copy/ });
    expect(row).toHaveTextContent("Running");
    expect(row).toHaveTextContent("Overdue");
    expect(row).toHaveTextContent("1 alert");
    expect(within(row).getByRole("link", { name: "checkout.new-flow" })).toHaveAttribute(
      "href",
      "/projects/checkout/flags/checkout.new-flow/targeting?environment=staging",
    );
    expect(screen.getByText("1–1 of 1 experiment")).toBeVisible();
    const asked = server.requests.find((request) => request.url.includes("/experiments?"));
    expect(new URL(asked!.url).searchParams.getAll("environment")).toEqual(["staging"]);
  });

  it("says when the environment holds no experiment", async () => {
    fakeServer(shell());
    await renderRoute(path("staging", "/experiments"));

    expect(await screen.findByText("No experiment runs in Staging.")).toBeVisible();
  });
});

describe("the Settings tab", () => {
  it("renames the environment on the version read, its key fixed", async () => {
    const server = fakeServer(
      shell({
        "PATCH /projects/checkout/environments/staging": reply({
          ...staging,
          name: "Pre-production",
          version: 5,
        }),
      }),
    );
    await renderRoute(path("staging", "/settings"));
    const user = userEvent.setup();

    expect(await screen.findByLabelText("Key")).toBeDisabled();
    const name = screen.getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Pre-production");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("The environment is saved.")).toBeVisible();
    const patch = server.requests.find((request) => request.method === "PATCH")!;
    expect(patch.headers.get("If-Match")).toBe('"4"');
    expect(await patch.json()).toEqual({ name: "Pre-production" });
  });

  it("shows the ruleset's version and its last change from the summary", async () => {
    fakeServer(shell());
    await renderRoute(path("staging", "/settings"));

    const ruleset = await screen.findByRole("region", { name: "Ruleset" });
    await waitFor(() => expect(ruleset).toHaveTextContent(/Version 1284, changed 3 hours ago/));
    expect(within(ruleset).getByRole("button", { name: "Download ruleset" })).toBeVisible();
    expect(screen.getByRole("switch", { name: "Protected" })).not.toBeChecked();
  });

  it("deletes the environment once its key is typed, and lands on the environments", async () => {
    const server = fakeServer(
      shell({ "DELETE /projects/checkout/environments/staging": reply(undefined, 204) }),
    );
    const { router } = await renderRoute(path("staging", "/settings"));
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Delete environment" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete staging" });
    await user.type(within(dialog).getByLabelText("Type staging to confirm"), "staging");
    await user.click(within(dialog).getByRole("button", { name: "Delete environment" }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/checkout/environments"),
    );
    const removal = server.requests.find((request) => request.method === "DELETE")!;
    expect(removal.headers.get("If-Match")).toBe('"4"');
  });

  it("refuses to delete a protected environment and says why", async () => {
    fakeServer(shell());
    await renderRoute(path("production", "/settings"));

    expect(await screen.findByRole("button", { name: "Delete environment" })).toBeDisabled();
    expect(
      screen.getByText("A protected environment cannot be deleted: stop protecting it first."),
    ).toBeVisible();
  });
});

describe("the environments screen", () => {
  const list = "/projects/checkout/environments";

  it("lists each environment with its key, protection, SDK keys and creation, and counts them", async () => {
    fakeServer(shell());
    await renderRoute(list);

    const table = await screen.findByRole("table", { name: "Environments" });
    const row = await within(table).findByRole("row", { name: /Staging/ });
    expect(within(row).getByRole("link", { name: "Staging" })).toHaveAttribute(
      "href",
      "/projects/checkout/environments/staging",
    );
    expect(row).toHaveTextContent("None");
    await waitFor(() => expect(row).toHaveTextContent("2"));
    expect(row).toHaveTextContent("Mar 14, 2026");
    expect(within(table).getByRole("row", { name: /Production/ })).toHaveTextContent("Protected");
    expect(screen.getByText("2 environments · 1 protected")).toBeVisible();
  });

  it("refuses to delete a protected environment from its row, and says why", async () => {
    fakeServer(shell());
    await renderRoute(list);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Actions for production" }));
    const remove = await screen.findByRole("menuitem", { name: "Delete production" });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription(
      "A protected environment cannot be deleted: stop protecting it first.",
    );
    await user.click(remove);
    expect(screen.queryByRole("dialog", { name: "Delete production" })).toBeNull();
  });

  it("creates a protected environment, then protects it on the version created", async () => {
    const created = environment(3, "qa-7", "QA 7");
    const server = fakeServer(
      shell({
        "POST /projects/checkout/environments": reply(created, 201),
        "PUT /projects/checkout/environments/qa-7/protection": reply({
          ...created,
          protected: true,
          version: 5,
        }),
      }),
    );
    await renderRoute(list);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "New environment" }));
    const dialog = await screen.findByRole("dialog", { name: "New environment" });
    await user.type(within(dialog).getByLabelText("Key"), "qa-7");
    await user.type(within(dialog).getByLabelText("Name"), "QA 7");
    await user.click(within(dialog).getByRole("switch", { name: "Protected" }));
    await user.click(within(dialog).getByRole("button", { name: "Create environment" }));

    expect(await screen.findByText("QA 7 is created.")).toBeVisible();
    expect(dialog).not.toBeInTheDocument();
    const post = server.requests.find((request) => request.method === "POST")!;
    expect(await post.json()).toEqual({ key: "qa-7", name: "QA 7" });
    const protect = server.requests.find((request) => request.method === "PUT")!;
    expect(protect.headers.get("If-Match")).toBe('"4"');
    expect(await protect.json()).toEqual({ protected: true });
  });

  it("deletes the new environment again when its protection is refused, and says why", async () => {
    const server = fakeServer(
      shell({
        "POST /projects/checkout/environments": reply(environment(3, "qa-7", "QA 7"), 201),
        "PUT /projects/checkout/environments/qa-7/protection": problem(403, "permission_denied"),
        "DELETE /projects/checkout/environments/qa-7": reply(undefined, 204),
      }),
    );
    await renderRoute(list);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "New environment" }));
    const dialog = await screen.findByRole("dialog", { name: "New environment" });
    await user.type(within(dialog).getByLabelText("Key"), "qa-7");
    await user.type(within(dialog).getByLabelText("Name"), "QA 7");
    await user.click(within(dialog).getByRole("switch", { name: "Protected" }));
    await user.click(within(dialog).getByRole("button", { name: "Create environment" }));

    // The refusal stays in the dialog, its input kept, to try again.
    expect(await within(dialog).findByRole("alert")).toBeVisible();
    expect(within(dialog).getByLabelText("Key")).toHaveValue("qa-7");
    const remove = server.requests.find((request) => request.method === "DELETE")!;
    expect(remove.headers.get("If-Match")).toBe('"4"');
  });

  it("keeps an environment it could neither protect nor delete again, and says it is unprotected", async () => {
    fakeServer(
      shell({
        "POST /projects/checkout/environments": reply(environment(3, "qa-9", "QA 9"), 201),
        "PUT /projects/checkout/environments/qa-9/protection": problem(403, "permission_denied"),
        "DELETE /projects/checkout/environments/qa-9": problem(412, "version_mismatch"),
      }),
    );
    await renderRoute(list);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "New environment" }));
    const dialog = await screen.findByRole("dialog", { name: "New environment" });
    await user.type(within(dialog).getByLabelText("Key"), "qa-9");
    await user.type(within(dialog).getByLabelText("Name"), "QA 9");
    await user.click(within(dialog).getByRole("switch", { name: "Protected" }));
    await user.click(within(dialog).getByRole("button", { name: "Create environment" }));

    expect(await screen.findByText(/QA 9 is created, but it could not be protected/)).toBeVisible();
    expect(dialog).not.toBeInTheDocument();
  });

  it("creates an unprotected environment with one write", async () => {
    const server = fakeServer(
      shell({
        "POST /projects/checkout/environments": reply(environment(3, "qa-8", "QA 8"), 201),
      }),
    );
    await renderRoute(list);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "New environment" }));
    const dialog = await screen.findByRole("dialog", { name: "New environment" });
    await user.type(within(dialog).getByLabelText("Key"), "qa-8");
    await user.type(within(dialog).getByLabelText("Name"), "QA 8");
    await user.click(within(dialog).getByRole("button", { name: "Create environment" }));

    expect(await screen.findByText("QA 8 is created.")).toBeVisible();
    expect(server.requests.some((request) => request.method === "PUT")).toBe(false);
  });

  /** The keys of the rows the table lists, in its order. */
  const listedKeys = (table: HTMLElement) =>
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getByRole("link").getAttribute("href")!.split("/").pop());

  /** A drag's data as a browser carries it from the handle to the row dropped on. */
  function dataTransfer() {
    const data = new Map<string, string>();
    return {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      get types() {
        return [...data.keys()];
      },
      effectAllowed: "",
      dropEffect: "",
    };
  }

  it("says the order here is the order everywhere", async () => {
    fakeServer(shell());
    await renderRoute(list);

    expect(
      await screen.findByText("The order here is the order everywhere in the console."),
    ).toBeVisible();
  });

  it("moves an environment down from its menu, saving the order at once", async () => {
    let order = environments;
    const server = fakeServer(
      shell({
        "GET /projects/checkout/environments": () => reply({ items: order }),
        "PUT /projects/checkout/environments/order": async (request: Request) => {
          const { keys } = (await request.json()) as { keys: string[] };
          order = keys.map((key) => environments.find((each) => each.key === key)!);
          return reply({ items: order });
        },
      }),
    );
    await renderRoute(list);
    const user = userEvent.setup();
    const table = await screen.findByRole("table", { name: "Environments" });
    await within(table).findByRole("link", { name: "Staging" });

    await user.click(screen.getByRole("button", { name: "Actions for staging" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move staging down" }));

    await waitFor(() => expect(listedKeys(table)).toEqual(["production", "staging"]));
    const put = server.requests.find((request) => request.method === "PUT")!;
    expect(put.url).toMatch(/\/projects\/checkout\/environments\/order$/);
    expect(await put.json()).toEqual({ keys: ["production", "staging"] });
  });

  it("offers no move past either end, saying why", async () => {
    fakeServer(shell());
    await renderRoute(list);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Actions for staging" }));
    const up = await screen.findByRole("menuitem", { name: "Move staging up" });
    expect(up).toHaveAttribute("aria-disabled", "true");
    expect(up).toHaveAccessibleDescription("It is already first.");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Actions for production" }));
    const down = await screen.findByRole("menuitem", { name: "Move production down" });
    expect(down).toHaveAttribute("aria-disabled", "true");
    expect(down).toHaveAccessibleDescription("It is already last.");
  });

  it("puts a dragged environment where it is dropped", async () => {
    let order = environments;
    const server = fakeServer(
      shell({
        "GET /projects/checkout/environments": () => reply({ items: order }),
        "PUT /projects/checkout/environments/order": () => {
          order = [production, staging];
          return reply({ items: order });
        },
      }),
    );
    await renderRoute(list);
    const table = await screen.findByRole("table", { name: "Environments" });
    const handle = await within(table).findByRole("button", { name: "Drag production" });
    const target = within(table).getByRole("row", { name: /Staging/ });

    const carried = dataTransfer();
    fireEvent.dragStart(handle, { dataTransfer: carried });
    fireEvent.dragOver(target, { dataTransfer: carried });
    fireEvent.drop(target, { dataTransfer: carried });

    await waitFor(() => expect(listedKeys(table)).toEqual(["production", "staging"]));
    const put = await waitFor(() => {
      const found = server.requests.find((request) => request.method === "PUT");
      expect(found).toBeDefined();
      return found!;
    });
    expect(await put.json()).toEqual({ keys: ["production", "staging"] });
  });

  it("puts the order back and says why when it is refused", async () => {
    let reads = 0;
    fakeServer(
      shell({
        "GET /projects/checkout/environments": () => {
          reads += 1;
          return reply({ items: environments });
        },
        "PUT /projects/checkout/environments/order": problem(422, "invalid_environment_order", {
          errors: [
            { pointer: "/keys", code: "missing_environment", detail: "", params: { key: "qa" } },
          ],
        }),
      }),
    );
    await renderRoute(list);
    const user = userEvent.setup();
    const table = await screen.findByRole("table", { name: "Environments" });
    await within(table).findByRole("link", { name: "Staging" });
    const before = reads;

    await user.click(screen.getByRole("button", { name: "Actions for staging" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move staging down" }));

    expect(
      await screen.findByText(
        "The order could not be saved: The project's environments changed meanwhile. The list is read again: put them in order once more.",
      ),
    ).toBeVisible();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await waitFor(() => expect(listedKeys(table)).toEqual(["staging", "production"]));
  });

  it("offers no reordering to whoever may not manage environments", async () => {
    fakeServer(shell({}, ["project.read"]));
    await renderRoute(list);

    const table = await screen.findByRole("table", { name: "Environments" });
    await within(table).findByRole("link", { name: "Staging" });
    expect(within(table).queryByRole("button", { name: /^Drag / })).toBeNull();
  });

  it("offers protection at creation only to whoever may protect, saying why", async () => {
    fakeServer(shell({}, ["project.read", "environment.manage"]));
    await renderRoute(list);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "New environment" }));
    const dialog = await screen.findByRole("dialog", { name: "New environment" });
    const protect = within(dialog).getByRole("switch", { name: "Protected" });
    expect(protect).toBeDisabled();
    expect(protect).toHaveAccessibleDescription(/Needs the permission to protect environments/);
  });
});
