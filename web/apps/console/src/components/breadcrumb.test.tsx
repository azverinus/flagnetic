import { msg } from "@lingui/core/macro";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithProviders } from "@/test/render";

import { Breadcrumb } from "./breadcrumb";

/** A router two crumbs deep, the second the page itself. */
async function renderAt(path: string) {
  const root = createRootRoute({
    component: () => (
      <>
        <Breadcrumb />
        <Outlet />
      </>
    ),
  });
  const area = createRoute({
    getParentRoute: () => root,
    path: "/area",
    component: Outlet,
    staticData: { crumb: msg`A very long name that a person typed once and nobody shortened` },
  });
  const page = createRoute({
    getParentRoute: () => area,
    path: "/page",
    component: () => null,
    staticData: { crumb: msg`Flags` },
  });
  const router = createRouter({
    routeTree: root.addChildren([area.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return renderWithProviders(<RouterProvider router={router} />);
}

describe("Breadcrumb", () => {
  it("keeps the page's own crumb whole and cuts the ones before it", async () => {
    await renderAt("/area/page");

    const page = await screen.findByText("Flags");
    expect(page).toHaveAttribute("aria-current", "page");
    // The crumb of the page never shrinks for a long name before it; only
    // its own length, past most of the row, is cut.
    expect(page.closest("li")).toHaveClass("shrink-0", "max-w-[70%]");
    // An earlier crumb gives way first, down to its chevron and an ellipsis.
    const before = screen.getByRole("link", { name: /A very long name/ }).closest("li");
    expect(before).toHaveClass("min-w-8", "max-w-64");
    expect(before).not.toHaveClass("shrink-0");
  });
});
