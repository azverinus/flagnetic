import type { Environment, Project } from "@flagnetic/api";
import { screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { fakeServer, reply } from "@/test/fake-server";
import { activateForTests, renderRoute } from "@/test/render";

// The first render of a route loads the whole route tree, which on a loaded
// runner takes longer than a test is allowed; loading it here keeps that cost
// out of whichever test happens to run first.
beforeAll(async () => {
  activateForTests("en");
  await import("@/routeTree.gen");
}, 60_000);

beforeEach(() => localStorage.clear());

const project: Project = {
  id: "0192a000-0000-7000-8000-000000000100",
  key: "checkout",
  name: "Checkout",
  description: "",
  member_count: 1,
  flag_count: 0,
  environment_count: 1,
  version: 1,
};

const staging: Environment = {
  id: "0192a000-0000-7000-8000-000000000601",
  key: "staging",
  name: "Staging",
  protected: false,
  sort_order: 1,
  version: 1,
  created_at: "2026-03-14T10:00:00Z",
};

function serve() {
  const none = reply({ items: [], next_cursor: null, total: 0 });
  fakeServer({
    "GET /projects": reply({ items: [project] }),
    "GET /projects/checkout": reply(project),
    "GET /projects/checkout/me": reply({ grants: [], permissions: ["project.read"] }),
    "GET /roles": reply({ items: [] }),
    "GET /projects/checkout/summary": reply({
      flags: { total: 0, temporary: 0, stale: 0, archived: 0 },
      environments: [],
    }),
    "GET /projects/checkout/environments": reply({ items: [staging] }),
    "GET /projects/checkout/environments/staging": reply(staging),
    "GET /projects/checkout/environments/staging/sdk-keys": none,
    "GET /projects/checkout/environments/staging/sdk-inventory": none,
    "GET /projects/checkout/flags": none,
    "GET /projects/checkout/experiments": none,
    "GET /projects/checkout/members": none,
    "GET /projects/checkout/unit-types": none,
    "GET /projects/checkout/attributes": none,
    "GET /projects/checkout/attributes/discovered": none,
  });
}

/** The names the breadcrumb shows, in order. */
const crumbs = () =>
  within(screen.getByRole("navigation", { name: "Breadcrumb" }))
    .getAllByRole("listitem")
    .map((crumb) => crumb.textContent);

describe("the place of a screen in the project", () => {
  it.each([
    ["Environments", "environments", []],
    ["Environments", "environments/staging/flags", ["staging"]],
    ["Environments", "environments/staging/experiments", ["staging"]],
    ["Environments", "environments/staging/sdks", ["staging"]],
    ["Environments", "environments/staging/sdk-keys", ["staging"]],
    ["Environments", "environments/staging/settings", ["staging"]],
    ["Attributes", "attributes/declared", ["Declared"]],
    ["Attributes", "attributes/discovered", ["Discovered"]],
    ["Unit types", "unit-types", []],
  ])(
    "is %s in the Project group at %s, with the settings left folded",
    async (name, path, below) => {
      serve();
      await renderRoute(`/projects/checkout/${path}`);

      const navigation = await screen.findByRole("navigation", { name: "Project" });
      const current = within(navigation)
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page");
      expect(current.map((link) => link.textContent)).toEqual([name]);
      expect(screen.getByRole("button", { name: "Settings" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      expect(crumbs()).toEqual(["Checkout", name, ...below]);
    },
  );

  it("is the Settings group for a settings screen, which unfolds it", async () => {
    serve();
    await renderRoute("/projects/checkout/members");

    const settings = await screen.findByRole("navigation", { name: "Settings" });
    expect(within(settings).getByRole("button", { name: "Settings" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(within(settings).getByRole("link", { name: "Members" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(crumbs()).toEqual(["Checkout", "Project settings", "Members"]);
  });
});
