import type { AuditEntry, Environment, Flag, Project } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { meQuery } from "@/lib/queries";
import { activateForTests, renderRoute, signedInClient } from "@/test/render";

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
  flag_count: 0,
  environment_count: 3,
  version: 1,
};

const production = {
  id: "0192a000-0000-7000-8000-000000000500",
  key: "production",
  name: "Production",
  protected: true,
} as Environment;

const flagId = "0192a000-0000-7000-8000-000000000700";

function entry(over: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id: "0192a000-0000-7000-8000-000000000900",
    occurred_at: "2026-10-25T10:00:00Z",
    project_id: project.id,
    environment_id: production.id,
    actor: { kind: "member", id: "m1", name: "Mira Kovač", member_id: "m1" },
    action: "flag.switched_on",
    entity: { kind: "flag", id: flagId, key: "new-checkout" },
    before: { on: false },
    after: { on: true },
    kill_switch: false,
    request_id: null,
    change_request_id: null,
    ...over,
  } as AuditEntry;
}

/** What every page under the project reads, answered with nothing in particular. */
const shell = {
  "GET /projects/checkout": { status: 200, body: project },
  "GET /projects/checkout/me": { status: 200, body: { grants: [], permissions: [] } },
  "GET /roles": { status: 200, body: { items: [] } },
  "GET /projects/checkout/environments": { status: 200, body: { items: [production] } },
  "GET /projects/checkout/members": { status: 200, body: { items: [] } },
  "GET /projects/checkout/change-requests": problem(404, "not_found"),
  "GET /projects/checkout/audit": { status: 200, body: { items: [entry()], next_cursor: null } },
} as const;

/** The query of each request to the project's audit log, in order. */
function auditReads(requests: Request[]) {
  return requests
    .map((request) => new URL(request.url))
    .filter((url) => url.pathname === "/api/v1/projects/checkout/audit")
    .map((url) => url.searchParams);
}

describe("the project's audit log", () => {
  it("filters from the toolbar's facets, several values each, kept in the address", async () => {
    const server = fakeServer(shell);
    const { router } = await renderRoute("/projects/checkout/audit");
    const user = userEvent.setup();

    expect(await screen.findByText("Mira Kovač")).toBeVisible();
    // The facets are the toolbar's: no panel and no panel opener.
    expect(screen.queryByRole("navigation", { name: "Filters" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Action" }));
    const actions = screen.getByRole("group", { name: "Action" });
    await user.click(within(actions).getByRole("checkbox", { name: "Switched on" }));
    await user.click(within(actions).getByRole("checkbox", { name: "Switched off" }));

    await waitFor(() =>
      expect(router.state.location.searchStr).toBe(
        "?action=flag.switched_on&action=flag.switched_off",
      ),
    );
    await waitFor(() =>
      expect(auditReads(server.requests).at(-1)?.getAll("action")).toEqual([
        "flag.switched_on",
        "flag.switched_off",
      ]),
    );
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: /^Action:\s*2 selected$/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(router.state.location.searchStr).toBe(""));
  });

  it("offers the project's environments as a facet", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/audit");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Environment" }));
    expect(
      within(screen.getByRole("group", { name: "Environment" })).getByRole("checkbox", {
        name: /Production/,
      }),
    ).toBeVisible();
  });

  it("reads the last days from the Dates picker, and a custom range from its two days", async () => {
    const server = fakeServer(shell);
    const { router } = await renderRoute("/projects/checkout/audit");
    const user = userEvent.setup();

    const dates = await screen.findByRole("button", { name: /Dates: All time/ });
    expect(auditReads(server.requests).at(-1)?.has("from")).toBe(false);
    await user.click(dates);
    await user.click(screen.getByRole("menuitemradio", { name: "Last 7 days" }));
    await waitFor(() => expect(router.state.location.searchStr).toBe("?days=7"));
    await waitFor(() => expect(auditReads(server.requests).at(-1)?.has("from")).toBe(true));
    expect(auditReads(server.requests).at(-1)?.has("to")).toBe(false);

    // A custom range starts from the days in force, as whole days.
    await user.click(screen.getByRole("button", { name: /Dates: Last 7 days/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "Custom range…" }));
    await waitFor(() => expect(router.state.location.search).toHaveProperty("from"));
    expect(router.state.location.search).not.toHaveProperty("days");
    const from = screen.getByLabelText("From");
    expect(from).toHaveValue(router.state.location.search.from);

    // A day applies on Enter, not while it is typed.
    await user.clear(from);
    await user.type(from, "2026-10-01");
    expect(router.state.location.search.from).not.toBe("2026-10-01");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(router.state.location.search.from).toBe("2026-10-01"));

    await user.click(screen.getByRole("button", { name: /Dates: Custom range/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "All time" }));
    await waitFor(() => expect(router.state.location.searchStr).toBe(""));
    expect(screen.queryByLabelText("From")).toBeNull();
  });

  it("downloads from a menu in the header", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/audit");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Download" }));
    expect(screen.getByRole("menuitem", { name: "Download JSON Lines" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Download CSV" })).toBeVisible();
  });
});

