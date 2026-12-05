import type { WebhookDelivery } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { fakeServer } from "@/test/fake-server";
import { renderWithProviders } from "@/test/render";
import type { DeliverySearch, WebhookScope } from "@/lib/webhooks";

import { WebhookDeliveries } from "./webhook-deliveries";

const webhook = "0192a000-0000-7000-8000-000000000001";
const log = `/projects/checkout/webhooks/${webhook}/deliveries`;

const succeeded: WebhookDelivery = {
  id: "0192a000-0000-7000-8000-0000000000a1",
  event_id: "0192a000-0000-7000-8000-0000000000e1",
  event_type: "flag.kill_switch",
  status: "succeeded",
  attempts: [
    {
      n: 1,
      at: "2026-10-26T09:00:01Z",
      status_code: 200,
      latency_ms: 42,
      response_snippet: "received",
      error: null,
    },
  ],
  next_attempt_at: null,
  created_at: "2026-10-26T09:00:00Z",
};
const retrying: WebhookDelivery = {
  id: "0192a000-0000-7000-8000-0000000000a2",
  event_id: "0192a000-0000-7000-8000-0000000000e2",
  event_type: "ping",
  status: "pending",
  attempts: [
    {
      n: 1,
      at: "2026-10-26T09:05:01Z",
      status_code: null,
      latency_ms: 3,
      response_snippet: null,
      error: "connection refused",
    },
  ],
  next_attempt_at: "2026-10-26T09:05:11Z",
  created_at: "2026-10-26T09:05:00Z",
};

const catalogue = { items: [{ type: "flag.kill_switch", description: "The kill switch." }] };

function renderLog(search: DeliverySearch = {}, scope: WebhookScope = { project: "checkout" }) {
  const onSearch = vi.fn();
  renderWithProviders(
    <WebhookDeliveries scope={scope} webhook={webhook} search={search} onSearch={onSearch} />,
  );
  return onSearch;
}

