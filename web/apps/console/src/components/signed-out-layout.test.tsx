import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { SignedOutLayout } from "./signed-out-layout";

describe("the signed-out layout", () => {
  it("puts the form in the main landmark and the product beside it", () => {
    renderWithProviders(
      <SignedOutLayout>
        <h1>Sign in</h1>
      </SignedOutLayout>,
    );

    const main = screen.getByRole("main");
    expect(within(main).getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    const banner = screen.getByRole("banner");
    expect(within(banner).getByText("Flagnetic")).toBeInTheDocument();
    expect(
      within(banner).getByText(
        "Feature flags and experiments on your own server. One binary, and PostgreSQL is the only dependency.",
      ),
    ).toBeInTheDocument();
    expect(within(main).queryByText("Flagnetic")).not.toBeInTheDocument();
  });

  it("says what Flagnetic is in Russian", () => {
    activateForTests("ru");
    try {
      renderWithProviders(
        <SignedOutLayout>
          <p>форма</p>
        </SignedOutLayout>,
      );

      expect(
        within(screen.getByRole("banner")).getByText(/^Флаги функций и эксперименты/),
      ).toBeInTheDocument();
    } finally {
      activateForTests("en");
    }
  });
});
