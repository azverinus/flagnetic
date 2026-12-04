import type {
  AttributeListItem,
  DiscoveredAttribute,
  Project,
  ProjectMember,
  Role,
  UnitTypeListItem,
} from "@flagnetic/api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { activateForTests, renderRoute } from "@/test/render";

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
  description: "Cart and payment",
  member_count: 2,
  flag_count: 0,
  environment_count: 3,
  version: 3,
};

const permissions = [
  "project.update",
  "project.delete",
  "declaration.manage",
  "grant.manage",
  "project_token.manage",
];

const roles: Role[] = [
  { name: "owner", permissions: [] },
  { name: "maintainer", permissions: [] },
  { name: "developer", permissions: [] },
  { name: "viewer", permissions: [] },
];

const unitTypes: UnitTypeListItem[] = [
  {
    id: "0192a000-0000-7000-8000-000000000201",
    key: "user",
    name: "User",
    description: "A signed-in customer",
    usage_count: 36,
    usage: { flags: 31, segments: 2, experiments: 3 },
    version: 1,
  } as UnitTypeListItem,
];

const attributes: AttributeListItem[] = [
  {
    id: "0192a000-0000-7000-8000-000000000301",
    key: "platform",
    name: "Platform",
    type: "string",
    description: "ios, android or web",
    standard: true,
    usage_count: 14,
    usage: { flags: 12, segments: 2, experiments: 0 },
    version: 1,
  } as AttributeListItem,
  {
    id: "0192a000-0000-7000-8000-000000000302",
    key: "plan",
    name: "Plan",
    type: "string",
    description: "",
    standard: false,
    usage_count: 0,
    usage: { flags: 0, segments: 0, experiments: 0 },
    version: 1,
  } as AttributeListItem,
];

const discovered: DiscoveredAttribute[] = [
  {
    key: "store_id",
    observed_types: ["string"],
    first_seen: "2026-11-28T10:00:00Z",
    last_seen: "2026-12-03T10:00:00Z",
    count: 184220,
  },
  {
    key: "loyalty_tier",
    observed_types: ["string", "number"],
    first_seen: "2026-11-14T10:00:00Z",
    last_seen: "2026-12-03T09:00:00Z",
    count: 9031,
  },
];

const members: ProjectMember[] = [
  {
    member: "dana",
    email: "dana@example.com",
    display_name: "Dana Whitfield",
    status: "active",
    grants: [
      {
        id: "0192a000-0000-7000-8000-000000000401",
        member: "dana",
        role: "owner",
        source: "manual",
        provider: null,
        created_by: null,
        created_at: "2026-01-10T10:00:00Z",
      },
    ],
  },
  {
    member: "tomas",
    email: "tomas@example.com",
    display_name: "Tomás Ferreira",
    status: "active",
    grants: [
      {
        id: "0192a000-0000-7000-8000-000000000402",
        member: "tomas",
        role: "developer",
        source: "sso",
        provider: "okta",
        created_by: null,
        created_at: "2026-02-10T10:00:00Z",
      },
    ],
  },
  {
    member: "luca",
    email: "luca@example.com",
    display_name: "Luca Marin",
    status: "deactivated",
    grants: [
      {
        id: "0192a000-0000-7000-8000-000000000403",
        member: "luca",
        role: "viewer",
        source: "manual",
        provider: null,
        created_by: "dana",
        created_at: "2026-03-10T10:00:00Z",
      },
    ],
  },
];

/** What every page under the project reads. */
const shell = {
  "GET /projects/checkout": { status: 200, body: project },
  "GET /projects/checkout/me": { status: 200, body: { grants: [], permissions } },
  "GET /roles": { status: 200, body: { items: roles } },
  "GET /projects/checkout/unit-types": { status: 200, body: { items: unitTypes } },
  "GET /projects/checkout/attributes": { status: 200, body: { items: attributes } },
  "GET /projects/checkout/attributes/discovered": { status: 200, body: { items: discovered } },
  "GET /projects/checkout/members": { status: 200, body: { items: members } },
  "GET /projects/checkout/invitations": { status: 200, body: { items: [] } },
  "GET /projects/checkout/tokens": { status: 200, body: { items: [] } },
  "GET /projects/checkout/environments": problem(404, "not_found"),
  "GET /projects/checkout/change-requests": problem(404, "not_found"),
};

describe("a project's general settings", () => {
  it("edit the project in one card and offer its deletion in the danger zone", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/settings");

    expect(await screen.findByRole("heading", { name: "General", level: 1 })).toBeVisible();
    const card = screen.getByRole("region", { name: "Project" });
    expect(within(card).getByLabelText("Key")).toHaveValue("checkout");
    expect(within(card).getByLabelText("Key")).toBeDisabled();
    expect(within(card).getByLabelText("Name")).toHaveValue("Checkout");
    expect(within(card).getByRole("button", { name: "Save" })).toBeVisible();

    const zone = screen.getByRole("region", { name: "Danger zone" });
    expect(within(zone).getByText("Delete this project")).toBeVisible();
    await userEvent.click(within(zone).getByRole("button", { name: "Delete project" }));
    expect(await screen.findByRole("dialog", { name: "Delete checkout" })).toBeVisible();
  });
});