describe("an audit entry", () => {
  const entryPath = `/projects/checkout/audit/${entry().id}`;
  const read = { [`GET /projects/checkout/audit/${entry().id}`]: { status: 200, body: entry() } };

  it("opens the flag it is about, under the key the flag has now", async () => {
    // The flag was renamed after the entry: the key the entry names reads
    // nothing, and the flag is found by its identifier.
    fakeServer({
      ...shell,
      ...read,
      "GET /projects/checkout/flags/new-checkout": problem(404, "not_found"),
      "GET /projects/checkout/flags": {
        status: 200,
        body: {
          items: [{ id: flagId, key: "checkout-flow" } as Flag],
          next_cursor: null,
        },
      },
    });
    await renderRoute(entryPath);

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    const open = await within(sheet).findByRole("link", { name: "Open the flag" });
    expect(open).toHaveAttribute("href", "/projects/checkout/flags/checkout-flow");
  });

  it("offers no link to a flag that is gone", async () => {
    fakeServer({
      ...shell,
      ...read,
      "GET /projects/checkout/flags/new-checkout": problem(404, "not_found"),
      "GET /projects/checkout/flags": { status: 200, body: { items: [], next_cursor: null } },
    });
    const { queryClient } = await renderRoute(entryPath);

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    expect(await within(sheet).findByText("Switched on")).toBeVisible();
    await waitFor(() =>
      expect(queryClient.isFetching({ queryKey: ["projects", "checkout", "flags"] })).toBe(0),
    );
    await waitFor(() =>
      expect(queryClient.getQueryState(["projects", "checkout", "flags", "choices"])?.status).toBe(
        "success",
      ),
    );
    expect(within(sheet).queryByRole("link", { name: "Open the flag" })).toBeNull();
  });

  it("opens the environment it is about, found by its identifier", async () => {
    const renamed = entry({
      action: "environment.updated",
      entity: { kind: "environment", id: production.id, key: "prod" },
    });
    fakeServer({
      ...shell,
      [`GET /projects/checkout/audit/${renamed.id}`]: { status: 200, body: renamed },
    });
    await renderRoute(entryPath);

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    expect(
      await within(sheet).findByRole("link", { name: "Open the environment" }),
    ).toHaveAttribute("href", "/projects/checkout/environments/production");
  });

  const entityId = "0192a000-0000-7000-8000-000000000800";
  it.each([
    {
      kind: "segment",
      key: "beta",
      routes: {
        "GET /projects/checkout/segments": {
          status: 200,
          body: { items: [{ id: entityId, key: "beta-testers" }], next_cursor: null },
        },
      },
      name: "Open the segment",
      href: "/projects/checkout/segments/beta-testers",
    },
    {
      kind: "experiment",
      key: "pricing",
      routes: {
        "GET /projects/checkout/experiments/pricing": {
          status: 200,
          body: { id: entityId, key: "pricing" },
        },
      },
      name: "Open the experiment",
      href: "/projects/checkout/experiments/pricing",
    },
    {
      kind: "change_request",
      key: entityId,
      routes: {
        [`GET /projects/checkout/change-requests/${entityId}`]: {
          status: 200,
          body: { id: entityId },
        },
      },
      name: "Open the change request",
      href: `/projects/checkout/change-requests/${entityId}`,
    },
    {
      kind: "webhook",
      key: "Alerts",
      routes: {
        [`GET /projects/checkout/webhooks/${entityId}`]: { status: 200, body: { id: entityId } },
      },
      name: "Open the webhook subscription",
      href: `/projects/checkout/webhooks/${entityId}`,
    },
    {
      kind: "sink",
      key: "Warehouse",
      routes: {
        [`GET /projects/checkout/sinks/${entityId}`]: { status: 200, body: { id: entityId } },
      },
      name: "Open the sink",
      href: `/projects/checkout/sinks/${entityId}`,
    },
  ])("opens the $kind it is about while it exists", async ({ kind, key, routes, name, href }) => {
    const about = entry({
      action: `${kind}.updated`,
      environment_id: null,
      entity: { kind, id: entityId, key },
    });
    fakeServer({
      ...shell,
      ...routes,
      [`GET /projects/checkout/audit/${about.id}`]: { status: 200, body: about },
    });
    await renderRoute(entryPath);

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    expect(await within(sheet).findByRole("link", { name })).toHaveAttribute("href", href);
  });

  it("offers no link to an experiment whose key now names another", async () => {
    const about = entry({
      action: "experiment.updated",
      environment_id: null,
      entity: { kind: "experiment", id: entityId, key: "pricing" },
    });
    fakeServer({
      ...shell,
      [`GET /projects/checkout/audit/${about.id}`]: { status: 200, body: about },
      "GET /projects/checkout/experiments/pricing": {
        status: 200,
        body: { id: "0192a000-0000-7000-8000-000000000801", key: "pricing" },
      },
    });
    const { queryClient } = await renderRoute(entryPath);

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    await waitFor(() =>
      expect(
        queryClient.getQueryState(["projects", "checkout", "experiments", "detail", "pricing"])
          ?.status,
      ).toBe("success"),
    );
    expect(within(sheet).queryByRole("link", { name: /^Open the/ })).toBeNull();
  });

  it("offers a member who is not an instance admin no link to a member, and reads none", async () => {
    // Reading the member would be a request no route declares, which fails the test.
    const about = entry({
      action: "member.invited",
      environment_id: null,
      entity: { kind: "member", id: entityId, key: "vera@example.com" },
    });
    fakeServer({
      ...shell,
      [`GET /projects/checkout/audit/${about.id}`]: { status: 200, body: about },
    });
    await renderRoute(entryPath);

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    expect(await within(sheet).findByText("vera@example.com")).toBeVisible();
    expect(within(sheet).queryByRole("link", { name: /^Open the/ })).toBeNull();
  });

  it("offers no link for a kind without a page of its own", async () => {
    const declared = entry({
      action: "unit_type.created",
      entity: { kind: "unit_type", id: "u1", key: "user" },
    });
    fakeServer({
      ...shell,
      [`GET /projects/checkout/audit/${declared.id}`]: { status: 200, body: declared },
    });
    await renderRoute(entryPath);

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    expect(await within(sheet).findByText("Unit type declared")).toBeVisible();
    expect(within(sheet).queryByRole("link", { name: /^Open the/ })).toBeNull();
  });
});