describe("a webhook's delivery log", () => {
  it("lists each delivery with where it stands and what the receiver answered", async () => {
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [retrying, succeeded], next_cursor: null } },
    });
    renderLog();

    const ping = await screen.findByRole("row", { name: /ping/ });
    expect(ping).toHaveTextContent("Pending");
    expect(ping).toHaveTextContent("No response");
    const kill = screen.getByRole("row", { name: /flag\.kill_switch/ });
    expect(kill).toHaveTextContent("Succeeded");
    expect(kill).toHaveTextContent("200");
  });

  it("asks the server for the filters in the address", async () => {
    const server = fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [], next_cursor: null } },
    });
    renderLog({ status: ["failed", "exhausted"], event_type: ["ping"], queued: "24h" });

    expect(await screen.findByText("No delivery matches the filters.")).toBeInTheDocument();
    const asked = new URL(server.requests.find((r) => r.url.includes("/deliveries"))!.url);
    expect(asked.searchParams.getAll("status")).toEqual(["failed", "exhausted"]);
    expect(asked.searchParams.getAll("event_type")).toEqual(["ping"]);
    const from = Date.parse(asked.searchParams.get("from")!);
    expect(Date.now() - from).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000);
    expect(Date.now() - from).toBeLessThan(25 * 60 * 60 * 1000);
    expect(asked.searchParams.has("to")).toBe(false);
  });

  it("puts a chosen filter in the address", async () => {
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [succeeded], next_cursor: null } },
    });
    const onSearch = renderLog();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Status" }));
    await user.click(await screen.findByRole("checkbox", { name: "Failed" }));
    expect(onSearch).toHaveBeenCalledWith({ status: ["failed"] });
  });

  it("adds a value to a facet already set, and drops a facet emptied", async () => {
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [], next_cursor: null } },
    });
    const onSearch = renderLog({ event_type: ["ping"], status: ["failed"] });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /^Event type/ }));
    await user.click(await screen.findByRole("checkbox", { name: "flag.kill_switch" }));
    expect(onSearch).toHaveBeenLastCalledWith({
      status: ["failed"],
      event_type: ["flag.kill_switch", "ping"],
    });
    await user.click(screen.getByRole("checkbox", { name: "ping" }));
    expect(onSearch).toHaveBeenLastCalledWith({ status: ["failed"] });
  });

  it("narrows the log to when deliveries were queued, by a preset or by days", async () => {
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [], next_cursor: null } },
    });
    const onSearch = renderLog({ queued: "custom", from: "2026-10-01" });
    const user = userEvent.setup();

    expect(await screen.findByLabelText("From")).toHaveValue("2026-10-01");
    await user.click(screen.getByRole("button", { name: /^Queued/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Last 7 days" }));
    // A preset drops the days of custom dates.
    expect(onSearch).toHaveBeenLastCalledWith({ queued: "7d", from: undefined, to: undefined });
  });

  it("resets every filter at once", async () => {
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [], next_cursor: null } },
    });
    const onSearch = renderLog({ status: ["failed"], queued: "30d" });
    await userEvent.click(await screen.findByRole("button", { name: "Reset" }));
    expect(onSearch).toHaveBeenLastCalledWith({});
  });

  it("opens every attempt of a delivery beside the log", async () => {
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [retrying], next_cursor: null } },
      [`GET ${log}/${retrying.id}`]: { status: 200, body: retrying },
    });
    renderLog({ delivery: retrying.id });

    const sheet = await screen.findByRole("dialog", { name: "ping" });
    expect(sheet).toHaveTextContent(retrying.event_id);
    const attempt = within(sheet).getByRole("listitem", { name: "Attempt 1" });
    expect(attempt).toHaveTextContent("No response");
    expect(attempt).toHaveTextContent("connection refused");
  });

  it("shows the body sent, formatted, and copies it", async () => {
    const payload = { id: retrying.event_id, type: "ping", project: { key: "checkout" } };
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [retrying], next_cursor: null } },
      [`GET ${log}/${retrying.id}`]: { status: 200, body: { ...retrying, payload } },
    });
    renderLog({ delivery: retrying.id });
    // The clipboard the user-event session installs.
    const user = userEvent.setup();

    const sheet = await screen.findByRole("dialog", { name: "ping" });
    const body = await within(sheet).findByLabelText("Payload");
    const formatted = JSON.stringify(payload, null, 2);
    expect(body.textContent).toBe(formatted);
    await user.click(within(sheet).getByRole("button", { name: "Copy payload" }));
    expect(await navigator.clipboard.readText()).toBe(formatted);
  });

  it("keeps the log's row, which the log refreshes, and takes only the body from the read alone", async () => {
    const payload = { id: retrying.event_id, type: "ping" };
    const delivered: WebhookDelivery = {
      ...retrying,
      status: "succeeded",
      next_attempt_at: null,
      attempts: [
        ...retrying.attempts,
        {
          n: 2,
          at: "2026-10-26T09:05:11Z",
          status_code: 200,
          latency_ms: 40,
          response_snippet: "received",
          error: null,
        },
      ],
    };
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [delivered], next_cursor: null } },
      // A read alone that predates the log's latest refresh.
      [`GET ${log}/${retrying.id}`]: { status: 200, body: { ...retrying, payload } },
    });
    renderLog({ delivery: retrying.id });

    const sheet = await screen.findByRole("dialog", { name: "ping" });
    const body = await within(sheet).findByLabelText("Payload");
    expect(body.textContent).toBe(JSON.stringify(payload, null, 2));
    expect(within(sheet).getByRole("listitem", { name: "Attempt 2" })).toBeInTheDocument();
    expect(sheet).toHaveTextContent("Succeeded");
    expect(sheet).not.toHaveTextContent("Pending");
  });

  it("shows the log's row while the body is read, and says when it cannot be", async () => {
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [retrying], next_cursor: null } },
      [`GET ${log}/${retrying.id}`]: {
        status: 500,
        body: {
          type: "about:blank",
          title: "Internal Server Error",
          status: 500,
          code: "internal",
        },
      },
    });
    renderLog({ delivery: retrying.id });

    const sheet = await screen.findByRole("dialog", { name: "ping" });
    expect(within(sheet).getByRole("listitem", { name: "Attempt 1" })).toBeInTheDocument();
    expect(await within(sheet).findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Copy payload" })).not.toBeInTheDocument();
  });

  it("reads a delivery the log no longer lists by its identifier", async () => {
    fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [], next_cursor: null } },
      [`GET ${log}/${succeeded.id}`]: { status: 200, body: succeeded },
    });
    renderLog({ delivery: succeeded.id });

    const sheet = await screen.findByRole("dialog", { name: "flag.kill_switch" });
    expect(within(sheet).getByText("received")).toBeInTheDocument();
  });

  it("sends a delivery's event again", async () => {
    const server = fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: { status: 200, body: { items: [succeeded], next_cursor: null } },
      [`POST ${log}/${succeeded.id}/redeliver`]: {
        status: 202,
        body: { ...succeeded, id: "0192a000-0000-7000-8000-0000000000a3", status: "pending" },
      },
    });
    renderLog();
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Redeliver the flag.kill_switch delivery" }),
    );
    await waitFor(() =>
      expect(server.requests.some((r) => r.url.endsWith("/redeliver"))).toBe(true),
    );
  });

  it("loads the next page when the server has one", async () => {
    const server = fakeServer({
      "GET /webhook-event-types": { status: 200, body: catalogue },
      [`GET ${log}`]: (request) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        return cursor
          ? { status: 200, body: { items: [succeeded], next_cursor: null } }
          : { status: 200, body: { items: [retrying], next_cursor: "c2" } };
      },
    });
    renderLog();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Load older deliveries" }));
    expect(await screen.findByRole("row", { name: /flag\.kill_switch/ })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /ping/ })).toBeInTheDocument();
    expect(server.requests.some((r) => new URL(r.url).searchParams.get("cursor") === "c2")).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Load older deliveries" })).toBeNull();
  });

  it("asks for an older page from the instant its first page reached back from", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-26T12:00:00Z"));
      const server = fakeServer({
        "GET /webhook-event-types": { status: 200, body: catalogue },
        [`GET ${log}`]: (request) =>
          new URL(request.url).searchParams.get("cursor")
            ? { status: 200, body: { items: [succeeded], next_cursor: null } }
            : { status: 200, body: { items: [retrying], next_cursor: "c2" } },
      });
      renderLog({ queued: "24h" });
      const user = userEvent.setup();

      const older = await screen.findByRole("button", { name: "Load older deliveries" });
      vi.setSystemTime(new Date("2026-10-26T12:10:00Z"));
      await user.click(older);
      await screen.findByRole("row", { name: /flag\.kill_switch/ });
      const asked = server.requests
        .map((r) => new URL(r.url))
        .filter((url) => url.pathname.endsWith("/deliveries"));
      const first = asked.find((url) => !url.searchParams.has("cursor"))!;
      const next = asked.find((url) => url.searchParams.get("cursor") === "c2")!;
      expect(first.searchParams.get("from")).toBe("2026-10-25T12:00:00.000Z");
      expect(next.searchParams.get("from")).toBe(first.searchParams.get("from"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers an instance subscription only the event types it is sent", async () => {
    const server = fakeServer({
      [`GET /webhooks/${webhook}/deliveries`]: {
        status: 200,
        body: { items: [], next_cursor: null },
      },
    });
    renderLog({}, "instance");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /^Event type/ }));
    expect(await screen.findByRole("checkbox", { name: "audit.entry" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "ping" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "flag.kill_switch" })).toBeNull();
    expect(server.requests.some((r) => r.url.includes("/webhook-event-types"))).toBe(false);
  });
});
