import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithRouter } from "@/test/render";

import { LeaveGuard, type LeaveGuardProps } from "./leave-guard";

beforeEach(() => activateForTests("en"));

function Form(props: Partial<LeaveGuardProps>) {
  const [dirty, setDirty] = useState(false);
  return (
    <>
      <button onClick={() => setDirty(true)}>Edit</button>
      <p>{dirty ? "Dirty" : "Clean"}</p>
      <LeaveGuard when={dirty} onDiscard={() => setDirty(false)} {...props} />
    </>
  );
}

async function editThenLeave(props: Partial<LeaveGuardProps> = {}, to = "/elsewhere") {
  const user = userEvent.setup();
  const rendered = await renderWithRouter(() => <Form {...props} />);
  await user.click(screen.getByRole("button", { name: "Edit" }));
  act(() => rendered.router.history.push(to));
  const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
  return { ...rendered, user, dialog };
}

describe("the leave guard", () => {
  it("lets the member leave freely while nothing is unsaved", async () => {
    const { router } = await renderWithRouter(() => <Form />);

    act(() => router.history.push("/elsewhere"));

    await waitFor(() => expect(router.state.location.pathname).toBe("/elsewhere"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks on a change of route, offering to discard or keep editing", async () => {
    const { dialog } = await editThenLeave();

    expect(dialog).toHaveTextContent("Your changes on this page will be lost.");
    expect(within(dialog).getByRole("button", { name: "Discard changes" })).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Keep editing" })).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: /continue/ })).not.toBeInTheDocument();
  });

  it("asks on a change of the address's search, as switching environment or tab is", async () => {
    const { router, user } = await editThenLeave({}, "/?environment=staging");

    await user.click(screen.getByRole("button", { name: "Keep editing" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(router.state.location.search).toEqual({});
  });

  it("stays, keeping the edits, when the member keeps editing", async () => {
    const { router, user } = await editThenLeave();

    await user.click(screen.getByRole("button", { name: "Keep editing" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByText("Dirty")).toBeInTheDocument();
  });

  it("discards the edits and goes on when the member discards", async () => {
    const onDiscard = vi.fn();
    const { router, user } = await editThenLeave({ onDiscard });

    await user.click(screen.getByRole("button", { name: "Discard changes" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/elsewhere"));
    expect(onDiscard).toHaveBeenCalledOnce();
  });

  it("saves and goes on once the save answers that it saved", async () => {
    let answer: (saved: boolean) => void = () => {};
    const onSave = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const { router, user, dialog } = await editThenLeave({ onSave });

    await user.click(within(dialog).getByRole("button", { name: "Save and continue" }));
    expect(onSave).toHaveBeenCalledOnce();
    expect(within(dialog).getByRole("button", { name: "Save and continue" })).toBeDisabled();
    expect(router.state.location.pathname).toBe("/");

    act(() => answer(true));
    await waitFor(() => expect(router.state.location.pathname).toBe("/elsewhere"));
  });

  it("stays on the page when the save does not go through", async () => {
    const onSave = vi.fn(() => Promise.resolve(false));
    const { router, user } = await editThenLeave({ onSave });

    await user.click(screen.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe("/");
    expect(screen.getByText("Dirty")).toBeInTheDocument();
  });

  it("stays on the page when the save throws", async () => {
    const onSave = vi.fn(() => Promise.reject(new Error("refused")));
    const { router, user } = await editThenLeave({ onSave });

    await user.click(screen.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe("/");
  });

  it("names the third choice as the page proposes, and says what is at stake", async () => {
    const { dialog } = await editThenLeave({
      onSave: () => Promise.resolve(true),
      saveLabel: "Propose and continue",
      title: "Leave without saving?",
      description: "2 changes to the targeting in Production are not proposed yet.",
    });

    expect(dialog).toHaveTextContent("2 changes to the targeting in Production");
    expect(within(dialog).getByRole("button", { name: "Propose and continue" })).toBeVisible();
  });

  it("lets through a navigation the page keeps itself on", async () => {
    const user = userEvent.setup();
    const { router } = await renderWithRouter(() => (
      <Form keeps={(_, to) => "panel" in (to.search as Record<string, unknown>)} />
    ));
    await user.click(screen.getByRole("button", { name: "Edit" }));

    act(() => router.history.push("/?panel=open"));

    await waitFor(() => expect(router.state.location.search).toEqual({ panel: "open" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks the browser to confirm closing or reloading the tab while unsaved", async () => {
    const user = userEvent.setup();
    await renderWithRouter(() => <Form />);

    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    await user.click(screen.getByRole("button", { name: "Edit" }));
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });
});
