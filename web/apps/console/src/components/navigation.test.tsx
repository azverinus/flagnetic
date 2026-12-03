import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fakeServer } from "@/test/fake-server";
import { activateForTests, renderWithRouter } from "@/test/render";

import { InstanceNavigation, ProjectNavigation } from "./navigation";
import { SidebarProvider } from "./ui/sidebar";

const owner = [
  "project.read",
  "project.update",
  "project_token.manage",
  "webhook.manage",
  "sink.manage",
  "change_request.approve",
];

function serve(permissions: string[]) {
  fakeServer({
    "GET /projects/checkout/me": { status: 200, body: { permissions } },
    "GET /projects/checkout/change-requests": { status: 200, body: { items: [] } },
    "GET /projects/checkout/sinks": { status: 200, body: { items: [] } },
    "GET /projects/checkout/webhooks": { status: 200, body: { items: [] } },
    "GET /me": {
      status: 200,
      body: { credential: { token_name: "" }, member: { instance_admin: true } },
    },
  });
}

async function renderNavigation() {
  return renderWithRouter(() => (
    <SidebarProvider>
      <ProjectNavigation project="checkout" />
      <InstanceNavigation />
    </SidebarProvider>
  ));
}

beforeEach(() => {
  activateForTests("en");
  localStorage.clear();
  window.matchMedia = ((query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
});
afterEach(() => localStorage.clear());

describe("the project navigation in the sidebar", () => {
  it("lists the project's screens and its activity, with the settings folded under their name", async () => {
    serve(owner);
    await renderNavigation();

    const navigation = await screen.findByRole("navigation", { name: "Project" });
    const names = within(navigation)
      .getAllByRole("link")
      .map((link) => link.textContent);
    expect(names).toEqual([
      "Overview",
      "Flags",
      "Segments",
      "Experiments",
      "Change requests",
      "Audit log",
      "Event volume",
    ]);
    expect(within(navigation).getByText("Activity")).toBeInTheDocument();
    const settings = screen.getByRole("navigation", { name: "Settings" });
    expect(within(settings).getByRole("button", { name: "Settings" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(within(settings).queryByRole("link")).not.toBeInTheDocument();
  });

  it("unfolds every settings screen of one who may edit the project, and remembers it", async () => {
    serve(owner);
    const user = userEvent.setup();
    await renderNavigation();

    await user.click(await screen.findByRole("button", { name: "Settings" }));

    const settings = screen.getByRole("navigation", { name: "Settings" });
    expect(
      within(settings)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "/projects/checkout/settings",
      "/projects/checkout/import-export",
      "/projects/checkout/environments",
      "/projects/checkout/unit-types",
      "/projects/checkout/attributes",
      "/projects/checkout/members",
      "/projects/checkout/tokens",
      "/projects/checkout/webhooks",
      "/projects/checkout/sinks",
    ]);
    expect(localStorage.getItem("flagnetic.sidebar-group-open.project-settings")).toBe("true");
  });

  it("lists only the settings screens a viewer may open", async () => {
    serve(["project.read"]);
    const user = userEvent.setup();
    await renderNavigation();

    await user.click(await screen.findByRole("button", { name: "Settings" }));

    const settings = screen.getByRole("navigation", { name: "Settings" });
    expect(
      within(settings)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Import and export", "Environments", "Unit types", "Attributes", "Members"]);
  });

  it("gives an instance admin the instance's screens in a folding group of their own", async () => {
    serve(owner);
    const user = userEvent.setup();
    await renderNavigation();

    const instance = await screen.findByRole("navigation", { name: "Instance" });
    await user.click(within(instance).getByRole("button", { name: "Instance" }));

    expect(within(instance).getByRole("link", { name: "Projects" })).toHaveAttribute(
      "href",
      "/admin/projects",
    );
    expect(
      within(screen.getByRole("navigation", { name: "Project" })).queryByRole("link", {
        name: "Projects",
      }),
    ).not.toBeInTheDocument();
  });
});
