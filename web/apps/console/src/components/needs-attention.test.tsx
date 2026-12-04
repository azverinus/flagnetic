import type { ProjectSummary } from "@flagnetic/api";
import type { QueryClient } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { AccessProvider } from "@/components/access-provider";
import { NeedsAttention } from "@/components/needs-attention";
import type { Permission } from "@/lib/access-names";
import { fakeServer, problem } from "@/test/fake-server";
import { clickhouseSink } from "@/test/sinks";
import { activateForTests, renderWithRouter } from "@/test/render";

beforeEach(() => activateForTests("en"));

const role = {
  name: "owner",
  permissions: ["project.read", "change_request.approve", "sink.manage", "webhook.manage"],
};

const webhook = {
  id: "0192a000-0000-7000-8000-0000000000d1",
  name: "Pager",
  url: "https://receiver.example/hook",
  events: ["*"],
  environments: [],
  enabled: false,
  disabled_reason: "persistent_failure",
  created_by: null,
  last_success_at: null,
  consecutive_failures: 12,
  previous_secret_expires_at: null,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-01T10:00:00Z",
  version: 1,
};

const experiment = (key: string) => ({ key });

/** The project summary with these figures and nothing else to say. */
function summaryOf(figures: { stale?: number; awaiting?: number } = {}): ProjectSummary {
  return {
    flags: { total: 4, temporary: 2, stale: figures.stale ?? 0, archived: 0 },
    experiments: { draft: 0, running: 1, stopped: 0, archived: 0 },
    segments: 0,
    change_requests_awaiting_me: figures.awaiting ?? 0,
    sdks_seen_24h: { server: 0, client: 0 },
    environments: [],
  };
}

/** A caller holding these permissions, with answers for every list the card reads. */
function server(permissions: Permission[], answers: Record<string, unknown> = {}) {
  return fakeServer({
    "GET /roles": { status: 200, body: { items: [role] } },
    "GET /projects/checkout/me": { status: 200, body: { grants: [], permissions } },
    "GET /projects/checkout/experiments": {
      status: 200,
      body: { items: [experiment("ranking")], next_cursor: null },
    },
    "GET /projects/checkout/sinks": {
      status: 200,
      body: { items: [{ ...clickhouseSink, at_risk: true }] },
    },
    "GET /projects/checkout/webhooks": { status: 200, body: { items: [webhook] } },
    ...(answers as Record<string, never>),
  });
}

const all: Permission[] = [
  "project.read",
  "change_request.approve",
  "sink.manage",
  "webhook.manage",
];

const waiting = summaryOf({ stale: 1, awaiting: 2 });

const render = (summary: ProjectSummary | undefined) =>
  renderWithRouter(() => (
    <AccessProvider project="checkout">
      <NeedsAttention project="checkout" summary={summary} />
    </AccessProvider>
  ));

describe("the overview's needs attention card", () => {
  it("lists a row for each thing waiting, linking to its screen", async () => {
    server(all);
    await render(waiting);

    const list = await screen.findByRole("list", { name: "Needs attention" });
    expect(
      await screen.findByRole("link", { name: /2 change requests await your decision/ }),
    ).toHaveAttribute("href", "/projects/checkout/change-requests?tab=awaiting");
    expect(screen.getByRole("link", { name: /1 stale flag/ })).toHaveAttribute(
      "href",
      "/projects/checkout/flags?view=stale",
    );
    expect(
      await screen.findByRole("link", { name: /1 experiment is running past its expected end/ }),
    ).toHaveAttribute("href", "/projects/checkout/experiments?past_expected_end=true");
    expect(await screen.findByRole("link", { name: /1 sink needs attention/ })).toHaveAttribute(
      "href",
      "/projects/checkout/sinks",
    );
    expect(await screen.findByRole("link", { name: /1 webhook disabled/ })).toHaveAttribute(
      "href",
      "/projects/checkout/webhooks",
    );
    expect(list.querySelectorAll("li")).toHaveLength(5);
  });

  it("asks only for the experiments running past their expected end", async () => {
    const { requests } = server(["project.read"]);
    await render(waiting);

    await screen.findByRole("link", { name: /experiment is running/ });
    const listed = requests.find((request) =>
      new URL(request.url).pathname.endsWith("/experiments"),
    )!;
    expect(new URL(listed.url).searchParams.get("past_expected_end")).toBe("true");
  });

  it("omits the rows of what the member may not read, and never asks for them", async () => {
    const { requests } = server(["project.read"]);
    await render(summaryOf({ stale: 1 }));

    expect(await screen.findByRole("link", { name: /1 stale flag/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /change request/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /sink/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /webhook/ })).toBeNull();
    const paths = requests.map((request) => new URL(request.url).pathname);
    expect(paths).not.toContain("/api/v1/projects/checkout/sinks");
    expect(paths).not.toContain("/api/v1/projects/checkout/webhooks");
  });

  it("omits a row with nothing to say, and the card when no row is left", async () => {
    server(all, {
      "GET /projects/checkout/experiments": {
        status: 200,
        body: { items: [], next_cursor: null },
      },
      "GET /projects/checkout/sinks": { status: 200, body: { items: [clickhouseSink] } },
      "GET /projects/checkout/webhooks": {
        status: 200,
        body: { items: [{ ...webhook, enabled: true, disabled_reason: null }] },
      },
    });
    const { queryClient } = await render(summaryOf());

    await untilIdle(queryClient);
    expect(screen.queryByRole("list", { name: "Needs attention" })).toBeNull();
    expect(screen.queryByText("Needs attention")).toBeNull();
  });

  it("leaves out the summary's rows until the summary is read", async () => {
    server(all);
    await render(undefined);

    expect(await screen.findByRole("link", { name: /1 webhook disabled/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /stale flag/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /change request/ })).toBeNull();
  });

  it("says there are more when the overdue experiments run past a page", async () => {
    server(["project.read"], {
      "GET /projects/checkout/experiments": {
        status: 200,
        body: { items: [experiment("a"), experiment("b")], next_cursor: "next" },
      },
    });
    await render(waiting);

    expect(
      await screen.findByRole("link", { name: /2\+ experiments are running past/ }),
    ).toBeInTheDocument();
  });

  it("leaves out the row of a list that failed to read", async () => {
    server(all, { "GET /projects/checkout/sinks": problem(500, "internal") });
    await render(waiting);

    expect(await screen.findByRole("link", { name: /1 webhook disabled/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /sink/ })).toBeNull();
  });
});

/** Waits until every query of the client has settled. */
async function untilIdle(queryClient: QueryClient) {
  await waitFor(() => {
    expect(queryClient.isFetching()).toBe(0);
    expect(queryClient.getQueryCache().getAll().length).toBeGreaterThan(0);
  });
}