describe("a project's unit types", () => {
  it("list how many things use each and keep each row's actions in its menu", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/unit-types");

    const row = await screen.findByRole("row", { name: /^user/ });
    expect(screen.getByRole("columnheader", { name: "Used by" })).toBeVisible();
    expect(within(row).getAllByRole("cell")[3]).toHaveTextContent(
      "31 flags, 2 segments, 3 experiments",
    );

    await userEvent.click(within(row).getByRole("button", { name: "Actions for user" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit user" }));
    expect(await screen.findByRole("dialog", { name: "Edit user" })).toBeVisible();
  });
});

describe("a project's attributes", () => {
  it("open the declared ones at the bare address", async () => {
    fakeServer(shell);
    const { router } = await renderRoute("/projects/checkout/attributes");

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/checkout/attributes/declared"),
    );
    const tabs = screen.getByRole("navigation", { name: "Attribute lists" });
    expect(within(tabs).getByRole("link", { name: "Declared" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // The discovered ones are counted, so they are noticed from the other tab.
    await waitFor(() =>
      expect(within(tabs).getByRole("link", { name: /Discovered/ })).toHaveTextContent(
        "Discovered2",
      ),
    );
  });

  it("offer a standard attribute its editing and no deletion", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/attributes/declared");

    const platform = await screen.findByRole("row", { name: /^platform/ });
    await userEvent.click(within(platform).getByRole("button", { name: "Actions for platform" }));
    expect(screen.getByRole("menuitem", { name: "Edit platform" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Delete platform" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    const plan = screen.getByRole("row", { name: /^plan/ });
    await userEvent.click(within(plan).getByRole("button", { name: "Actions for plan" }));
    expect(screen.getByRole("menuitem", { name: "Edit plan" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Delete plan" })).toBeVisible();
  });

  it("move an old link to the discovered tab to its own address", async () => {
    fakeServer(shell);
    const { router } = await renderRoute("/projects/checkout/attributes?tab=discovered");

    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/projects/checkout/attributes/discovered"),
    );
    expect(await screen.findByRole("row", { name: /^store_id/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "New attribute" })).toBeVisible();
  });
});

describe("a project's members", () => {
  it("show each member's status and each grant as its role with where it comes from", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/members");

    const tomas = await screen.findByRole("row", { name: /^Tomás Ferreira/ });
    expect(within(tomas).getByText("Active")).toBeVisible();
    const sso = within(tomas).getByText(/^Developer/);
    expect(sso).toHaveTextContent("Developer · SSO: okta");
    // A grant the directory owns is removed there, which its badge says.
    expect(sso).toHaveAccessibleDescription(/From the group mappings of okta.*only they remove it/);
    expect(
      within(tomas).queryByRole("button", { name: "Remove Developer from Tomás Ferreira" }),
    ).not.toBeInTheDocument();

    const luca = screen.getByRole("row", { name: /^Luca Marin/ });
    expect(within(luca).getByText("Deactivated")).toBeVisible();
    expect(within(luca).getByText(/^Viewer/)).toHaveAccessibleDescription(
      /granted by Dana Whitfield/,
    );
    expect(
      within(luca).getByRole("button", { name: "Remove Viewer from Luca Marin" }),
    ).toBeVisible();
  });

  it("find members by name or email and by role, in the address", async () => {
    fakeServer(shell);
    const { router } = await renderRoute("/projects/checkout/members");

    await screen.findByRole("row", { name: /^Dana Whitfield/ });
    await userEvent.click(screen.getByRole("button", { name: "Role" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Developer" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Viewer" }));
    await userEvent.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("row", { name: /^Dana Whitfield/ })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("row", { name: /^Tomás Ferreira/ })).toBeVisible();
    expect(screen.getByRole("row", { name: /^Luca Marin/ })).toBeVisible();
    expect(router.state.location.search).toMatchObject({ role: ["developer", "viewer"] });

    await userEvent.type(screen.getByRole("searchbox"), "luca@");
    await waitFor(() =>
      expect(screen.queryByRole("row", { name: /^Tomás Ferreira/ })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("row", { name: /^Luca Marin/ })).toBeVisible();
  });

  it("say when no member matches", async () => {
    fakeServer(shell);
    await renderRoute("/projects/checkout/members?q=nobody");

    expect(await screen.findByText("No member matches.")).toBeVisible();
  });
});
