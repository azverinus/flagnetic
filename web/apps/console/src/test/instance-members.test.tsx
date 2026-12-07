import type { Me, Member } from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import { meQuery } from "@/lib/queries";
import { fakeServer, reply } from "@/test/fake-server";
import { activateForTests, renderRoute, signedInClient } from "@/test/render";

// The first render of a route loads the whole route tree, which on a loaded
// runner takes longer than a test is allowed; loading it here keeps that cost
// out of whichever test happens to run first.
beforeAll(async () => {
  activateForTests("en");
  await import("@/routeTree.gen");
}, 60_000);

const grace: Member = {
  id: "0192a000-0000-7000-8000-000000000001",
  email: "grace@flagnetic.test",
  display_name: "Grace Hopper",
  status: "active",
  instance_admin: true,
  provider: "okta",
  created_at: "2026-03-09T10:00:00Z",
  last_sign_in_at: null,
  project_count: 2,
};

const alan: Member = {
  ...grace,
  id: "0192a000-0000-7000-8000-000000000002",
  email: "alan@flagnetic.test",
  display_name: "Alan Turing",
  status: "invited",
  instance_admin: false,
  provider: null,
  project_count: 0,
};

/** A signed-in instance admin, as the instance's screens require. */
function admin() {
  const client = signedInClient();
  const me = client.getQueryData<Me>(meQuery.queryKey)!;
  client.setQueryData(meQuery.queryKey, { ...me, member: { ...me.member!, instance_admin: true } });
  return client;
}

/** What every instance screen reads, answered with nothing in particular. */
const shell = {
  "GET /projects": reply({ items: [] }),
  "GET /webhooks": reply({ items: [] }),
} as const;

describe("the instance's members", () => {
  it("sends every status the address holds, and names how many are chosen", async () => {
    const server = fakeServer({ ...shell, "GET /members": reply({ items: [alan] }) });
    await renderRoute("/admin/members?status=invited&status=deactivated", admin());

    expect(await screen.findByRole("link", { name: "Alan Turing" })).toBeVisible();
    const listed = server.requests.find((r) => new URL(r.url).pathname.endsWith("/members"))!;
    expect(new URL(listed.url).searchParams.getAll("status")).toEqual(["invited", "deactivated"]);
    expect(screen.getByRole("button", { name: /Status.*2 selected/ })).toBeVisible();
    expect(screen.getByText("1 member")).toBeVisible();
  });

  it("marks the caller's own row", async () => {
    const client = admin();
    const me = client.getQueryData<Me>(meQuery.queryKey)!.member!;
    const own = { ...alan, id: me.id, email: me.email, display_name: "Own Row" };
    fakeServer({ ...shell, "GET /members": reply({ items: [alan, own] }) });
    await renderRoute("/admin/members", client);

    expect(await screen.findByRole("row", { name: /Own Row/ })).toHaveTextContent("You");
    expect(screen.getByRole("row", { name: /Alan Turing/ })).not.toHaveTextContent("You");
  });

  it("adds a status from the facet to the address", async () => {
    fakeServer({ ...shell, "GET /members": reply({ items: [alan] }) });
    const { router } = await renderRoute("/admin/members", admin());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Status" }));
    await user.click(await screen.findByRole("checkbox", { name: "Invited" }));
    await user.click(screen.getByRole("checkbox", { name: "Deactivated" }));

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ status: ["invited", "deactivated"] }),
    );
  });
});

