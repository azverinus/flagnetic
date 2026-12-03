import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithProviders, renderWithRouter } from "@/test/render";

import { SegmentedControl } from "./segmented-control";

beforeEach(() => activateForTests("en"));

const views = [
  { value: "all", label: "All" },
  { value: "stale", label: "Stale" },
  { value: "archived", label: "Archived" },
];

describe("a segmented control", () => {
  it("presses the choice the address holds", async () => {
    await renderWithRouter(() => <SegmentedControl label="View" options={views} />, "/?view=stale");

    const group = await screen.findByRole("group", { name: "View" });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stale" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "false");
  });

  it("presses the first choice for the plain address", async () => {
    await renderWithRouter(() => <SegmentedControl label="View" options={views} />);
    expect(await screen.findByRole("button", { name: "All" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("writes a choice into the address, dropping the cursor, and the first one out of it", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(
      () => <SegmentedControl label="View" options={views} />,
      "/?cursor=abc&q=pay",
    );

    await user.click(await screen.findByRole("button", { name: "Archived" }));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ q: "pay", view: "archived" }),
    );

    await user.click(screen.getByRole("button", { name: "All" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ q: "pay" }));
  });

  it("is controlled where its choice is not a search parameter", async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    renderWithProviders(
      <SegmentedControl
        label="Show as"
        options={[
          { value: "chart", label: "Chart" },
          { value: "table", label: "Table" },
        ]}
        value="table"
        onValueChange={changed}
      />,
    );

    expect(screen.getByRole("button", { name: "Table" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Chart" }));
    expect(changed).toHaveBeenCalledWith("chart");
  });
});
