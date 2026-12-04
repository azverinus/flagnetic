import type { Override } from "@flagnetic/api";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { overrideDraft } from "@/lib/configuration-draft";
import { activateForTests, renderWithProviders } from "@/test/render";

import { OverridesCard, type OverridesCardProps } from "./overrides-card";

beforeAll(() => activateForTests("en"));

const saved: Override[] = [
  { unit_type: "user", unit_id: "qa-7", variation: "on", note: "QA lead", added_by: "ada" },
  { unit_type: "user", unit_id: "qa-8", variation: "off", note: null, added_by: null },
];

function renderCard(over: Partial<OverridesCardProps> = {}) {
  const props: OverridesCardProps = {
    overrides: saved.map(overrideDraft),
    saved,
    removed: [],
    onChange: vi.fn(),
    onRestore: vi.fn(),
    variations: [
      { key: "on", value: true, name: "On", description: "" },
      { key: "off", value: false, name: "Off", description: "" },
    ],
    unitTypes: [{ key: "user", name: "User", description: "", version: 1 } as never],
    nameOf: (member) => (member === "ada" ? "Ada Lovelace" : member),
    errors: new Map(),
    environment: "Production",
    ...over,
  };
  renderWithProviders(<OverridesCard {...props} />);
  return props;
}

const rows = () =>
  within(screen.getByRole("table", { name: "Overrides in this environment" }))
    .getAllByRole("row")
    .slice(1);

describe("the overrides card", () => {
  it("names the environment and who wrote each saved override", () => {
    renderCard();
    expect(screen.getByRole("heading", { name: "Overrides · Production" })).toBeVisible();
    expect(rows()[0]).toHaveTextContent("Ada Lovelace");
    expect(rows()[1]).toHaveTextContent("A project token");
  });

  it("removes an override from the draft", async () => {
    const props = renderCard();
    await userEvent.click(screen.getByRole("button", { name: "Remove the override of user qa-7" }));
    expect(props.onChange).toHaveBeenCalledWith([overrideDraft(saved[1]!)]);
  });

  it("strikes a removed override through in its place, with Undo", async () => {
    const removed = { override: saved[0]!, at: 0 };
    const props = renderCard({ overrides: [overrideDraft(saved[1]!)], removed: [removed] });
    expect(rows()[0]).toHaveTextContent("qa-7");
    expect(rows()[0]).toHaveTextContent("Removed, not saved yet");
    await userEvent.click(
      screen.getByRole("button", { name: "Undo removing the override of user qa-7" }),
    );
    expect(props.onRestore).toHaveBeenCalledWith(removed);
  });

  it("adds an override in a dialog, replacing the one the unit has", async () => {
    const props = renderCard();
    await userEvent.click(screen.getByRole("button", { name: "Add override" }));
    const dialog = await screen.findByRole("dialog", { name: "Add override" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Add override" }));
    expect(within(dialog).getByLabelText("Unit ID")).toHaveAccessibleDescription(
      "Enter the unit's ID.",
    );

    await userEvent.type(within(dialog).getByLabelText("Unit ID"), "qa-8");
    expect(dialog).toHaveTextContent("The unit has an override: this one takes its place");
    await userEvent.type(within(dialog).getByLabelText("Note (optional)"), "Pinned for a demo");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add override" }));

    expect(props.onChange).toHaveBeenCalledWith([
      overrideDraft(saved[0]!),
      overrideDraft({
        unit_type: "user",
        unit_id: "qa-8",
        variation: "on",
        note: "Pinned for a demo",
      }),
    ]);
  });

  it("puts a removed override added again unchanged back in its place, with who added it", async () => {
    const removed = { override: saved[0]!, at: 0 };
    const props = renderCard({ overrides: [overrideDraft(saved[1]!)], removed: [removed] });
    await userEvent.click(screen.getByRole("button", { name: "Add override" }));
    const dialog = await screen.findByRole("dialog", { name: "Add override" });
    await userEvent.type(within(dialog).getByLabelText("Unit ID"), "qa-7");
    await userEvent.type(within(dialog).getByLabelText("Note (optional)"), "QA lead");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add override" }));

    expect(props.onChange).toHaveBeenCalledWith([
      overrideDraft(saved[0]!),
      overrideDraft(saved[1]!),
    ]);
  });

  it("marks an override not saved yet", () => {
    renderCard({
      overrides: [
        ...saved.map(overrideDraft),
        overrideDraft({ unit_type: "user", unit_id: "qa-9", variation: "on" }),
      ],
    });
    expect(rows()[2]).toHaveTextContent("Not saved yet");
  });
});
