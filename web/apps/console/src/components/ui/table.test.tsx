import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { TableColumn } from "@/components/ui/table";
import { renderWithProviders } from "@/test/render";

import { Table } from "./table";

type Row = { key: string; name: string };
const columns: TableColumn<Row>[] = [
  { accessorKey: "key", header: "Key" },
  { accessorKey: "name", header: "Name" },
];
const rows: Row[] = [
  { key: "checkout", name: "Checkout" },
  { key: "billing", name: "Billing" },
];

describe("a table", () => {
  it("puts its header on the raised surface, sets figures tabular and keeps rows 44 px", () => {
    renderWithProviders(<Table caption="Projects" columns={columns} data={rows} />);

    const table = screen.getByRole("table", { name: "Projects" });
    expect(table).toHaveClass("tabular-nums");
    expect(within(table).getAllByRole("row")[0]).toHaveClass("bg-raised");
    expect(within(table).getByRole("cell", { name: "Billing" })).toHaveClass("h-11");
    expect(within(table).getAllByRole("row")[1]).toHaveClass("hover:bg-raised");
  });

  it("gives each row what the screen asks for it, keeping its own classes", () => {
    renderWithProviders(
      <Table
        caption="Projects"
        columns={columns}
        data={rows}
        rowProps={(row, index) => ({
          "aria-current": index === 1 ? "true" : undefined,
          className: row.key === "checkout" ? "opacity-50" : undefined,
        })}
      />,
    );

    const [, checkout, billing] = within(screen.getByRole("table")).getAllByRole("row");
    expect(checkout).toHaveClass("opacity-50", "bg-card");
    expect(checkout).not.toHaveAttribute("aria-current");
    expect(billing).toHaveAttribute("aria-current", "true");
    expect(billing).not.toHaveClass("opacity-50");
  });

  it("is named by its caption, with column headers and one row per item", () => {
    renderWithProviders(<Table caption="Projects" columns={columns} data={rows} />);

    const table = screen.getByRole("table", { name: "Projects" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Key", "Name"]);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByRole("cell", { name: "Billing" })).toBeInTheDocument();
  });

  it("scrolls inside its own positioned wrapper, so it cannot widen the page", () => {
    renderWithProviders(<Table caption="Projects" columns={columns} data={rows} />);

    const wrapper = screen.getByRole("table").parentElement!;
    expect(wrapper).toHaveClass("relative", "overflow-x-auto", "max-w-full");
  });

  it("takes the keyboard focus, named by its caption, while it is wider than its wrapper", () => {
    const widths = { scrollWidth: 900, clientWidth: 400 };
    const scrollWidth = vi
      .spyOn(HTMLElement.prototype, "scrollWidth", "get")
      .mockImplementation(() => widths.scrollWidth);
    const clientWidth = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(() => widths.clientWidth);
    try {
      renderWithProviders(<Table caption="Projects" columns={columns} data={rows} />);

      const region = screen.getByRole("region", { name: "Projects" });
      expect(region).toHaveAttribute("tabindex", "0");
      expect(region).toContainElement(screen.getByRole("table"));
    } finally {
      scrollWidth.mockRestore();
      clientWidth.mockRestore();
    }
  });

  it("centres what would be here in the part in view while the table is wider", () => {
    const scrollWidth = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(900);
    const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    try {
      renderWithProviders(
        <Table caption="Projects" columns={columns} data={[]} empty="No projects yet." />,
      );

      const message = screen.getByText("No projects yet.");
      expect(message).toHaveClass("sticky", "left-0", "text-center");
      expect(message).toHaveStyle({ width: "400px" });
    } finally {
      scrollWidth.mockRestore();
      clientWidth.mockRestore();
    }
  });

  it("is no tab stop while everything fits", () => {
    renderWithProviders(<Table caption="Projects" columns={columns} data={rows} />);

    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("keeps the first column in view when asked", () => {
    renderWithProviders(
      <Table caption="Projects" columns={columns} data={rows} stickyFirstColumn />,
    );

    expect(screen.getByRole("columnheader", { name: "Key" })).toHaveClass("sticky", "left-0");
    expect(screen.getByRole("cell", { name: "checkout" })).toHaveClass("sticky");
    expect(screen.getByRole("cell", { name: "Checkout" })).not.toHaveClass("sticky");
    // Held in view, the column is bounded, so a long name cannot cover the rest.
    expect(screen.getByRole("cell", { name: "checkout" }).firstElementChild).toHaveClass(
      "max-w-28",
    );
    expect(screen.getByRole("cell", { name: "Checkout" }).firstElementChild).toBeNull();
  });

  it("says what would be here when there are no rows", () => {
    renderWithProviders(
      <Table caption="Projects" columns={columns} data={[]} empty="No projects yet." />,
    );

    const cell = screen.getByRole("cell", { name: "No projects yet." });
    expect(cell).toHaveAttribute("colspan", "2");
  });

  it("is busy while loading, and says so to a screen reader", () => {
    renderWithProviders(<Table caption="Projects" columns={columns} data={[]} loading />);

    expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
    expect(screen.queryByText("Nothing here yet.")).not.toBeInTheDocument();
  });

  it("can hide its caption from sight but not from a screen reader", () => {
    renderWithProviders(<Table caption="Projects" hideCaption columns={columns} data={rows} />);

    expect(screen.getByText("Projects")).toHaveClass("sr-only");
    expect(screen.getByRole("table", { name: "Projects" })).toBeInTheDocument();
  });

  it("keeps the first column in view under 640 px only when it has more than four columns", () => {
    const five: TableColumn<Row>[] = ["a", "b", "c", "d", "e"].map((id) => ({
      id,
      accessorFn: (row: Row) => `${id}:${row.key}`,
      header: id,
    }));
    renderWithProviders(<Table caption="Wide" columns={five} data={rows} />);
    expect(screen.getByRole("columnheader", { name: "a" })).toHaveClass("max-sm:sticky");
    expect(screen.getByRole("columnheader", { name: "a" })).not.toHaveClass("sticky");
    expect(screen.getByRole("columnheader", { name: "b" })).not.toHaveClass("max-sm:sticky");
    // Bounded on a phone, a held cell cuts what does not fit instead of
    // spilling over the column that scrolls under it, and keeps room inside
    // the cut for the focus ring of a link in it.
    expect(screen.getByRole("cell", { name: "a:checkout" }).firstElementChild).toHaveClass(
      "max-sm:max-w-28",
      "max-sm:truncate",
      "max-sm:p-1",
    );
  });

  it("leaves a table of four columns or fewer unpinned", () => {
    renderWithProviders(<Table caption="Narrow" columns={columns} data={rows} />);
    expect(screen.getByRole("columnheader", { name: "Key" })).not.toHaveClass("max-sm:sticky");
  });
});

describe("a sorted table", () => {
  it("marks the header of the column the rows are ordered by, and no other", () => {
    renderWithProviders(
      <Table
        caption="Projects"
        columns={columns}
        data={rows}
        sorted={{ column: "name", direction: "descending" }}
      />,
    );

    expect(screen.getByRole("columnheader", { name: "Name" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    expect(screen.getByRole("columnheader", { name: "Key" })).not.toHaveAttribute("aria-sort");
  });
});
