import type { Webhook } from "@flagnetic/api";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { webhookQuery } from "@/lib/webhooks";
import { fakeServer, problem } from "@/test/fake-server";
import { renderWithRouter } from "@/test/render";

import { WebhookLayout, WebhookSettings } from "./webhook-detail";

const id = "0192a000-0000-7000-8000-000000000001";
const webhook: Webhook = {
  id,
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

const base = `/projects/checkout/webhooks/${id}`;
const common = {
  "GET /webhook-event-types": { status: 200, body: { items: [] } },
  "GET /projects/checkout/environments": { status: 200, body: { items: [] } },
  "GET /projects/checkout/audit": { status: 200, body: { items: [], next_cursor: null } },
};

/** The page with its Settings tab open, as its route renders them. */
function renderScreen() {
  return renderWithRouter(() => (
    <WebhookLayout scope={{ project: "checkout" }} webhook={id}>
      <WebhookSettings scope={{ project: "checkout" }} webhook={id} />
    </WebhookLayout>
  ));
}

describe("a webhook's screen", () => {
  it("shows the subscription, what it last did and its settings, with a tab for each part", async () => {
    fakeServer({
      ...common,
      [`GET ${base}`]: {
        status: 200,
        body: { ...webhook, consecutive_failures: 3, last_success_at: "2026-10-25T11:00:00Z" },
      },
    });
    await renderScreen();

    expect(await screen.findByRole("heading", { name: "Release bot", level: 1 })).toBeVisible();
    expect(screen.getByText("3 failures in a row")).toBeVisible();
    expect(screen.getByText("No previous secret")).toBeVisible();
    expect(screen.getByText(/^Last success/)).toBeVisible();
    expect(screen.getByLabelText("URL")).toHaveValue(webhook.url);
    const tabs = screen.getByRole("navigation", { name: "Webhook" });
    expect(within(tabs).getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      `${base}/settings`,
    );
    expect(within(tabs).getByRole("link", { name: "Deliveries" })).toHaveAttribute(
      "href",
      `${base}/deliveries`,
    );
  });

  it("disables an enabled subscription from its menu, on the version it read", async () => {
    let current: Webhook = webhook;
    const server = fakeServer({
      ...common,
      [`GET ${base}`]: () => ({ status: 200, body: current }),
      [`PATCH ${base}`]: () => {
        current = { ...webhook, enabled: false, version: 2 };
        return { status: 200, body: current };
      },
    });
    await renderScreen();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Disable" }));
    expect(await screen.findByRole("button", { name: "Enable" })).toBeEnabled();
    const patch = server.requests.find((request) => request.method === "PATCH")!;
    expect(await patch.json()).toEqual({ enabled: false });
    expect(patch.headers.get("If-Match")).toBe('"1"');
  });

  it("says the subscription is missing when the server has none", async () => {
    fakeServer({ ...common, [`GET ${base}`]: problem(404, "not_found") });
    await renderScreen();
    expect(await screen.findByRole("heading", { name: "Webhook not found" })).toBeVisible();
  });

  it("sends a test and moves to the delivery log", async () => {
    const server = fakeServer({
      ...common,
      [`GET ${base}`]: { status: 200, body: webhook },
      [`POST ${base}/test`]: {
        status: 202,
        body: {
          id: "0192a000-0000-7000-8000-0000000000a1",
          event_id: "0192a000-0000-7000-8000-0000000000e1",
          event_type: "ping",
          status: "pending",
          attempts: [],
          next_attempt_at: "2026-10-26T09:00:05Z",
          created_at: "2026-10-26T09:00:00Z",
        },
      },
    });
    const { router } = await renderScreen();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Send test" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`${base}/deliveries`));
    expect(server.requests.some((r) => r.url.endsWith("/test"))).toBe(true);
  });

  it("opens the list after deleting, without reading the deleted subscription again", async () => {
    const server = fakeServer({
      ...common,
      [`GET ${base}`]: { status: 200, body: webhook },
      [`DELETE ${base}`]: { status: 204 },
    });
    const { router } = await renderScreen();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const confirm = await screen.findByRole("dialog", { name: "Delete Release bot" });
    await user.click(within(confirm).getByRole("button", { name: "Delete webhook" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/checkout/webhooks"));
    expect(screen.queryByText("Webhook not found")).not.toBeInTheDocument();
    expect(server.requests.filter((r) => r.method === "GET" && r.url.endsWith(base))).toHaveLength(
      1,
    );
  });

  it("rotates the secret after confirming and shows the new one once", async () => {
    const secret = "n3w-s3cret-zz99";
    fakeServer({
      ...common,
      [`GET ${base}`]: { status: 200, body: webhook },
      [`POST ${base}/rotate-secret`]: {
        status: 200,
        body: {
          ...webhook,
          version: 2,
          previous_secret_expires_at: "2026-10-27T09:00:00Z",
          secret,
        },
      },
    });
    const { queryClient } = await renderScreen();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Rotate secret" }));
    const confirm = await screen.findByRole("dialog", { name: "Rotate the secret of Release bot" });
    await user.click(within(confirm).getByRole("button", { name: "Rotate secret" }));

    const reveal = await screen.findByRole("dialog", { name: "The webhook's signing secret" });
    expect(within(reveal).getByText(secret)).toBeInTheDocument();
    expect(reveal).toHaveTextContent("keeps signing beside this one for a day");
    await user.click(within(reveal).getByLabelText("I have stored it somewhere safe"));
    await user.click(within(reveal).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByText(secret)).not.toBeInTheDocument());
    // The value lives only where the screen showed it: not in the mutation
    // cache, and not in the subscription the screen keeps.
    await waitFor(() =>
      expect(
        JSON.stringify(
          queryClient
            .getMutationCache()
            .getAll()
            .map((m) => m.state),
        ),
      ).not.toContain(secret),
    );
    expect(
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toContain(secret);
  });

  async function rotate(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: "Rotate secret" }));
    const confirm = await screen.findByRole("dialog", { name: "Rotate the secret of Release bot" });
    await user.click(within(confirm).getByRole("button", { name: "Rotate secret" }));
    const reveal = await screen.findByRole("dialog", { name: "The webhook's signing secret" });
    await user.click(within(reveal).getByLabelText("I have stored it somewhere safe"));
    await user.click(within(reveal).getByRole("button", { name: "Close" }));
  }
  /** A subscription whose rotation makes version 2, which reads then answer too. */
  function afterRotation(changes: Partial<Webhook> = {}) {
    let current: Webhook = webhook;
    return {
      [`GET ${base}`]: () => ({ status: 200, body: current }),
      [`POST ${base}/rotate-secret`]: () => {
        current = { ...webhook, ...changes, version: 2 };
        return { status: 200, body: { ...current, secret: "n3w-s3cret-zz99" } };
      },
    };
  }

  it("keeps unsaved edits when a rotation makes a newer version, and offers the conflict", async () => {
    fakeServer({
      ...common,
      ...afterRotation(),
    });
    await renderScreen();
    const user = userEvent.setup();

    const url = await screen.findByLabelText("URL");
    await user.clear(url);
    await user.type(url, "https://hooks.example.com/edited");
    await rotate(user);

    expect(await screen.findByRole("alert")).toHaveTextContent("Someone saved a change");
    expect(screen.getByLabelText("URL")).toHaveValue("https://hooks.example.com/edited");
  });

  it("starts a clean form over from a newer version", async () => {
    fakeServer({
      ...common,
      ...afterRotation({ url: "https://hooks.example.com/moved" }),
    });
    await renderScreen();
    const user = userEvent.setup();

    expect(await screen.findByLabelText("URL")).toHaveValue(webhook.url);
    await rotate(user);

    await waitFor(() =>
      expect(screen.getByLabelText("URL")).toHaveValue("https://hooks.example.com/moved"),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps unsaved edits when a refetch brings a newer version, and offers the conflict", async () => {
    let current: Webhook = webhook;
    fakeServer({ ...common, [`GET ${base}`]: () => ({ status: 200, body: current }) });
    const { queryClient } = await renderScreen();
    const user = userEvent.setup();

    const url = await screen.findByLabelText("URL");
    await user.clear(url);
    await user.type(url, "https://hooks.example.com/edited");
    current = { ...webhook, name: "Renamed elsewhere", version: 2 };
    await act(() =>
      queryClient.refetchQueries({ queryKey: webhookQuery({ project: "checkout" }, id).queryKey }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Someone saved a change");
    expect(screen.getByLabelText("URL")).toHaveValue("https://hooks.example.com/edited");
  });

  it("keeps the form and its edits when a refetch fails after it held the subscription", async () => {
    let failing = false;
    fakeServer({
      ...common,
      [`GET ${base}`]: () => (failing ? problem(500, "internal") : { status: 200, body: webhook }),
    });
    const { queryClient } = await renderScreen();
    const user = userEvent.setup();

    const url = await screen.findByLabelText("URL");
    await user.clear(url);
    await user.type(url, "https://hooks.example.com/edited");
    failing = true;
    await act(() =>
      queryClient.refetchQueries({ queryKey: webhookQuery({ project: "checkout" }, id).queryKey }),
    );
    await waitFor(() =>
      expect(
        queryClient.getQueryState(webhookQuery({ project: "checkout" }, id).queryKey)?.status,
      ).toBe("error"),
    );
    // Let the page render what the failed read left.
    await act(async () => {});

    expect(screen.getByLabelText("URL")).toHaveValue("https://hooks.example.com/edited");
    expect(screen.getByRole("heading", { name: "Release bot", level: 1 })).toBeVisible();
  });

  it("offers to enable a subscription the platform disabled, and cannot send it a test", async () => {
    fakeServer({
      ...common,
      [`GET ${base}`]: {
        status: 200,
        body: { ...webhook, enabled: false, disabled_reason: "persistent_failure" },
      },
    });
    await renderScreen();

    expect(await screen.findByRole("button", { name: "Enable" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send test" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Disabled by the platform");
    expect(screen.getByRole("status")).toHaveTextContent("The platform disabled this webhook");
  });
});
