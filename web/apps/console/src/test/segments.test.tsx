import type { AuditEntry, Environment, Project, SegmentListItem } from "@flagnetic/api";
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
  flag_count: 0,
  environment_count: 3,
  version: 1,
};

const inEurope = { kind: "attribute", attribute: "country", op: "in", value: ["DE", "FR"] };

function segment(key: string, name: string, over: Partial<SegmentListItem> = {}): SegmentListItem {
  return {
    id: `0192a000-0000-7000-8000-${key.padStart(12, "0")}`,
    key,
    name,
    description: "",
    private: false,
    conditions: [],
    created_at: "2026-10-25T10:00:00Z",
    updated_at: "2026-10-25T10:00:00Z",
    version: 1,
    usage_count: 0,
    ...over,
  };
}

const vip = segment("vip", "VIP", {
  description: "Customers who spend the most.",
  private: true,
  conditions: [inEurope],
  usage_count: 2,
});
const staff = segment("staff", "Staff");

function environment(key: string, name: string, isProtected: boolean): Environment {
  return { key, name, protected: isProtected } as Environment;
}

const environments = [
  environment("development", "Development", false),
  environment("production", "Production", true),
];

function entry(over: Partial<AuditEntry>): AuditEntry {
  return {
    id: "0192a000-0000-7000-8000-000000000900",
    occurred_at: "2026-10-25T10:00:00Z",
    project_id: project.id,
    environment_id: null,
    actor: { kind: "member", id: "m1", name: "Mira Kovač", member_id: null },
    action: "segment.updated",
    entity: { kind: "segment", id: vip.id, key: "vip" },
    before: null,
    after: null,
    kill_switch: false,
    request_id: null,
    change_request_id: null,
    ...over,
  } as AuditEntry;
}

/** What every page under the project reads, answered with nothing in particular. */
const shell = {
  "GET /projects/checkout": { status: 200, body: project },
  "GET /projects/checkout/me": {
    status: 200,
    body: { grants: [], permissions: ["segment.edit", "segment.delete"] },
  },
  "GET /roles": { status: 200, body: { items: [] } },
  "GET /projects/checkout/attributes": { status: 200, body: { items: [] } },
  "GET /projects/checkout/unit-types": { status: 200, body: { items: [] } },
  "GET /projects/checkout/segments": { status: 200, body: { items: [vip, staff] } },
  "GET /projects/checkout/environments": { status: 200, body: { items: environments } },
  "GET /projects/checkout/change-requests": problem(404, "not_found"),
  "GET /projects/checkout/audit": { status: 200, body: { items: [], next_cursor: null } },
  "GET /projects/checkout/segments/vip": { status: 200, body: vip },
  "GET /projects/checkout/segments/vip/usages": { status: 200, body: { items: [] } },
} as const;

describe("the segments list", () => {
  it("keeps the private segments when the Private facet in the address says so", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/segments?private=private");

    expect(await screen.findByRole("link", { name: "VIP" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Staff" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Updated" })).toBeVisible();
    expect(screen.getByText("1 segment")).toBeVisible();
  });

  it("reads an address written before the facet", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/segments?private=false");

    expect(await screen.findByRole("link", { name: "Staff" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "VIP" })).toBeNull();
  });

  it("opens the create dialog from the old create address and lands on the new segment's definition", async () => {
    let sent: unknown;
    fakeServer({
      ...shell,
      "POST /projects/checkout/segments": async (request) => {
        sent = await request.json();
        return { status: 201, body: segment("beta", "Beta testers") };
      },
      "GET /projects/checkout/segments/beta": {
        status: 200,
        body: segment("beta", "Beta testers"),
      },
      "GET /projects/checkout/segments/beta/usages": { status: 200, body: { items: [] } },
    });
    const { router } = await renderRoute("/projects/checkout/segments/-/new");
    const user = userEvent.setup();

    const dialog = await screen.findByRole("dialog", { name: "New segment" });
    expect(router.state.location.pathname).toBe("/projects/checkout/segments");
    await user.type(within(dialog).getByLabelText("Name"), "Beta testers");
    await user.type(within(dialog).getByLabelText("Key"), "beta");
    await user.click(within(dialog).getByRole("switch", { name: "Private" }));
    await user.click(within(dialog).getByRole("button", { name: "Create segment" }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/checkout/segments/beta/definition"),
    );
    expect(sent).toEqual({ key: "beta", name: "Beta testers", private: true, conditions: [] });
  });

  it("names what is missing before creating", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/segments?create=true");
    const user = userEvent.setup();

    const dialog = await screen.findByRole("dialog", { name: "New segment" });
    await user.click(within(dialog).getByRole("button", { name: "Create segment" }));
    expect(within(dialog).getByLabelText("Key")).toHaveAccessibleDescription(/./);
  });
});

