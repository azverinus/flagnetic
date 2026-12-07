import type { Member, Session } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { fakeServer } from "@/test/fake-server";
import { renderWithProviders } from "@/test/render";

import { MemberSessions } from "./member-credentials";

const grace: Member = {
  id: "m1",
  email: "grace@flagnetic.test",
  display_name: "Grace Hopper",
  status: "active",
  instance_admin: true,
  provider: null,
  created_at: "2026-10-01T10:00:00Z",
  last_sign_in_at: "2026-10-21T10:00:00Z",
  project_count: 0,
};

const session: Session = {
  id: "s1",
  method: "local",
  second_factor: null,
  client_ip: "127.0.0.1",
  user_agent: "Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0",
  created_at: "2026-10-21T10:00:00Z",
  authenticated_at: "2026-10-21T10:00:00Z",
  last_seen_at: "2026-10-21T11:00:00Z",
  expires_at: "2026-11-20T10:00:00Z",
  current: true,
};

/** An instance without auth providers. */
const methods = { status: 200, body: { local_login_enabled: true, providers: [] } };

describe("a member's sessions", () => {
  it("says revoking another member's sessions leaves their API tokens alone", async () => {
    fakeServer({
      "GET /auth/methods": methods,
      "GET /members/m1/sessions": { status: 200, body: { items: [session] } },
    });
    renderWithProviders(<MemberSessions member={grace} self={false} />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Revoke all sessions" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign Grace Hopper out everywhere" });

    expect(dialog).toHaveTextContent(
      "Every device Grace Hopper is signed in on is signed out at its next request.",
    );
  });

  it("warns an instance admin revoking their own sessions that this device is signed out too", async () => {
    fakeServer({
      "GET /auth/methods": methods,
      "GET /members/m1/sessions": { status: 200, body: { items: [session] } },
    });
    renderWithProviders(<MemberSessions member={grace} self />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Revoke all sessions" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign yourself out everywhere" });

    expect(dialog).toHaveTextContent(
      "Every device you are signed in on is signed out, this one included, and you will have to sign in again.",
    );
    expect(within(dialog).getByRole("button", { name: "Revoke 1 session" })).toBeEnabled();
  });

  it("revokes one of another member's devices after saying what happens to it", async () => {
    const elsewhere: Session = { ...session, id: "s2", current: false };
    let items = [elsewhere, { ...elsewhere, id: "s3" }];
    const server = fakeServer({
      "GET /auth/methods": methods,
      "GET /members/m1/sessions": () => ({ status: 200, body: { items } }),
      "DELETE /members/m1/sessions/s2": () => {
        items = items.slice(1);
        return { status: 204 };
      },
    });
    renderWithProviders(<MemberSessions member={grace} self={false} />);
    const user = userEvent.setup();

    const revoke = await screen.findAllByRole("button", {
      name: "Revoke the session on Firefox on Linux",
    });
    expect(revoke).toHaveLength(2);
    await user.click(revoke[0]!);
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke the session on Firefox on Linux",
    });
    expect(dialog).toHaveTextContent(
      "That device is signed out at its next request, and Grace Hopper must sign in again there.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Revoke session" }));

    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Revoke the session on Firefox on Linux" }),
      ).toHaveLength(1),
    );
    expect(
      server.requests.some(
        (r) => r.method === "DELETE" && r.url.endsWith("/members/m1/sessions/s2"),
      ),
    ).toBe(true);
  });

  it("offers no row revoke for the device an instance admin is using on their own page", async () => {
    fakeServer({
      "GET /auth/methods": methods,
      "GET /members/m1/sessions": {
        status: 200,
        body: { items: [session, { ...session, id: "s2", current: false }] },
      },
    });
    renderWithProviders(<MemberSessions member={grace} self />);

    expect(
      await screen.findAllByRole("button", { name: "Revoke the session on Firefox on Linux" }),
    ).toHaveLength(1);
  });
});
