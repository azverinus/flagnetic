import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { themeStorageKey } from "@/lib/theme";
import { renderWithProviders } from "@/test/render";

import { ThemeChoice } from "./theme-choice";

beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
    onchange: null,
  })) as typeof window.matchMedia;
});
afterEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
});

describe("the theme choice", () => {
  it("presses the stored theme and keeps a new one in this browser", async () => {
    localStorage.setItem(themeStorageKey, "light");
    renderWithProviders(<ThemeChoice />);
    const theme = screen.getByRole("group", { name: "Theme" });

    expect(screen.getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");
    expect(theme).toContainElement(screen.getByRole("button", { name: "System" }));

    await userEvent.click(screen.getByRole("button", { name: "Dark" }));

    expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "false");
    expect(localStorage.getItem(themeStorageKey)).toBe("dark");
    expect(document.documentElement).toHaveClass("dark");
  });
});
