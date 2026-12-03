import type { Sink } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { renderWithRouter } from "@/test/render";
import { clickhouseSink, webhookSink } from "@/test/sinks";

import { SinkList } from "./sink-list";

const list = "/projects/checkout/sinks";

const running: Sink = {
  ...webhookSink,
  enabled: true,
  health: "lagging",
  at_risk: true,
  lag_seconds: 7_500,
  streams: [
    { event_kind: "exposure", last_delivered_at: "2026-11-02T10:00:00Z", last_failure: null },
  ],
};

function renderList(creating = false, onCreatingChange: (creating: boolean) => void = () => {}) {
  return renderWithRouter(() => (
    <SinkList project="checkout" creating={creating} onCreatingChange={onCreatingChange} />
  ));
}

async function openActions(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole("button", { name: `Actions for ${name}` }));
}

describe("the project's sinks", () => {
  it("list each sink with its kind, health, last delivery, lag and risk", async () => {
    fakeServer({ [`GET ${list}`]: { status: 200, body: { items: [clickhouseSink, running] } } });
    await renderList();

    const warehouse = await screen.findByRole("row", { name: /Warehouse/ });
    expect(warehouse).toHaveTextContent("ClickHouse");
    expect(warehouse).toHaveTextContent("Disabled");
    expect(warehouse).toHaveTextContent("Never");

    const pipeline = screen.getByRole("row", { name: /Pipeline/ });
    expect(pipeline).toHaveTextContent("Webhook");
    expect(pipeline).toHaveTextContent("Yes");
    expect(pipeline).toHaveTextContent("Lagging");
    expect(pipeline).toHaveTextContent("2 hours");
    expect(pipeline).toHaveTextContent("At risk");
    expect(within(pipeline).getByRole("link", { name: "Pipeline" })).toBeInTheDocument();
  });

  it("offer the first sink when there is none, which opens the create dialog", async () => {
    fakeServer({ [`GET ${list}`]: { status: 200, body: { items: [] } } });
    const onCreatingChange = vi.fn();
    await renderList(false, onCreatingChange);
    expect(await screen.findByText("No sink yet.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New sink" }));
    expect(onCreatingChange).toHaveBeenCalledWith(true);
  });

  it("name the sinks that need attention over the list", async () => {
    fakeServer({ [`GET ${list}`]: { status: 200, body: { items: [clickhouseSink, running] } } });
    await renderList();
    const banner = (await screen.findByText("1 sink needs your attention")).closest("section")!;
    expect(banner).toHaveAttribute("role", "status");
    expect(within(banner).getByRole("link", { name: "Open Pipeline" })).toBeInTheDocument();
  });

  it("create a sink in a wide dialog and open its page", async () => {
    const created = { ...clickhouseSink, id: "0192a000-0000-7000-8000-0000000000d1" };
    const server = fakeServer({
      [`GET ${list}`]: { status: 200, body: { items: [] } },
      "GET /projects/checkout/environments": { status: 200, body: { items: [] } },
      [`POST ${list}`]: { status: 201, body: created },
    });
    const { router } = await renderList(true);
    const user = userEvent.setup();

    const dialog = await screen.findByRole("dialog", { name: "New sink" });
    expect(within(dialog).getByRole("radio", { name: /ClickHouse/ })).toBeChecked();
    expect(within(dialog).getByRole("region", { name: "Connection" })).toBeInTheDocument();
    expect(within(dialog).getByRole("region", { name: "What to export" })).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Name"), "Warehouse");
    await user.type(
      within(dialog).getByRole("textbox", { name: "URL" }),
      "https://clickhouse.example.com:8443",
    );
    await user.type(within(dialog).getByLabelText("Database"), "analytics");
    await user.type(within(dialog).getByLabelText("Username"), "writer");
    await user.type(within(dialog).getByLabelText("Password"), "secret");
    await user.click(within(dialog).getByRole("button", { name: "Create sink" }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/projects/checkout/sinks/${created.id}`),
    );
    expect(server.requests.some((r) => r.method === "POST")).toBe(true);
  });

  it("delete a sink after confirming, naming the version it read", async () => {
    let items = [clickhouseSink];
    const server = fakeServer({
      [`GET ${list}`]: () => ({ status: 200, body: { items } }),
      [`DELETE ${list}/${clickhouseSink.id}`]: () => {
        items = [];
        return { status: 204 };
      },
    });
    await renderList();
    const user = userEvent.setup();

    await openActions(user, "Warehouse");
    await user.click(screen.getByRole("menuitem", { name: "Delete Warehouse" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Warehouse" });
    await user.click(within(dialog).getByRole("button", { name: "Delete sink" }));

    expect(await screen.findByText("No sink yet.")).toBeInTheDocument();
    const request = server.requests.find((r) => r.method === "DELETE")!;
    expect(request.headers.get("If-Match")).toBe('"1"');
  });

  it("explain a refused deletion in the dialog", async () => {
    fakeServer({
      [`GET ${list}`]: { status: 200, body: { items: [clickhouseSink] } },
      [`DELETE ${list}/${clickhouseSink.id}`]: problem(403, "forbidden", {
        permission: "sink.manage",
      }),
    });
    await renderList();
    const user = userEvent.setup();

    await openActions(user, "Warehouse");
    await user.click(screen.getByRole("menuitem", { name: "Delete Warehouse" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Warehouse" });
    await user.click(within(dialog).getByRole("button", { name: "Delete sink" }));
    await waitFor(() => expect(within(dialog).getByRole("alert")).toBeInTheDocument());
    expect(within(dialog).getByRole("alert")).toHaveTextContent("manage sinks");
  });
});
