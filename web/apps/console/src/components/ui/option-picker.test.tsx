import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { OptionPicker } from "./option-picker";

beforeEach(() => activateForTests("en"));

describe("an option picker", () => {
  it("names what is picked and the choice in force, and offers the others as a radio menu", async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    renderWithProviders(
      <OptionPicker
        label="Range"
        value="30"
        options={[
          { value: "7", label: "Last 7 days" },
          { value: "30", label: "Last 30 days" },
        ]}
        onChange={changed}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Range: Last 30 days" }));
    expect(screen.getByRole("menuitemradio", { name: "Last 30 days" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(screen.getByRole("menuitemradio", { name: "Last 7 days" }));
    expect(changed).toHaveBeenCalledWith("7");
  });
});