describe("a segment's page", () => {
  it("opens on its definition, with the facts in its header", async () => {
    fakeServer({
      ...shell,
      "GET /projects/checkout/segments/vip/usages": {
        status: 200,
        body: {
          items: [
            { kind: "flag", key: "checkout-flow", environment: "development" },
            { kind: "flag", key: "checkout-flow", environment: "production" },
            { kind: "flag", key: "search", environment: "development" },
          ],
        },
      },
      "GET /projects/checkout/audit": {
        status: 200,
        body: { items: [entry({})], next_cursor: null },
      },
    });
    const { router } = await renderRoute("/projects/checkout/segments/vip");

    expect(await screen.findByRole("heading", { level: 1, name: "VIP" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/projects/checkout/segments/vip/definition");
    expect(await screen.findByText("Used by 2 flags")).toBeVisible();
    expect(screen.getByText("1 condition")).toBeVisible();
    expect(await screen.findByText(/by Mira Kovač/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Definition" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("says up front that a protected environment's use makes a change to the conditions a proposal", async () => {
    fakeServer({
      ...shell,
      "GET /projects/checkout/segments/vip/usages": {
        status: 200,
        body: { items: [{ kind: "flag", key: "checkout-flow", environment: "production" }] },
      },
    });
    await renderRoute("/projects/checkout/segments/vip/definition");
    const user = userEvent.setup();

    const banner = await screen.findByRole("region", {
      name: "A segment is the same in every environment",
    });
    expect(banner).toHaveTextContent("Rules in Production use it");

    const name = screen.getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Very important");
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(within(bar).getByRole("button", { name: "Save" })).toBeVisible();

    await user.click(screen.getByRole("switch", { name: "Private" }));
    await user.click(within(bar).getByRole("button", { name: "Propose changes" }));
    expect(await screen.findByRole("dialog", { name: "Propose the change" })).toBeVisible();
  });

  it("shows no banner while no protected environment uses it", async () => {
    fakeServer({
      ...shell,
      "GET /projects/checkout/segments/vip/usages": {
        status: 200,
        body: { items: [{ kind: "flag", key: "checkout-flow", environment: "development" }] },
      },
    });
    await renderRoute("/projects/checkout/segments/vip/definition");

    expect(await screen.findByLabelText("Name")).toHaveValue("VIP");
    expect(screen.getByText(/A context is in the segment if/)).toBeVisible();
    expect(screen.queryByText("A segment is the same in every environment")).toBeNull();
  });

  it("lists the rules, by flag and environment, that use it", async () => {
    const rule = (n: number, position: number, description = "") => ({
      id: `0192a000-0000-7000-8000-00000000090${n}`,
      position,
      description,
    });
    fakeServer({
      ...shell,
      "GET /projects/checkout/segments/vip/usages": {
        status: 200,
        body: {
          items: [
            { kind: "flag", key: "checkout-flow", environment: "development", rule: rule(1, 1) },
            {
              kind: "flag",
              key: "checkout-flow",
              environment: "production",
              rule: rule(2, 2, "Beta testers on recent apps"),
            },
            { kind: "flag", key: "checkout-flow", environment: "production", rule: rule(3, 3) },
            { kind: "flag", key: "search", environment: "development", rule: rule(4, 1) },
          ],
        },
      },
    });
    await renderRoute("/projects/checkout/segments/vip/used-by");

    await screen.findByRole("link", { name: "search" });
    expect(screen.getByRole("columnheader", { name: "Rule" })).toBeVisible();
    expect(
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.textContent),
    ).toEqual([
      "checkout-flowDevelopmentRule 1",
      "checkout-flowProductionRule 2, Beta testers on recent apps",
      "checkout-flowProductionRule 3",
      "searchDevelopmentRule 1",
    ]);
    expect(screen.getByRole("link", { name: "search" })).toHaveAttribute(
      "href",
      "/projects/checkout/flags/search/targeting?environment=development",
    );
    expect(screen.getByText("4 rules in 2 flags")).toBeVisible();
  });

  it("says when no flag uses it", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/segments/vip/used-by");

    expect(await screen.findByText("No flag's rules use this segment.")).toBeVisible();
  });

  it("opens a history entry in place to what it changed", async () => {
    const renamed = { ...vip, name: "Very important" };
    fakeServer({
      ...shell,
      "GET /projects/checkout/audit": {
        status: 200,
        body: { items: [entry({ before: vip, after: renamed })], next_cursor: null },
      },
    });
    await renderRoute("/projects/checkout/segments/vip/history");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /^Changes of/ }));
    expect(screen.getByRole("list", { name: "Changes to the segment" })).toHaveTextContent(
      "Very important",
    );
    expect(screen.getAllByText("Every environment")[0]).toBeVisible();
  });

  it("clones it through the create dialog, with its conditions", async () => {
    let sent: unknown;
    const copy = segment("vip_copy", "VIP (copy)");
    fakeServer({
      ...shell,
      "POST /projects/checkout/segments": async (request) => {
        sent = await request.json();
        return { status: 201, body: copy };
      },
      "GET /projects/checkout/segments/vip_copy": { status: 200, body: copy },
      "GET /projects/checkout/segments/vip_copy/usages": { status: 200, body: { items: [] } },
    });
    const { router } = await renderRoute("/projects/checkout/segments/vip/used-by");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Clone" }));
    const dialog = await screen.findByRole("dialog", { name: "Clone vip" });
    expect(within(dialog).getByLabelText("Key")).toHaveValue("vip_copy");
    expect(within(dialog).getByLabelText("Name")).toHaveValue("VIP (copy)");
    await user.click(within(dialog).getByRole("button", { name: "Create segment" }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/projects/checkout/segments/vip_copy/definition",
      ),
    );
    expect(sent).toEqual({
      key: "vip_copy",
      name: "VIP (copy)",
      description: "Customers who spend the most.",
      private: true,
      conditions: [inEurope],
    });

    // The clone was opened on the segment's page, so Back returns to it.
    router.history.back();
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/checkout/segments/vip/used-by"),
    );
  });

  it("names who saved the name when the proposal that followed was refused", async () => {
    let renamed = false;
    fakeServer({
      ...shell,
      "GET /projects/checkout/segments/vip/usages": {
        status: 200,
        body: { items: [{ kind: "flag", key: "checkout-flow", environment: "production" }] },
      },
      "GET /projects/checkout/audit": () => ({
        status: 200,
        body: {
          items: [
            renamed
              ? entry({ actor: { kind: "member", id: "m2", name: "Ivo Petrov", member_id: null } })
              : entry({}),
          ],
          next_cursor: null,
        },
      }),
      "PATCH /projects/checkout/segments/vip": () => {
        renamed = true;
        return { status: 200, body: { ...vip, name: "Very important", version: 2 } };
      },
      "POST /projects/checkout/change-requests": problem(409, "conflict"),
    });
    await renderRoute("/projects/checkout/segments/vip/definition");
    const user = userEvent.setup();

    expect(await screen.findByText(/by Mira Kovač/)).toBeVisible();
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Very important");
    await user.click(screen.getByRole("switch", { name: "Private" }));
    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    await user.click(within(bar).getByRole("button", { name: "Propose changes" }));
    const dialog = await screen.findByRole("dialog", { name: "Propose the change" });
    await user.type(within(dialog).getByLabelText("Title"), "Make it public");
    await user.click(within(dialog).getByRole("button", { name: "Propose" }));

    expect(await screen.findByText(/by Ivo Petrov/)).toBeVisible();
  });
});
