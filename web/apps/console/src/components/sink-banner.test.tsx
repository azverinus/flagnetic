import type { Sink } from "@flagnetic/api";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { fakeServer } from "@/test/fake-server";
import { renderWithRouter } from "@/test/render";
import { clickhouseSink, webhookSink } from "@/test/sinks";

import { SinkAttentionBanner, SinkAttentionMarker } from "./sink-banner";

function serve(sinks: Sink[]) {
  return fakeServer({
    "GET /projects/checkout/sinks": { status: 200, body: { items: sinks } },
  });
}

const renderBanner = () => renderWithRouter(() => <SinkAttentionBanner project="checkout" />);

describe("the sinks banner", () => {
  it("names each sink that is stopped, at risk or has a gap, and why, with a way to open it", async () => {
    serve([
      { ...webhookSink, health: "stopped", at_risk: true },
      { ...clickhouseSink, gaps: 2 },
      { ...clickhouseSink, id: "0192a000-0000-7000-8000-0000000000c9", name: "Fine" },
    ]);
    await renderBanner();

    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent("2 sinks need your attention");
    expect(screen.getByRole("link", { name: "Open Pipeline" })).toHaveAttribute(
      "href",
      `/projects/checkout/sinks/${webhookSink.id}`,
    );
    expect(banner).toHaveTextContent("stopped, at risk of losing events");
    expect(banner).toHaveTextContent("2 undismissed gaps");
    expect(screen.queryByRole("link", { name: "Open Fine" })).toBeNull();
  });

  it("says nothing while every sink is well", async () => {
    const server = serve([webhookSink]);
    await renderBanner();
    await waitFor(() =>
      expect(server.requests.some((request) => request.url.endsWith("/sinks"))).toBe(true),
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("the marker on the Sinks item", () => {
  it("shows while a sink needs attention, and not otherwise", async () => {
    serve([{ ...webhookSink, at_risk: true }]);
    const first = await renderWithRouter(() => <SinkAttentionMarker project="checkout" />);
    expect(await screen.findByText("1 sink needs your attention")).toBeInTheDocument();
    first.unmount();

    serve([webhookSink]);
    await renderWithRouter(() => <SinkAttentionMarker project="checkout" />);
    await waitFor(() => expect(screen.queryByText(/needs your attention/)).toBeNull());
  });
});