describe("the instance's audit log", () => {
  /** An instance admin's session. */
  function adminClient() {
    const client = signedInClient();
    const me = client.getQueryData(meQuery.queryKey)!;
    client.setQueryData(meQuery.queryKey, {
      ...me,
      member: { ...me.member!, instance_admin: true },
    });
    return client;
  }

  const vera = {
    id: "0192a000-0000-7000-8000-000000000a00",
    email: "vera@example.com",
    display_name: "Vera",
    status: "active",
    instance_admin: false,
  };
  const deactivated = entry({
    project_id: null,
    environment_id: null,
    action: "member.deactivated",
    entity: { kind: "member", id: vera.id, key: vera.email },
  });
  const instance = {
    "GET /projects": { status: 200, body: { items: [project] } },
    "GET /webhooks": { status: 200, body: { items: [] } },
    "GET /members": { status: 200, body: { items: [vera] } },
    "GET /audit": { status: 200, body: { items: [deactivated], next_cursor: null } },
    [`GET /members/${vera.id}`]: { status: 200, body: vera },
  } as const;

  it("filters by projects, several at once", async () => {
    const server = fakeServer(instance);
    const { router } = await renderRoute("/admin/audit", adminClient());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Project" }));
    await user.click(
      within(screen.getByRole("group", { name: "Project" })).getByRole("checkbox", {
        name: "Checkout",
      }),
    );
    await waitFor(() => expect(router.state.location.searchStr).toBe(`?project=${project.id}`));
    await waitFor(() =>
      expect(
        server.requests
          .map((request) => new URL(request.url))
          .filter((url) => url.pathname === "/api/v1/audit")
          .at(-1)
          ?.searchParams.getAll("project"),
      ).toEqual([project.id]),
    );
  });

  it("offers the entries of no project as Instance, last among the projects", async () => {
    const server = fakeServer(instance);
    const { router } = await renderRoute("/admin/audit", adminClient());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Project" }));
    const facet = screen.getByRole("group", { name: "Project" });
    const options = within(facet).getAllByRole("checkbox");
    expect(options.at(-1)).toHaveAccessibleName("Instance");
    await user.click(within(facet).getByRole("checkbox", { name: "Instance" }));
    await user.click(within(facet).getByRole("checkbox", { name: "Checkout" }));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ project: [project.id, "instance"] }),
    );
    await waitFor(() => {
      const asked = server.requests
        .map((request) => new URL(request.url))
        .filter((url) => url.pathname === "/api/v1/audit")
        .at(-1)?.searchParams;
      expect(asked?.getAll("project")).toEqual([project.id]);
      expect(asked?.get("no_project")).toBe("true");
    });
  });

  it("opens the member an entry is about", async () => {
    fakeServer(instance);
    await renderRoute(`/admin/audit/${deactivated.id}`, adminClient());

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    expect(await within(sheet).findByRole("link", { name: "Open the member" })).toHaveAttribute(
      "href",
      `/admin/members/${vera.id}`,
    );
  });

  it("opens the instance's webhook subscription an entry is about", async () => {
    const hookId = "0192a000-0000-7000-8000-000000000b00";
    const subscribed = entry({
      project_id: null,
      environment_id: null,
      action: "webhook.created",
      entity: { kind: "webhook", id: hookId, key: "Audit archive" },
    });
    fakeServer({
      ...instance,
      "GET /audit": { status: 200, body: { items: [subscribed], next_cursor: null } },
      [`GET /webhooks/${hookId}`]: { status: 200, body: { id: hookId } },
    });
    await renderRoute(`/admin/audit/${subscribed.id}`, adminClient());

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    expect(
      await within(sheet).findByRole("link", { name: "Open the webhook subscription" }),
    ).toHaveAttribute("href", `/admin/webhooks/${hookId}`);
  });

  it("opens the project an entry is about, under the key it has now", async () => {
    const created = entry({ action: "project.created", environment_id: null });
    fakeServer({
      ...instance,
      [`GET /projects/checkout/audit/${created.id}`]: {
        status: 200,
        body: { ...created, entity: { kind: "project", id: project.id, key: "shop" } },
      },
    });
    await renderRoute(`/admin/audit/${created.id}?project_key=checkout`, adminClient());

    const sheet = await screen.findByRole("dialog", { name: "Audit entry" });
    expect(await within(sheet).findByRole("link", { name: "Open the project" })).toHaveAttribute(
      "href",
      "/projects/checkout",
    );
  });
});

