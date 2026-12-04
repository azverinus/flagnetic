import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { renderWithRouter } from "@/test/render";

import { UnsavedChangesBar, type UnsavedChangesBarProps } from "./unsaved-changes-bar";

function Form({
  onSave = vi.fn(),
  ...props
}: { onSave?: () => void } & Partial<UnsavedChangesBarProps>) {
  const [dirty, setDirty] = useState(false);
  return (
    <main className="relative">
      <button onClick={() => setDirty(true)}>Edit</button>
      <UnsavedChangesBar
        dirty={dirty}
        onDiscard={() => setDirty(false)}
        onSave={onSave}
        {...props}
      />
    </main>
  );
}

describe("the unsaved-changes bar", () => {
  it("shows only while the form holds changes, as a named region", async () => {
    const user = userEvent.setup();
    await renderWithRouter(() => <Form />);

    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent(
      "You have unsaved changes.",
    );

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });

  it("sticks to the bottom of the main column rather than the window", async () => {
    const user = userEvent.setup();
    await renderWithRouter(() => <Form />);
    await user.click(screen.getByRole("button", { name: "Edit" }));

    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(bar).toHaveClass("sticky", "bottom-0");
    expect(bar).not.toHaveClass("fixed");
  });

  it("lifts toasts above itself while it shows", async () => {
    const user = userEvent.setup();
    await renderWithRouter(() => <Form />);

    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(document.documentElement.style.getPropertyValue("--toast-offset")).toMatch(/px$/);

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(document.documentElement.style.getPropertyValue("--toast-offset")).toBe("");
  });

  it("saves through the form", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    await renderWithRouter(() => <Form onSave={onSave} />);

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("says how many changes the form holds when it knows", async () => {
    const user = userEvent.setup();
    await renderWithRouter(() => <Form count={3} />);

    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent(
      "3 unsaved changes",
    );
  });

  it("asks before leaving the page, staying when the member keeps editing", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(() => <Form />);
    await user.click(screen.getByRole("button", { name: "Edit" }));

    act(() => router.history.push("/elsewhere"));
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(dialog).toHaveTextContent("Your changes on this page will be lost.");

    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toBeInTheDocument();
  });

  it("discards and leaves when the member discards", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(() => <Form />);
    await user.click(screen.getByRole("button", { name: "Edit" }));

    act(() => router.history.push("/elsewhere"));
    await user.click(await screen.findByRole("button", { name: "Discard changes" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/elsewhere"));
  });

  it("offers to save and continue where the form's save answers whether it saved", async () => {
    const user = userEvent.setup();
    const save = vi.fn(() => Promise.resolve(true));
    const { router } = await renderWithRouter(() => (
      <Form leave={{ onSave: save, saveLabel: "Propose and continue" }} />
    ));
    await user.click(screen.getByRole("button", { name: "Edit" }));

    act(() => router.history.push("/elsewhere"));
    await user.click(await screen.findByRole("button", { name: "Propose and continue" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/elsewhere"));
    expect(save).toHaveBeenCalledOnce();
  });

  it("lets the member leave freely without changes", async () => {
    const { router } = await renderWithRouter(() => <Form />);

    act(() => router.history.push("/elsewhere"));

    await waitFor(() => expect(router.state.location.pathname).toBe("/elsewhere"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
