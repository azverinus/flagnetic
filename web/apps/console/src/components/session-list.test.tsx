import type { Session } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { type FakeAnswer, fakeServer } from "@/test/fake-server";
import { renderWithProviders } from "@/test/render";

import { SessionList } from "./session-list";

const chrome =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const firefox = "Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0";

function session(id: string, userAgent: string, current: boolean): Session {
  return {
    id,
    method: "local",
    second_factor: null,
    client_ip: "127.0.0.1",
    user_agent: userAgent,
    created_at: "2026-10-21T10:00:00Z",
    authenticated_at: "2026-10-21T10:00:00Z",
    last_seen_at: "2026-10-21T11:00:00Z",
    expires_at: "2026-11-20T10:00:00Z",
    current,
  };
}

/** The auth providers the instance offers; the list names the sessions opened through them. */
const methods: FakeAnswer = {
  status: 200,
  body: {
    local_login_enabled: true,
    providers: [
      { slug: "acme", display_name: "Acme SSO", kind: "oidc", icon: "okta" },
      { slug: "forge", display_name: "GitHub", kind: "oauth2", icon: "github" },
    ],
  },
};

function rows() {
  return within(screen.getByRole("table", { name: "The devices you are signed in on" }))
    .getAllByRole("row")
    .slice(1);
}

describe("the session list", () => {
  it("lists this device first and marks it, with no way to revoke it here", async () => {
    fakeServer({
      "GET /auth/methods": methods,
      "GET /me/sessions": {
        status: 200,
        body: { items: [session("s2", firefox, false), session("s1", chrome, true)] },
      },
    });
    renderWithProviders(<SessionList />);

    await waitFor(() => expect(rows()).toHaveLength(2));
    const [first, second] = rows();
    expect(first).toHaveTextContent("Chrome on macOS");
    expect(first).toHaveTextContent("This device");
    expect(within(first!).queryByRole("button")).not.toBeInTheDocument();
    expect(second).toHaveTextContent("Firefox on Linux");
    expect(second).not.toHaveTextContent("This device");
  });

  it("gives each of a session's times as a time that stays on one line", async () => {
    fakeServer({
      "GET /auth/methods": methods,
      "GET /me/sessions": { status: 200, body: { items: [session("s1", chrome, true)] } },
    });
    const { container } = renderWithProviders(<SessionList />);

    await waitFor(() => expect(rows()).toHaveLength(1));
    const times = [...container.querySelectorAll("time")];
    expect(times.map((time) => time.getAttribute("datetime"))).toEqual([
      "2026-10-21T10:00:00Z",
      "2026-10-21T11:00:00Z",
      "2026-11-20T10:00:00Z",
    ]);
    for (const time of times) expect(time).toHaveClass("whitespace-nowrap");
  });

  it("says how each device signed in, a provider by its name and mark", async () => {
    fakeServer({
      "GET /auth/methods": methods,
      "GET /me/sessions": {
        status: 200,
        body: {
          items: [
            { ...session("s1", chrome, true), method: "oidc", provider: "acme" },
            session("s2", firefox, false),
            { ...session("s3", firefox, false), second_factor: "passkey" },
            { ...session("s4", firefox, false), method: "passkey" },
            { ...session("s5", firefox, false), method: "oauth2", provider: "forge" },
            // Enabled since the providers were read.
            { ...session("s6", firefox, false), method: "saml", provider: "globex" },
          ],
        },
      },
    });
    renderWithProviders(<SessionList />);

    await screen.findByText("Acme SSO");
    const how = rows().map((row) => within(row).getAllByRole("cell")[1]!);
    expect(how.map((cell) => cell.textContent)).toEqual([
      "Acme SSO",
      "Password",
      "Password and passkey",
      "Passkey",
      "GitHub",
      "globex",
    ]);
    const marks = how.map((cell) => cell.querySelector("svg")?.getAttribute("data-icon"));
    expect(marks).toEqual(["okta", null, null, null, "github", "key"]);
  });

  it("revokes another device after saying what happens to it", async () => {
    let items = [session("s1", chrome, true), session("s2", firefox, false)];
    const server = fakeServer({
      "GET /auth/methods": methods,
      "GET /me/sessions": () => ({ status: 200, body: { items } }),
      "DELETE /me/sessions/s2": () => {
        items = items.slice(0, 1);
        return { status: 204 };
      },
    });
    renderWithProviders(<SessionList />);
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", { name: "Revoke the session on Firefox on Linux" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke the session on Firefox on Linux",
    });
    await user.click(within(dialog).getByRole("button", { name: "Revoke session" }));

    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(server.requests.some((r) => r.method === "DELETE")).toBe(true);
    expect(screen.getByText("You are signed in on this device only.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revoke all other sessions" })).toBeDisabled();
  });

  it("revokes every other device at once, keeping this one", async () => {
    let items = [
      session("s1", chrome, true),
      session("s2", firefox, false),
      session("s3", firefox, false),
    ];
    const server = fakeServer({
      "GET /auth/methods": methods,
      "GET /me/sessions": () => ({ status: 200, body: { items } }),
      "DELETE /me/sessions": () => {
        items = items.slice(0, 1);
        return { status: 200, body: { revoked: 2 } };
      },
    });
    renderWithProviders(<SessionList />);
    const user = userEvent.setup();

    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(screen.getByRole("button", { name: "Revoke all other sessions" }));
    const dialog = await screen.findByRole("dialog", { name: "Revoke all other sessions" });
    await user.click(within(dialog).getByRole("button", { name: "Revoke 2 sessions" }));

    await waitFor(() => expect(rows()).toHaveLength(1));
    const revoke = server.requests.find((r) => r.method === "DELETE")!;
    expect(new URL(revoke.url).search).toBe("");
  });
});
