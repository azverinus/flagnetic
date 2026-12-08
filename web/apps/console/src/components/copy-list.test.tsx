import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/render";

import { CopyList, CopyRow } from "./copy-list";

const render = () =>
  renderWithProviders(
    <CopyList>
      <CopyRow label="Redirect URI" value="https://flags.example/sso/acme/callback" />
    </CopyList>,
  );

afterEach(() => vi.useRealTimers());

describe("values to copy into another system", () => {
  it("copies the value and says so", async () => {
    render();
    const user = userEvent.setup();

    expect(screen.getByLabelText("Redirect URI")).toHaveTextContent(
      "https://flags.example/sso/acme/callback",
    );
    await user.click(screen.getByRole("button", { name: "Copy Redirect URI" }));

    expect(await navigator.clipboard.readText()).toBe("https://flags.example/sso/acme/callback");
    expect(await screen.findByRole("status")).toHaveTextContent("Copied to the clipboard.");
  });

  it("offers the copy again a moment later", async () => {
    render();
    userEvent.setup();
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole("button", { name: "Copy Redirect URI" }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByRole("button")).toHaveTextContent("Copied");
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole("button")).toHaveTextContent("Copy");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("says to copy by hand when the browser refuses the clipboard", async () => {
    render();
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));

    await user.click(screen.getByRole("button", { name: "Copy Redirect URI" }));

    expect(await screen.findByText(/The browser refused the clipboard/)).toBeVisible();
  });
});
