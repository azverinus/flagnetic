import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { Dialog } from "@/components/ui/dialog";
import { activateForTests, renderWithProviders } from "@/test/render";

import { RowAction, RowMenu, RowMenuItem } from "./row-dialogs";

beforeAll(() => activateForTests("en"));

describe("a row's action", () => {
  it("acts when clicked", async () => {
    const onClick = vi.fn();
    renderWithProviders(<RowAction label="Delete staging" icon={Trash2Icon} onClick={onClick} />);

    await userEvent.click(screen.getByRole("button", { name: "Delete staging" }));

    expect(onClick).toHaveBeenCalledOnce();
  });

  it("is shown off and does nothing where the server always refuses it", async () => {
    const onClick = vi.fn();
    renderWithProviders(
      <RowAction
        label="Delete production"
        icon={Trash2Icon}
        onClick={onClick}
        refused="Stop protecting it first."
      />,
    );

    const button = screen.getByRole("button", { name: "Delete production" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(button, { pointerEventsCheck: 0 });
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("a row's menu", () => {
  it("names its button and each item for the row, and runs the item chosen by keyboard", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <RowMenu name="staging">
        <RowMenuItem label="Delete staging" icon={Trash2Icon} destructive onSelect={onSelect}>
          Delete
        </RowMenuItem>
      </RowMenu>,
    );

    screen.getByRole("button", { name: "Actions for staging" }).focus();
    await user.keyboard("{Enter}");
    const item = await screen.findByRole("menuitem", { name: "Delete staging" });
    expect(item).toHaveTextContent("Delete");
    await waitFor(() => expect(item).toHaveFocus());
    await user.keyboard("{Enter}");

    await waitFor(() => expect(onSelect).toHaveBeenCalledOnce());
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("keeps an item the server always refuses reachable with its reason, and does nothing when it is chosen", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <RowMenu name="production">
        <RowMenuItem
          label="Delete production"
          icon={Trash2Icon}
          destructive
          onSelect={onSelect}
          refused="Stop protecting it first."
        >
          Delete
        </RowMenuItem>
      </RowMenu>,
    );

    screen.getByRole("button", { name: "Actions for production" }).focus();
    await user.keyboard("{Enter}");
    const item = await screen.findByRole("menuitem", { name: "Delete production" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleDescription("Stop protecting it first.");
    await waitFor(() => expect(item).toHaveFocus());
    await user.keyboard("{Enter}");

    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("gives focus back to its button when the dialog an item opened closes", async () => {
    const user = userEvent.setup();
    function Row() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <RowMenu name="staging">
            <RowMenuItem label="Delete staging" onSelect={() => setOpen(true)}>
              Delete
            </RowMenuItem>
          </RowMenu>
          <Dialog open={open} onOpenChange={setOpen} title="Delete staging">
            <p>Gone for good.</p>
          </Dialog>
        </>
      );
    }
    renderWithProviders(<Row />);
    const trigger = screen.getByRole("button", { name: "Actions for staging" });

    trigger.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Delete staging" })).toHaveFocus(),
    );
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Delete staging" });
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
