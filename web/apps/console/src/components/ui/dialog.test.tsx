import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { Button } from "./button";
import { Dialog, DialogActions, type DialogSize } from "./dialog";
import { DialogForm } from "./dialog-form";
import { Sheet } from "./sheet";

function Opener({ dismissible = true, sheet = false }: { dismissible?: boolean; sheet?: boolean }) {
  const [open, setOpen] = useState(false);
  const body = (
    <>
      <input aria-label="Name" />
      <Button onClick={() => setOpen(false)}>Done</Button>
    </>
  );
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      {sheet ? (
        <Sheet open={open} onOpenChange={setOpen} title="Edit environment">
          {body}
        </Sheet>
      ) : (
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title="Rename project"
          description="Its key stays the same."
          dismissible={dismissible}
        >
          {body}
        </Dialog>
      )}
    </>
  );
}

beforeEach(() => activateForTests("en"));

describe("a dialog", () => {
  it("is named by its title and described by its description", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Opener />);

    await user.click(screen.getByRole("button", { name: "Open" }));

    const dialog = screen.getByRole("dialog", { name: "Rename project" });
    expect(dialog).toHaveAccessibleDescription("Its key stays the same.");
  });

  it("moves focus in, closes on Escape and gives focus back to its opener", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Opener />);
    const opener = screen.getByRole("button", { name: "Open" });

    await user.click(opener);
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });

  it("starts on the first control to fill, not on the close button", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Opener />);

    await user.click(screen.getByRole("button", { name: "Open" }));

    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
  });

  it("passes over a read-only control and starts on the chosen option of a group", () => {
    renderWithProviders(
      <Dialog open onOpenChange={() => undefined} title="New provider">
        <input aria-label="Key" readOnly value="acme" />
        <fieldset>
          <input type="radio" name="kind" aria-label="OIDC" />
          <input type="radio" name="kind" aria-label="SAML" defaultChecked />
        </fieldset>
      </Dialog>,
    );

    expect(screen.getByRole("radio", { name: "SAML" })).toHaveFocus();
  });

  it("pins its actions to its very bottom while the body scrolls", () => {
    renderWithProviders(
      <Dialog open onOpenChange={() => undefined} title="New flag">
        <DialogActions>
          <Button>Create</Button>
        </DialogActions>
      </Dialog>,
    );

    // The body keeps its bottom padding clear of a sticky box, so the bar
    // sticks that far below the edge, or fields would show under it.
    const bar = screen.getByRole("button", { name: "Create" }).parentElement!;
    expect(bar).toHaveClass("sticky", "-bottom-6", "-mb-6", "max-sm:-bottom-4", "max-sm:-mb-4");
  });

  it("has a close button named for a screen reader", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Opener />);

    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("refuses Escape and offers no close button when it must be acted on", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Opener dismissible={false} />);

    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.keyboard("{Escape}");

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  });
});

describe("a dialog's size", () => {
  it.each<[DialogSize, string]>([
    ["md", "32rem"],
    ["lg", "42rem"],
    ["2xl", "48rem"],
  ])("%s is %s wide at most, inside a phone's width", (size, width) => {
    renderWithProviders(
      <Dialog open onOpenChange={() => undefined} title="Create flag" size={size}>
        body
      </Dialog>,
    );
    expect(screen.getByRole("dialog")).toHaveClass(`w-[min(${width},calc(100vw-2rem))]`);
  });
});

describe("a dialog's dismissal", () => {
  function Guarded({ dirty = false, form = false }: { dirty?: boolean; form?: boolean }) {
    const [open, setOpen] = useState(true);
    const [typed, setTyped] = useState("");
    return open ? (
      <Dialog open onOpenChange={setOpen} title="Create segment" dirty={form ? false : dirty}>
        {form ? (
          <DialogForm
            onSubmit={(event) => event.preventDefault()}
            onCancel={() => setOpen(false)}
            submitLabel="Create"
            dirty={typed !== ""}
          >
            <input aria-label="Name" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </DialogForm>
        ) : (
          <p>Body</p>
        )}
      </Dialog>
    ) : (
      <p>Closed</p>
    );
  }

  it("ignores a click outside it", async () => {
    // The page under a modal dialog takes no pointer events; the click is
    // what a stray one on the overlay sends.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderWithProviders(<Guarded />);

    await user.click(document.body);

    expect(screen.getByRole("dialog", { name: "Create segment" })).toBeInTheDocument();
  });

  it("closes on Escape at once while nothing was entered", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Guarded />);

    await user.keyboard("{Escape}");

    expect(await screen.findByText("Closed")).toBeInTheDocument();
  });

  it("asks before Escape discards what was entered, and keeps editing on the member's word", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Guarded dirty />);

    await user.keyboard("{Escape}");
    const ask = screen.getByRole("dialog", { name: "Discard changes?" });
    await user.click(within(ask).getByRole("button", { name: "Keep editing" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Discard changes?" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("dialog", { name: "Create segment" })).toBeInTheDocument();
  });

  it("closes only the question on a second Escape, leaving the dialog and its input", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Guarded form />);

    await user.type(screen.getByRole("textbox", { name: "Name" }), "beta");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Discard changes?" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("dialog", { name: "Create segment" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("beta");
  });

  it("asks before the close button discards, and closes on Discard", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Guarded dirty />);

    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Discard" }));

    expect(await screen.findByText("Closed")).toBeInTheDocument();
  });

  it("asks before a dirty form's Cancel discards what was typed", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Guarded form />);

    await user.type(screen.getByRole("textbox", { name: "Name" }), "beta");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByText("Closed")).toBeInTheDocument();
  });

  it("cancels a form with nothing typed at once", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Guarded form />);

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("Closed")).toBeInTheDocument();
  });

  it("asks on Escape once a form inside reports its input", async () => {
    const user = userEvent.setup();
    const closed = vi.fn();
    renderWithProviders(
      <Dialog open onOpenChange={closed} title="Create sink">
        <DialogForm onSubmit={() => undefined} onCancel={closed} submitLabel="Create" dirty>
          <p>Fields</p>
        </DialogForm>
      </Dialog>,
    );

    await user.keyboard("{Escape}");

    expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeInTheDocument();
    expect(closed).not.toHaveBeenCalled();
  });
});

describe("a sheet", () => {
  it("is a named modal panel that closes on Escape", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Opener sheet />);

    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("dialog", { name: "Edit environment" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
