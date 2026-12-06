import { Trans } from "@lingui/react/macro";
import {
  type ColumnDef,
  flexRender,
  type RowData,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { type HTMLAttributes, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { rowOpenProps } from "@/components/ui/row-open";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";

// The console's tables only lay rows out: the API sorts, filters and pages
// them, so the tables register no features of their own.
const features = tableFeatures({});

/** A column of a {@link Table} listing rows of `T`. */
export type TableColumn<T extends RowData> = ColumnDef<typeof features, T, unknown>;

export type TableProps<T extends RowData> = {
  columns: TableColumn<T>[];
  data: readonly T[];
  /** What the table lists, for a screen reader; shown above it unless hidden. */
  caption: ReactNode;
  hideCaption?: boolean;
  /**
   * Keeps the first column, the row's name, in view while the rest scrolls,
   * at every width. Without it a table of more than four columns still
   * does so under 640 px.
   */
  stickyFirstColumn?: boolean;
  loading?: boolean;
  /** Shown in place of the rows when there are none. */
  empty?: ReactNode;
  getRowId?: (row: T, index: number) => string;
  /**
   * The column the rows are ordered by, by its id, and which way: its
   * header is marked as sorted for a screen reader. The order itself is
   * the API's; a header offers to change it through `SortHeader`.
   */
  sorted?: { column: string; direction: "ascending" | "descending" };
  /**
   * What a row's element carries besides the table's own, such as the
   * handlers that make it a drop target, and a class marking its state.
   */
  rowProps?: (row: T, index: number) => HTMLAttributes<HTMLTableRowElement>;
  className?: string;
};

/**
 * The first column held in view: above the scrolled cells, on the surface
 * they pass under.
 */
const stickyClassName = "sticky left-0 z-[1] bg-inherit";

/** The same, only on a phone, where a table of many columns has to scroll. */
const stickyNarrowClassName = "max-sm:sticky max-sm:left-0 max-sm:z-[1] max-sm:bg-inherit";

/**
 * How wide the held first column's cells may grow: held in view, a long
 * name would otherwise cover the columns scrolling under it. It stays
 * under half the table's narrowest width at each breakpoint, so a column
 * scrolled to the middle is never under it. The cell's content cuts what
 * does not fit (`truncate`).
 */
const heldWidthClassName = "max-w-28 md:max-w-40 lg:max-w-64 xl:max-w-80";

/**
 * The same, only on a phone, for a table that did not choose which column
 * to hold: its first column may be text that never wraps, such as a time,
 * so the bound also cuts it instead of letting it spill over the next.
 * The padding, taken back by the margin, leaves room inside the cut for
 * the focus ring a link in the cell draws around itself.
 */
const heldNarrowWidthClassName = "max-sm:max-w-28 max-sm:truncate max-sm:-m-1 max-sm:p-1";

/** A table with more columns than this keeps its first column in view under 640 px. */
const wideTable = 4;

/** How many placeholder rows a loading table shows. */
const loadingRows = 3;

/**
 * A table of rows on TanStack Table. It scrolls sideways inside its own
 * positioned wrapper, so neither a wide row nor a long caption can widen
 * the page; while loading it shows placeholder rows and says it is busy,
 * and without rows it shows what would be here. While it is wider than its
 * wrapper the wrapper takes the keyboard focus, named by the caption, so a
 * keyboard user can scroll rows that hold nothing focusable. A row whose
 * link or button carries `opensRow` opens from a click anywhere in it.
 */
export function Table<T extends RowData>({
  columns,
  data,
  caption,
  hideCaption = false,
  stickyFirstColumn = false,
  loading = false,
  empty,
  getRowId,
  sorted,
  rowProps,
  className,
}: TableProps<T>) {
  const table = useTable({
    features,
    columns,
    data: data as T[],
    getRowId,
  });
  const width = table.getAllLeafColumns().length;
  const sticky = (index: number) => {
    if (index !== 0) return undefined;
    if (stickyFirstColumn) return stickyClassName;
    return width > wideTable ? stickyNarrowClassName : undefined;
  };
  const heldWidth = (index: number) => {
    if (index !== 0) return undefined;
    if (stickyFirstColumn) return heldWidthClassName;
    return width > wideTable ? heldNarrowWidthClassName : undefined;
  };

  const wrapper = useRef<HTMLDivElement>(null);
  const captionId = useId();
  const [scrolls, setScrolls] = useState(false);
  const [shownWidth, setShownWidth] = useState<number>();
  useEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    const measure = () => {
      setScrolls(element.scrollWidth > element.clientWidth);
      setShownWidth(element.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={wrapper}
      className={cn("relative w-full max-w-full min-w-0 overflow-x-auto", className)}
      {...(scrolls ? { role: "region", tabIndex: 0, "aria-labelledby": captionId } : {})}
    >
      <table
        aria-busy={loading || undefined}
        className="w-full border-collapse text-sm tabular-nums"
      >
        <caption
          id={captionId}
          className={cn("pb-2 text-left text-sm text-muted-foreground", hideCaption && "sr-only")}
        >
          {caption}
        </caption>
        <thead>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id} className="border-b bg-raised">
              {group.headers.map((header, index) => (
                <th
                  key={header.id}
                  scope="col"
                  aria-sort={sorted?.column === header.column.id ? sorted.direction : undefined}
                  className={cn(
                    "h-9 px-3 text-left align-middle text-[13px] font-medium whitespace-nowrap text-muted-foreground",
                    sticky(index),
                  )}
                >
                  {header.isPlaceholder
                    ? null
                    : flexRender(header.column.columnDef.header, header.getContext())}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {loading ? (
            Array.from({ length: loadingRows }, (_, row) => (
              <tr key={row} className="border-b bg-card">
                {Array.from({ length: width }, (_, cell) => (
                  <td key={cell} className={cn("px-3 py-3", sticky(cell))}>
                    <Skeleton className="h-4 w-24" />
                  </td>
                ))}
              </tr>
            ))
          ) : table.getRowModel().rows.length === 0 ? (
            <tr>
              <td colSpan={width} className="p-0">
                {/* Held at the left of the part in view and as wide as it,
                    so a table wider than its card still centres the text
                    where it can be read. */}
                <div
                  className="sticky left-0 px-3 py-8 text-center text-muted-foreground"
                  style={scrolls && shownWidth ? { width: shownWidth } : undefined}
                >
                  {empty ?? <Trans>Nothing here yet.</Trans>}
                </div>
              </td>
            </tr>
          ) : (
            table.getRowModel().rows.map((row) => {
              const extra = rowProps?.(row.original, row.index) ?? {};
              return (
                <tr
                  key={row.id}
                  {...rowOpenProps}
                  {...extra}
                  className={cn(
                    "group/row border-b bg-card hover:bg-raised",
                    rowOpenProps.className,
                    extra.className,
                  )}
                >
                  {row.getAllCells().map((cell, index) => (
                    <td key={cell.id} className={cn("h-11 px-3 py-2 align-middle", sticky(index))}>
                      {heldWidth(index) ? (
                        <div className={cn("min-w-0", heldWidth(index))}>
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </div>
                      ) : (
                        flexRender(cell.column.columnDef.cell, cell.getContext())
                      )}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
      {loading ? (
        <span role="status" className="sr-only">
          <Trans>Loading…</Trans>
        </span>
      ) : null}
    </div>
  );
}
