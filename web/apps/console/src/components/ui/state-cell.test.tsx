import type { FlagState } from "@flagnetic/api";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { EnvironmentStrip, StateCell } from "./state-cell";

beforeEach(() => activateForTests("en"));

function state(environment: string, patch: Partial<FlagState> = {}): FlagState {
  return {
    environment,
    on: false,
    last_evaluated_at: null,
    has_rules: false,
    has_rollout: false,
    has_experiment: false,
    ...patch,
  };
}

const environments = [
  { key: "development", name: "Development", protected: false },
  { key: "staging", name: "Staging", protected: false },
  { key: "production", name: "Production", protected: true },
];

describe("the state cell", () => {
  it("names the state and how the flag serves there", () => {
    renderWithProviders(
      <div data-testid="cell">
        <StateCell state={state("production", { on: true, has_rules: true, has_rollout: true })} />
      </div>,
    );
    expect(screen.getByTestId("cell")).toHaveTextContent("OnRules · Rollout");
  });

  it("says No rules when nothing but the fallthrough serves", () => {
    renderWithProviders(
      <div data-testid="cell">
        <StateCell state={state("production")} />
      </div>,
    );
    expect(screen.getByTestId("cell")).toHaveTextContent("OffNo rules");
  });

  it("shows a dash where the environment has no state", () => {
    renderWithProviders(
      <div data-testid="cell">
        <StateCell state={undefined} />
      </div>,
    );
    expect(screen.getByTestId("cell")).toHaveTextContent("—");
  });
});

describe("the environment strip", () => {
  const states = [
    state("production", { on: true, has_rules: true, has_experiment: true }),
    state("development", { on: true }),
    state("staging"),
  ];

  it("lists one entry per environment, in the project's order, each saying its state", () => {
    renderWithProviders(<EnvironmentStrip environments={environments} states={states} />);

    const strip = screen.getByRole("list", { name: "All environments" });
    const items = within(strip).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Development · On",
      "Staging · Off",
      "Production (protected) · On · Rules, Experiment",
    ]);
  });

  it("shows an environment's state as a tooltip on its dot", async () => {
    const user = userEvent.setup();
    renderWithProviders(<EnvironmentStrip environments={environments} states={states} />);

    const production = screen.getAllByRole("listitem")[2]!;
    const tip = within(production).getByRole("tooltip", { hidden: true });
    expect(tip).not.toBeVisible();

    await user.hover(production.firstElementChild!);
    expect(tip).toBeVisible();
    expect(tip).toHaveTextContent("Production (protected) · On · Rules, Experiment");
  });

  it("marks a lit environment apart from one that is off", () => {
    renderWithProviders(<EnvironmentStrip environments={environments} states={states} />);

    const dots = screen
      .getAllByRole("listitem")
      .map((item) => item.querySelector("[data-state]")?.getAttribute("data-state"));
    expect(dots).toEqual(["on", "off", "on"]);
  });

  it("keeps the place of an environment the flag has no state in", () => {
    renderWithProviders(
      <EnvironmentStrip environments={environments} states={[state("production")]} />,
    );

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]!.querySelector("[data-state]")?.getAttribute("data-state")).toBe("none");
  });
});
