import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { chipsThatFit, EnvironmentBar } from "./environment-bar";

beforeEach(() => activateForTests("en"));
afterEach(() => vi.restoreAllMocks());

const environments = Array.from({ length: 15 }, (_, index) => ({
  key: `env-${index + 1}`,
  name: `Stand ${index + 1}`,
  protected: index === 14,
}));

function chipNames() {
  const group = screen.getByRole("group", { name: "Environment" });
  return within(group)
    .getAllByRole("button")
    .map((button) => button.textContent);
}

describe("the environment bar", () => {
  it("shows the first environments in the project's order, the rest under More", () => {
    renderWithProviders(
      <EnvironmentBar environments={environments} value="env-2" onChange={() => {}} max={4} />,
    );

    expect(chipNames()).toEqual(["Stand 1", "Stand 2", "Stand 3", "Stand 4", "More (11)"]);
    expect(screen.getByRole("button", { name: "Stand 2" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Stand 1" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("never hides the environment in force under More", () => {
    renderWithProviders(
      <EnvironmentBar environments={environments} value="env-15" onChange={() => {}} max={4} />,
    );

    expect(chipNames()).toEqual([
      "Stand 1",
      "Stand 2",
      "Stand 3",
      "Stand 15 Protected",
      "More (11)",
    ]);
    expect(screen.getByRole("button", { name: "Stand 15 Protected" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("offers the rest under More with a search, choosing one at once", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(
      <EnvironmentBar environments={environments} value="env-1" onChange={onChange} max={4} />,
    );

    await user.click(screen.getByRole("button", { name: "More (11)" }));
    const more = screen.getByRole("radiogroup", { name: "More environments" });
    expect(within(more).getAllByRole("radio")).toHaveLength(11);
    expect(within(more).queryByRole("radio", { name: "Stand 1" })).not.toBeInTheDocument();

    await user.type(screen.getByRole("searchbox", { name: "Find environment" }), "12");
    await user.click(within(more).getByRole("radio", { name: "Stand 12" }));

    expect(onChange).toHaveBeenCalledWith("env-12");
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });

  it("chooses an environment by its chip, and not again the one in force", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(
      <EnvironmentBar environments={environments} value="env-1" onChange={onChange} max={4} />,
    );

    await user.click(screen.getByRole("button", { name: "Stand 1" }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Stand 3" }));
    expect(onChange).toHaveBeenCalledWith("env-3");
  });

  it("shows no More when every environment fits", () => {
    renderWithProviders(
      <EnvironmentBar environments={environments.slice(0, 3)} value="env-1" onChange={() => {}} />,
    );

    expect(chipNames()).toEqual(["Stand 1", "Stand 2", "Stand 3"]);
  });

  it("carries each environment's lamp where the object's state applies", () => {
    renderWithProviders(
      <EnvironmentBar
        environments={environments.slice(0, 2)}
        value="env-1"
        onChange={() => {}}
        states={[
          { environment: "env-1", on: true },
          { environment: "env-2", on: false },
        ]}
      />,
    );

    expect(chipNames()).toEqual(["Stand 1 On", "Stand 2 Off"]);
  });

  it("shows only as many chips as the bar's width holds", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(330);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
    renderWithProviders(
      <EnvironmentBar environments={environments} value="env-1" onChange={() => {}} />,
    );

    expect(chipNames()).toEqual(["Stand 1", "Stand 2", "More (13)"]);
  });

  it("shows every chip and no More when it wraps, however narrow the bar", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(330);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
    renderWithProviders(
      <EnvironmentBar
        environments={environments.slice(0, 8)}
        value="env-1"
        onChange={() => {}}
        wrap
      />,
    );

    expect(chipNames()).toEqual(environments.slice(0, 8).map(({ name }) => name));
  });
});

describe("how many chips fit", () => {
  it("leaves room for More while some are left out", () => {
    expect(chipsThatFit(330, [100, 100, 100, 100], 100)).toBe(2);
    expect(chipsThatFit(316, [100, 100, 100], 100)).toBe(3);
    expect(chipsThatFit(1000, [100, 100], 100)).toBe(2);
  });

  it("measures the row with the environment in force in the last place", () => {
    // Three short chips and the long one in force leave no room for the
    // third beside it, which they would if the third were measured.
    expect(chipsThatFit(430, [100, 100, 100, 100, 200], 100, 4)).toBe(2);
    expect(chipsThatFit(430, [100, 100, 100, 100, 200], 100, 1)).toBe(3);
  });

  it("keeps at least one, the environment in force", () => {
    expect(chipsThatFit(50, [100, 100], 100)).toBe(1);
  });
});
