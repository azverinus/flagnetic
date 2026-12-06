import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { Toolbar } from "./toolbar";

beforeEach(() => {
  activateForTests("en");
});

const noop = () => {};

describe("Toolbar", () => {
  it("has no Reset while nothing is filtered", () => {
    renderWithProviders(<Toolbar facets={<button>Type</button>} onReset={noop} />);

    expect(screen.queryByRole("button", { name: "Reset" })).not.toBeInTheDocument();
  });

  it("offers Reset while one of its facets is set", async () => {
    const user = userEvent.setup();
    const reset = vi.fn();
    renderWithProviders(<Toolbar facets={<button>Type</button>} filtered onReset={reset} />);

    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(reset).toHaveBeenCalled();
  });

  it("searches and sorts from the one row", async () => {
    const user = userEvent.setup();
    const sorted = vi.fn();
    renderWithProviders(
      <Toolbar
        search={{ value: "", onChange: noop, placeholder: "Key or name" }}
        sort={{
          value: "key",
          options: [
            { value: "key", label: "Key" },
            { value: "name", label: "Name" },
          ],
          onChange: sorted,
        }}
      />,
    );

    expect(screen.getByRole("searchbox", { name: "Search" })).toHaveAttribute(
      "placeholder",
      "Key or name",
    );
    await user.click(screen.getByRole("combobox", { name: "Sort by" }));
    await user.click(screen.getByRole("option", { name: "Name" }));
    expect(sorted).toHaveBeenCalledWith("name");
  });
});
