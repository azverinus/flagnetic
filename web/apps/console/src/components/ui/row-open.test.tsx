import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { opensRow } from "@/components/ui/row-open";
import { Table, type TableColumn } from "@/components/ui/table";
import { renderWithProviders } from "@/test/render";

type Row = { key: string; opens: boolean };

/** A table whose first column opens the row, beside plain text, a control and what a row opened. */
function table(onOpen: (event: React.MouseEvent) => void, onOther = vi.fn()) {
  const columns: TableColumn<Row>[] = [
    {
      id: "key",
      header: "Key",
      cell: ({ row }) =>
        row.original.opens ? (
          <a
            {...opensRow}
            href={`/flags/${row.original.key}`}
            onClick={(event) => {
              event.preventDefault();
              onOpen(event);
            }}
          >
            {row.original.key}
          </a>
        ) : (
          row.original.key
        ),
    },
    { id: "note", header: "Note", cell: ({ row }) => `about ${row.original.key}` },
    {
      id: "other",
      header: "Other",
      cell: ({ row }) => (
        <>
          <button type="button" onClick={onOther}>
            Delete {row.original.key}
          </button>
          {createPortal(<p>menu of {row.original.key}</p>, document.body)}
        </>
      ),
    },
  ];
  return renderWithProviders(
    <Table
      caption="Flags"
      columns={columns}
      data={[
        { key: "checkout", opens: true },
        { key: "billing", opens: false },
      ]}
    />,
  );
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

describe("a row that opens from anywhere in it", () => {
  it("presses its link, which then holds the focus", async () => {
    const onOpen = vi.fn();
    table(onOpen);
    await userEvent.click(screen.getByText("about checkout"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "checkout" })).toHaveFocus();
  });

  it("opens once from the link itself", async () => {
    const onOpen = vi.fn();
    table(onOpen);
    await userEvent.click(screen.getByRole("link", { name: "checkout" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("leaves the clicks of its other controls, and of what they opened, alone", async () => {
    const onOpen = vi.fn();
    const onOther = vi.fn();
    table(onOpen, onOther);
    await userEvent.click(screen.getByRole("button", { name: "Delete checkout" }));
    await userEvent.click(screen.getByText("menu of checkout"));
    expect(onOther).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("does not open while text in it is being selected", () => {
    const onOpen = vi.fn();
    table(onOpen);
    const note = screen.getByText("about checkout");
    window.getSelection()!.selectAllChildren(note);
    fireEvent.click(note);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("hands the modifier keys on, so the link opens in a new tab", () => {
    const onOpen = vi.fn();
    table(onOpen);
    fireEvent.click(screen.getByText("about checkout"), { metaKey: true });
    expect(onOpen.mock.calls[0]![0]).toMatchObject({ metaKey: true, ctrlKey: false });
  });

  it("opens the link in a new tab on the middle button only", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    table(vi.fn());
    const aux = (button: number) =>
      fireEvent(
        screen.getByText("about checkout"),
        new MouseEvent("auxclick", { bubbles: true, button }),
      );
    aux(2);
    expect(open).not.toHaveBeenCalled();
    aux(1);
    expect(open).toHaveBeenCalledWith(
      expect.stringMatching(/\/flags\/checkout$/),
      "_blank",
      "noopener",
    );
  });

  it("does nothing in a row that opens nothing", async () => {
    const onOpen = vi.fn();
    table(onOpen);
    await userEvent.click(screen.getByText("about billing"));
    expect(onOpen).not.toHaveBeenCalled();
  });
});
