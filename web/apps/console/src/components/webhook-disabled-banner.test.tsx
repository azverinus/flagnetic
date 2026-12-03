import type { Webhook } from "@flagnetic/api";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { fakeServer } from "@/test/fake-server";
import { renderWithRouter } from "@/test/render";

import { WebhookDisabledBanner } from "./webhook-disabled-banner";

const base: Webhook = {
  id: "0192a000-0000-7000-8000-000000000001",
  name: "Release bot",
  url: "https://hooks.example.com/flagnetic",
  events: ["*"],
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
const platformDisabled: Webhook = {
  ...base,
  enabled: false,
  disabled_reason: "persistent_failure",
  consecutive_failures: 25,
};
const memberDisabled: Webhook = {
  ...base,
  id: "0192a000-0000-7000-8000-000000000002",
  name: "Chat",
  enabled: false,
};

function serve(items: () => Webhook[]) {
  return fakeServer({
    "GET /projects/checkout/webhooks": () => ({ status: 200, body: { items: items() } }),
    [`POST /projects/checkout/webhooks/${base.id}/enable`]: () => {
      current = [{ ...base, version: 2 }, memberDisabled];
      return { status: 200, body: current[0] };
    },
  });
}

let current: Webhook[] = [];

async function renderBanner() {
  return renderWithRouter(() => <WebhookDisabledBanner scope={{ project: "checkout" }} />);
}

describe("the disabled webhooks banner", () => {
  it("names a subscription the platform disabled", async () => {
    current = [platformDisabled, memberDisabled];
    serve(() => current);
    await renderBanner();

    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent("1 webhook needs your attention");
    expect(banner).toHaveTextContent("The platform disabled 1 webhook");
    expect(screen.getByRole("link", { name: "Release bot" })).toBeInTheDocument();
    // A subscription a member disabled is not the platform's news.
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("goes once the subscription is enabled again", async () => {
    current = [platformDisabled];
    serve(() => current);
    await renderBanner();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Enable Release bot" }));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("says nothing when nothing was disabled by the platform", async () => {
    current = [base, memberDisabled];
    serve(() => current);
    await renderBanner();
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });
});
