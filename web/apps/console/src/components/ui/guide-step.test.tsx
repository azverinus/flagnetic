import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { renderWithProviders } from "@/test/render";

import { Guide, GuideStep, type GuideStepProps } from "./guide-step";

function Step(props: Partial<GuideStepProps>) {
  const [open, setOpen] = useState(false);
  return (
    <Guide>
      <GuideStep
        number={2}
        title="Connection"
        done={false}
        summary="The client ID and the client secret"
        description="Paste what GitHub gave you."
        open={open}
        onToggle={() => setOpen(!open)}
        {...props}
      >
        <input aria-label="Client ID" />
      </GuideStep>
    </Guide>
  );
}

describe("a step of a guide", () => {
  it("says what is set while folded, and shows its content unfolded", async () => {
    renderWithProviders(<Step missing={2} />);
    const user = userEvent.setup();
    const step = within(screen.getByRole("region", { name: "Connection" }));

    const heading = step.getByRole("button", { name: "Connection" });
    expect(heading).toHaveAttribute("aria-expanded", "false");
    expect(heading).toHaveAccessibleDescription("The client ID and the client secret");
    expect(step.getByText("2 missing")).toBeVisible();
    expect(step.getByLabelText("Client ID")).not.toBeVisible();

    await user.click(heading);
    expect(heading).toHaveAttribute("aria-expanded", "true");
    expect(step.getByLabelText("Client ID")).toBeVisible();
    expect(step.getByText("Paste what GitHub gave you.")).toBeVisible();
    expect(step.queryByText("The client ID and the client secret")).toBeNull();
    expect(step.queryByText("2 missing")).toBeNull();
  });

  it("keeps what was typed while it is folded, and says it is not saved", async () => {
    renderWithProviders(<Step unsaved />);
    const user = userEvent.setup();
    const heading = screen.getByRole("button", { name: "Connection" });

    await user.click(heading);
    await user.type(screen.getByLabelText("Client ID"), "Ov23li");
    await user.click(heading);
    expect(screen.getByText("Not saved")).toBeVisible();
    await user.click(heading);
    expect(screen.getByLabelText("Client ID")).toHaveValue("Ov23li");
  });

  it("shows its number until it is done, and that it is optional", () => {
    const { rerender } = renderWithProviders(<Step optional />);
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Connection · optional");

    rerender(<Step done />);
    expect(screen.queryByText("2")).toBeNull();
  });
});