describe("the event volume", () => {
  const volume = {
    "GET /projects/checkout/events/volume": {
      status: 200,
      body: {
        days: [{ day: new Date().toISOString().slice(0, 10), type: "exposure", events: 12 }],
        gaps: [],
      },
    },
  };

  it("draws the chart by default and shows the table in its place from the View control", async () => {
    fakeServer({ ...shell, ...volume });
    const { router } = await renderRoute("/projects/checkout/event-volume");
    const user = userEvent.setup();

    expect(await screen.findByRole("img", { name: /Events per day: 12/ })).toBeVisible();
    const view = screen.getByRole("group", { name: "View" });
    expect(within(view).getByRole("button", { name: "Chart" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("region", { name: "Gaps" })).toHaveTextContent(
      "No event was lost in these days.",
    );

    await user.click(within(view).getByRole("button", { name: "Table" }));
    await waitFor(() => expect(router.state.location.searchStr).toBe("?view=table"));
    expect(screen.queryByRole("img", { name: /Events per day/ })).toBeNull();
    expect(screen.getByRole("table", { name: "Events per day" })).toBeVisible();
  });

  it("keeps the view when the range changes", async () => {
    fakeServer({ ...shell, ...volume });
    const { router } = await renderRoute("/projects/checkout/event-volume?view=table");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /Range: Last 30 days/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "Last 7 days" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ days: 7, view: "table" }));
  });
});
