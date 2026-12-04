import type { Project, Webhook } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { activateForTests, renderRoute, signedInClient } from "@/test/render";
import { clickhouseSink } from "@/test/sinks";
import { meQuery } from "@/lib/queries";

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

const webhook: Webhook = {
  id: "0192a000-0000-7000-8000-000000000001",
  name: "Release bot",
  url: "https://hooks.example.com/flagnetic",
  events: ["flag.kill_switch"],
  environments: [],
  enabled: true,
  disabled_reason: null,
  created_by: null,
  last_success_at: null,
  consecutive_failures: 0,
  previous_secret_expires_at: null,
  created_at: "2026-10-25T10:00:00Z",
  updated_at: "2026-10-25T10:00:00Z",
  version: 1,
};

const hook = `/projects/checkout/webhooks/${webhook.id}`;
const sink = `/projects/checkout/sinks/${clickhouseSink.id}`;

/** What every page under the project reads, for a member who manages webhooks and sinks. */
const shell = {
  "GET /projects/checkout": { status: 200, body: project },
  "GET /projects/checkout/me": {
    status: 200,
    body: { grants: [], permissions: ["webhook.manage", "sink.manage"] },
  },
  "GET /roles": { status: 200, body: { items: [] } },
  "GET /projects/checkout/environments": { status: 200, body: { items: [] } },
  "GET /projects/checkout/change-requests": problem(404, "not_found"),
  "GET /projects/checkout/webhooks": { status: 200, body: { items: [webhook] } },
  "GET /projects/checkout/sinks": { status: 200, body: { items: [clickhouseSink] } },
  "GET /webhook-event-types": { status: 200, body: { items: [] } },
  [`GET ${hook}`]: { status: 200, body: webhook },
  [`GET ${hook}/deliveries`]: { status: 200, body: { items: [], next_cursor: null } },
  [`GET ${sink}`]: { status: 200, body: clickhouseSink },
  [`GET ${sink}/gaps`]: { status: 200, body: { items: [] } },
};

describe("a webhook's addresses", () => {
  it("open the settings from the bare address", async () => {
    fakeServer(shell);
    const { router } = await renderRoute(hook);
    await waitFor(() => expect(router.state.location.pathname).toBe(`${hook}/settings`));
    expect(await screen.findByRole("heading", { name: "Release bot", level: 1 })).toBeVisible();
    expect(await screen.findByRole("heading", { name: "Subscription" })).toBeVisible();
  });

  it("open the delivery log from an address of the time it was a tab, keeping its filters", async () => {
    const server = fakeServer(shell);
    const { router } = await renderRoute(`${hook}?tab=deliveries&status=failed&from=2026-10-01`);

    await waitFor(() => expect(router.state.location.pathname).toBe(`${hook}/deliveries`));
    expect(router.state.matches.at(-1)?.search).toEqual({
      status: ["failed"],
      queued: "custom",
      from: "2026-10-01",
    });
    const filters = await screen.findByRole("search", { name: "Filter the deliveries" });
    expect(within(filters).getByLabelText("From")).toHaveValue("2026-10-01");
    await waitFor(() =>
      expect(server.requests.some((r) => r.url.includes("/deliveries?"))).toBe(true),
    );
    const asked = new URL(server.requests.find((r) => r.url.includes("/deliveries?"))!.url);
    expect(asked.searchParams.getAll("status")).toEqual(["failed"]);
  });

  it("keep several values of a facet in the address as the parameter repeated", async () => {
    fakeServer(shell);
    const { router } = await renderRoute(
      `${hook}/deliveries?event_type=ping&event_type=flag.kill_switch`,
    );
    await screen.findByRole("search", { name: "Filter the deliveries" });
    expect(router.state.matches.at(-1)?.search).toEqual({
      event_type: ["ping", "flag.kill_switch"],
    });
    expect(screen.getByRole("button", { name: /Event type/ })).toHaveTextContent("2 selected");
  });
});

describe("an instance webhook's addresses", () => {
  it("open the delivery log from an address of the time it was a tab", async () => {
    const client = signedInClient();
    const me = client.getQueryData(meQuery.queryKey)!;
    client.setQueryData(meQuery.queryKey, {
      ...me,
      member: { ...me.member!, instance_admin: true },
    });
    const base = `/admin/webhooks/${webhook.id}`;
    fakeServer({
      "GET /webhooks": { status: 200, body: { items: [webhook] } },
      [`GET /webhooks/${webhook.id}`]: { status: 200, body: webhook },
      [`GET /webhooks/${webhook.id}/deliveries`]: {
        status: 200,
        body: { items: [], next_cursor: null },
      },
      "GET /webhook-event-types": { status: 200, body: { items: [] } },
    });
    const { router } = await renderRoute(`${base}?tab=deliveries`, client);
    await waitFor(() => expect(router.state.location.pathname).toBe(`${base}/deliveries`));
    expect(await screen.findByRole("heading", { name: "Release bot", level: 1 })).toBeVisible();
  });
});

describe("a sink's addresses", () => {
  it("open the settings from the bare address", async () => {
    fakeServer(shell);
    const { router } = await renderRoute(sink);
    await waitFor(() => expect(router.state.location.pathname).toBe(`${sink}/settings`));
    expect(await screen.findByRole("heading", { name: "Health" })).toBeVisible();
  });

  it("open the tab an address of the time tabs were a search parameter names", async () => {
    fakeServer(shell);
    const { router } = await renderRoute(`${sink}?tab=gaps`);
    await waitFor(() => expect(router.state.location.pathname).toBe(`${sink}/gaps`));
  });

  it("open the list with the create dialog from the address of the old create page", async () => {
    fakeServer(shell);
    const { router } = await renderRoute("/projects/checkout/sinks/new");
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/checkout/sinks"));
    expect(router.state.location.search).toEqual({ create: true });
    expect(await screen.findByRole("dialog", { name: "New sink" })).toBeVisible();
  });
});
