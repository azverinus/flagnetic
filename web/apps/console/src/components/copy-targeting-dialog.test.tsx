import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { CopyTargetingDialog } from "./copy-targeting-dialog";

beforeAll(() => activateForTests("en"));

const environments = [
  { key: "development", name: "Development", protected: false },
  { key: "staging", name: "Staging", protected: false },
  { key: "production", name: "Production", protected: true },
];

function renderDialog() {
  const onCopy = vi.fn();
  const onOpenChange = vi.fn();
  renderWithProviders(
    <CopyTargetingDialog
      open
      onOpenChange={onOpenChange}
      into={environments[1]!}
      environments={environments}
      states={[]}
      onCopy={onCopy}
    />,
  );
  return {
    onCopy,
    onOpenChange,
    dialog: screen.getByRole("dialog", { name: "Copy targeting into Staging" }),
  };
}

describe("the copy targeting dialog", () => {
  it("offers every environment but the one copied into", async () => {
    const { dialog } = renderDialog();
    const choices = within(dialog).getByRole("radiogroup", { name: "Environment to copy from" });
    expect(within(choices).getAllByRole("radio")).toHaveLength(2);
    expect(within(choices).getByRole("radio", { name: "Development" })).toBeVisible();
    expect(within(choices).getByRole("radio", { name: /^Production/ })).toBeVisible();
    expect(within(choices).queryByRole("radio", { name: /^Staging/ })).toBeNull();
  });

  it("asks for the environment to copy from", async () => {
    const { dialog, onCopy } = renderDialog();
    await userEvent.click(within(dialog).getByRole("button", { name: "Copy into the draft" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Choose the environment to copy from.",
    );
    expect(onCopy).not.toHaveBeenCalled();
  });

  it("copies into the draft, keeping the overrides unless asked to replace them", async () => {
    const { dialog, onCopy, onOpenChange } = renderDialog();
    await userEvent.click(within(dialog).getByRole("radio", { name: "Development" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Copy into the draft" }));
    expect(onCopy).toHaveBeenCalledWith("development", { overrides: false });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("replaces the overrides when asked", async () => {
    const { dialog, onCopy } = renderDialog();
    await userEvent.click(within(dialog).getByRole("radio", { name: "Development" }));
    await userEvent.click(
      within(dialog).getByRole("switch", {
        name: "Replace the overrides with those of the other environment",
      }),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Copy into the draft" }));
    expect(onCopy).toHaveBeenCalledWith("development", { overrides: true });
  });
});
