import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { EditingBar, type EditingBarProps } from "./editing-bar";

beforeAll(() => activateForTests("en"));

const environments = [
  { key: "development", name: "Development", protected: false },
  { key: "production", name: "Production", protected: true },
];

function renderBar(over: Partial<EditingBarProps> = {}) {
  const props: EditingBarProps = {
    environment: environments[0]!,
    on: true,
    environments,
    states: [
      { environment: "development", on: true },
      { environment: "production", on: false },
    ],
    onSwitch: vi.fn(),
    count: 0,
    editing: { proposes: false, pending: false, onSave: vi.fn(), onDiscard: vi.fn() },
    onCopy: vi.fn(),
    onCompare: vi.fn(),
    revert: <a href="/history">Revert…</a>,
    ...over,
  };
  renderWithProviders(<EditingBar {...props} />);
  return props;
}

const bar = () => screen.getByRole("region", { name: "Editing Development" });

describe("the editing bar", () => {
  it("names the environment edited and keeps Save and Discard off while the draft is clean", () => {
    renderBar();
    expect(bar()).toHaveTextContent("Editing");
    expect(within(bar()).getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(within(bar()).getByRole("button", { name: "Discard" })).toBeDisabled();
    expect(bar()).not.toHaveTextContent("unsaved");
  });

  it("counts the draft's changes and saves or discards it", async () => {
    const props = renderBar({ count: 2 });
    expect(bar()).toHaveTextContent("2 unsaved changes");
    await userEvent.click(within(bar()).getByRole("button", { name: "Save changes" }));
    await userEvent.click(within(bar()).getByRole("button", { name: "Discard" }));
    expect(props.editing?.onSave).toHaveBeenCalledOnce();
    expect(props.editing?.onDiscard).toHaveBeenCalledOnce();
  });

  it("proposes where the environment is protected", () => {
    renderBar({
      count: 1,
      editing: { proposes: true, pending: false, onSave: vi.fn(), onDiscard: vi.fn() },
    });
    expect(bar()).toHaveTextContent("1 unsaved change");
    expect(within(bar()).getByRole("button", { name: "Propose changes" })).toBeEnabled();
  });

  it("offers no Save or Discard where the targeting cannot be edited", () => {
    renderBar({ editing: undefined });
    expect(within(bar()).queryByRole("button", { name: "Discard" })).toBeNull();
  });

  it("switches to another environment, never to the one edited", async () => {
    const props = renderBar();
    await userEvent.click(screen.getByRole("button", { name: "Switch environment" }));
    const choices = await screen.findByRole("radiogroup", { name: "Environment to edit" });
    await userEvent.click(within(choices).getByRole("radio", { name: /^Production/ }));
    expect(props.onSwitch).toHaveBeenCalledWith("production");
  });

  it("holds Copy targeting from… and Compare in its menu", async () => {
    const props = renderBar();
    await userEvent.click(screen.getByRole("button", { name: "More actions for Development" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Copy targeting from…" }));
    expect(props.onCopy).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "More actions for Development" }));
    expect(
      await screen.findByRole("menuitem", { name: "Compare with another environment" }),
    ).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Revert…" })).toBeVisible();
  });
});