describe("creating a member with a password", () => {
  it("sends the password and shows it once, with no invitation", async () => {
    const server = fakeServer({
      ...shell,
      "GET /members": reply({ items: [grace] }),
      "GET /roles": reply({ items: [] }),
      "POST /members": { status: 201, body: { member: { ...alan, status: "active" } } },
    });
    await renderRoute("/admin/members", admin());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Invite member" }));
    const dialog = await screen.findByRole("dialog", { name: "Invite a member" });
    await user.type(within(dialog).getByLabelText("Email"), alan.email);
    await user.type(within(dialog).getByLabelText("Display name"), alan.display_name);
    await user.click(within(dialog).getByRole("radio", { name: /Set a password/ }));
    await user.click(within(dialog).getByRole("button", { name: "Generate" }));
    const password = within(dialog).getByLabelText<HTMLInputElement>("Password").value;
    await user.click(within(dialog).getByRole("button", { name: "Create member" }));

    const shown = await screen.findByRole("dialog", { name: "Alan Turing can sign in" });
    expect(shown.querySelector("code")).toHaveTextContent(password);
    const sent = server.requests.find((request) => request.method === "POST")!;
    expect(await sent.json()).toEqual({
      email: alan.email,
      display_name: alan.display_name,
      password,
    });

    await user.click(within(shown).getByLabelText("I have stored it somewhere safe"));
    await user.click(within(shown).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.body).not.toHaveTextContent(password));
  });

  it("reads the projects again when they get a role, as each counts its members", async () => {
    const server = fakeServer({
      ...shell,
      "GET /projects": reply({ items: [{ key: "checkout", name: "Checkout", member_count: 1 }] }),
      "GET /members": reply({ items: [grace] }),
      "GET /roles": reply({ items: [{ name: "viewer", permissions: ["project.read"] }] }),
      "POST /members": { status: 201, body: { member: { ...alan, status: "active" } } },
    });
    await renderRoute("/admin/members", admin());
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Invite member" }));
    const dialog = await screen.findByRole("dialog", { name: "Invite a member" });
    await user.type(within(dialog).getByLabelText("Email"), alan.email);
    await user.type(within(dialog).getByLabelText("Display name"), alan.display_name);
    await user.click(within(dialog).getByRole("radio", { name: /Set a password/ }));
    await user.click(within(dialog).getByRole("button", { name: "Generate" }));
    await user.click(within(dialog).getByRole("combobox", { name: "Project" }));
    await user.click(await screen.findByRole("option", { name: "Checkout" }));
    await user.click(within(dialog).getByRole("combobox", { name: "Role" }));
    await user.click(await screen.findByRole("option", { name: /Viewer/ }));
    await user.click(within(dialog).getByRole("button", { name: "Create member" }));

    await screen.findByRole("dialog", { name: "Alan Turing can sign in" });
    const created = server.requests.findIndex((request) => request.method === "POST");
    expect(await server.requests[created]!.json()).toMatchObject({
      grant: { project: "checkout", role: "viewer" },
    });
    const readAfter = server.requests.slice(created + 1).map((r) => new URL(r.url).pathname);
    expect(readAfter.some((path) => path.endsWith("/projects"))).toBe(true);
  });
});

describe("a member's page", () => {
  const routes = {
    ...shell,
    [`GET /members/${grace.id}`]: reply(grace),
    [`GET /members/${grace.id}/sessions`]: reply({ items: [] }),
    [`GET /members/${grace.id}/tokens`]: reply({ items: [] }),
    [`GET /members/${grace.id}/passkeys`]: reply({ items: [] }),
    "GET /auth/methods": reply({
      local_login_enabled: true,
      password_reset_available: false,
      providers: [],
    }),
    [`GET /members/${grace.id}/identities`]: reply({ password: { set: false }, identities: [] }),
  } as const;

  it("opens on the sessions tab", async () => {
    fakeServer(routes);
    const { router } = await renderRoute(`/admin/members/${grace.id}`, admin());

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/admin/members/${grace.id}/sessions`),
    );
    expect(await screen.findByRole("link", { name: "Sessions" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("takes an address written with a tab parameter to that tab", async () => {
    fakeServer(routes);
    const { router } = await renderRoute(`/admin/members/${grace.id}?tab=identities`, admin());

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/admin/members/${grace.id}/sign-in-methods`),
    );
    expect(await screen.findByText("Grace Hopper holds no password.")).toBeVisible();
  });

  it("opens on the sessions tab when the tab parameter names no tab", async () => {
    fakeServer(routes);
    const { router } = await renderRoute(`/admin/members/${grace.id}?tab=constructor`, admin());

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/admin/members/${grace.id}/sessions`),
    );
  });

  it("says who the member is in the header, and why the directory owns them", async () => {
    fakeServer(routes);
    await renderRoute(`/admin/members/${grace.id}/api-tokens`, admin());

    const heading = await screen.findByRole("heading", { name: "Grace Hopper", level: 1 });
    const header = heading.closest("header")!;
    expect(within(header).getByText("Instance admin")).toBeVisible();
    expect(header).toHaveTextContent("grace@flagnetic.test");
    expect(header).toHaveTextContent("2 projects");
    expect(header).toHaveTextContent("Never signed in");
    expect(within(header).getByRole("link", { name: "okta" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Provisioned by okta" })).toHaveTextContent(
      "cannot be edited here",
    );
    expect(await screen.findByText("Grace Hopper has no API token.")).toBeVisible();

    const user = userEvent.setup();
    await user.click(within(header).getByRole("button", { name: "More actions" }));
    expect(await screen.findByRole("menuitem", { name: "Revoke instance admin" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Deactivate" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
