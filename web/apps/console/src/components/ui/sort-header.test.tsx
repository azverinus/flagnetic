import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { SortHeader } from "./sort-header";

beforeEach(() => activateForTests("en"));

describe("a sort header", () => {
  it("with one order is a button applying it", async () => {
    const user = userEvent.setup();
    const sorted = vi.fn();
    renderWithProviders(
      <SortHeader
        label="Updated"
        choices={[{ value: "updated", label: "Updated" }]}
        value="key"
        direction="descending"
        onSort={sorted}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Updated" }));
    expect(sorted).toHaveBeenCalledWith("updated");
  });

  it("with several orders is a menu checking the one in force", async () => {
    const user = userEvent.setup();
    const sorted = vi.fn();
    renderWithProviders(
      <SortHeader
        label="Flag"
        choices={[
          { value: "key", label: "Key" },
          { value: "name", label: "Name" },
        ]}
        value="key"
        direction="ascending"
        onSort={sorted}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Flag" }));
    expect(await screen.findByRole("menuitemradio", { name: "Key" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(screen.getByRole("menuitemradio", { name: "Name" }));
    expect(sorted).toHaveBeenCalledWith("name");
  });

  it("checks no order of a column that does not hold the one in force", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <SortHeader
        label="Flag"
        choices={[
          { value: "key", label: "Key" },
          { value: "name", label: "Name" },
        ]}
        value="updated"
        direction="descending"
        onSort={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Flag" }));
    for (const name of ["Key", "Name"]) {
      expect(await screen.findByRole("menuitemradio", { name })).toHaveAttribute(
        "aria-checked",
        "false",
      );
    }
  });
});
