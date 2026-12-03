import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Trash2Icon } from "lucide-react";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
  it("opens from a button naming the row and acts by the item's own name", async () => {
    const edit = vi.fn();
    const remove = vi.fn();
    renderWithProviders(
      <RowMenu label="Actions for staging">
        <RowMenuItem label="Edit staging" onSelect={edit}>
          Edit
        </RowMenuItem>
        <RowMenuItem label="Delete staging" destructive onSelect={remove}>
          Delete
        </RowMenuItem>
      </RowMenu>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Actions for staging" }));
    const item = screen.getByRole("menuitem", { name: "Delete staging" });
    expect(item).toHaveTextContent("Delete");
    await userEvent.click(item);

    expect(remove).toHaveBeenCalledOnce();
    expect(edit).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
