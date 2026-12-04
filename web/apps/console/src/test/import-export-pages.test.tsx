import type { Project } from "@flagnetic/api";
import { screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { fakeServer, problem } from "@/test/fake-server";
import { activateForTests, renderRoute } from "@/test/render";

// The first render of a route loads the whole route tree; loading it here
// keeps that cost out of whichever test runs first.
beforeAll(async () => {
  activateForTests("en");
  await import("@/routeTree.gen");
}, 60_000);

const project: Project = {
  id: "0192a000-0000-7000-8000-000000000100",
  key: "checkout",
  name: "Checkout",
  description: "",
  member_count: 1,
  flag_count: 0,
  environment_count: 3,
  version: 1,
};

const absent = problem(404, "not_found");

function reads(permissions: string[]) {
  return {
    "GET /projects/checkout": { status: 200, body: project },
    "GET /projects/checkout/me": { status: 200, body: { grants: [], permissions } },
    "GET /roles": { status: 200, body: { items: [] } },
    "GET /projects/checkout/environments": { status: 200, body: { items: [] } },
    "GET /projects/checkout/unit-types": { status: 200, body: { items: [] } },
    "GET /projects/checkout/change-requests": absent,
  };
}

describe("the import and export page", () => {
  it("leads a member who may import to the Firebase import on its own page", async () => {
    fakeServer(reads(["project.read", "project.import"]));
    await renderRoute("/projects/checkout/import-export");

    expect(
      await screen.findByRole("heading", { level: 1, name: "Import and export" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { level: 2, name: "Import" })).toBeVisible();
    const start = screen.getByRole("link", { name: "Start the import" });
    expect(start).toHaveAttribute("href", "/projects/checkout/import-export/firebase");
    // The wizard is no longer on this page.
    expect(screen.queryByLabelText("Remote Config template")).not.toBeInTheDocument();
  });

  it("offers a reader the export alone", async () => {
    fakeServer(reads(["project.read"]));
    await renderRoute("/projects/checkout/import-export");

    expect(await screen.findByRole("heading", { level: 2, name: "Export" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Start the import" })).not.toBeInTheDocument();
  });
});

describe("the Firebase import page", () => {
  it("opens on the upload, with the steps ahead", async () => {
    fakeServer(reads(["project.read", "project.import"]));
    await renderRoute("/projects/checkout/import-export/firebase");

    expect(
      await screen.findByRole("heading", { level: 1, name: "Import from Firebase" }),
    ).toBeVisible();
    const steps = screen.getByRole("list", { name: "Steps" });
    const items = within(steps).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "11. Upload",
      "22. Parameters",
      "33. Environment",
      "44. Preview",
    ]);
    expect(items[0]).toHaveAttribute("aria-current", "step");
    expect(screen.getByLabelText("Remote Config template")).toHaveAttribute("type", "file");
  });

  it("is refused to a member who may not import, saying why", async () => {
    fakeServer(reads(["project.read"]));
    await renderRoute("/projects/checkout/import-export/firebase");

    expect(await screen.findByText("You cannot open this screen")).toBeVisible();
    expect(screen.queryByLabelText("Remote Config template")).not.toBeInTheDocument();
  });
});
