import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { Sheet } from "./sheet";

beforeEach(() => activateForTests("en"));

describe("the sheet", () => {
  it("slides in at a form's width by default", () => {
    renderWithProviders(
      <Sheet open onOpenChange={() => {}} title="Edit environment">
        <p>Body</p>
      </Sheet>,
    );

    const sheet = screen.getByRole("dialog", { name: "Edit environment" });
    expect(sheet).toHaveClass("max-w-md");
    expect(sheet).not.toHaveClass("max-w-3xl");
  });

  it("is wide for a table beside the page, still inside a phone's width", () => {
    renderWithProviders(
      <Sheet open onOpenChange={() => {}} title="Tester" size="wide">
        <p>Body</p>
      </Sheet>,
    );

    const sheet = screen.getByRole("dialog", { name: "Tester" });
    expect(sheet).toHaveClass("w-full", "max-w-3xl");
    expect(sheet).not.toHaveClass("max-w-md");
  });

  it("names its close button as asked, else Close", () => {
    renderWithProviders(
      <Sheet open onOpenChange={() => {}} title="Tester" closeLabel="Close the tester">
        <p>Body</p>
      </Sheet>,
    );

    expect(screen.getByRole("button", { name: "Close the tester" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });
});
