import { Trans } from "@lingui/react/macro";
import type { QueryKey } from "@tanstack/react-query";
import type { RowData } from "@tanstack/react-table";
import { EllipsisIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { DisabledAction } from "@/components/can";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { TableColumn } from "@/components/ui/table";
import { cn } from "@/lib/cn";
import { useListMutation } from "@/lib/mutations";

/**
 * A table's columns, followed by the column of each row's actions for a
 * caller holding the permission they need. A caller without it gets no
 * column rather than an empty one, so a list does not fill up with what
 * cannot be done; the screen's primary action says why instead. Call it
 * where the columns are memoized: a cell renderer that changed identity
 * would remount its row's buttons, and a dialog could not give focus back.
 */
export function withRowActions<Row extends RowData>(
  columns: TableColumn<Row>[],
  held: boolean,
  actions: (row: Row) => ReactNode,
): TableColumn<Row>[] {
  if (!held) return columns;
  return [
    ...columns,
    {
      id: "actions",
      header: () => (
        <span className="sr-only">
          <Trans>Actions</Trans>
        </span>
      ),
      cell: ({ row }) => <div className="flex justify-end gap-1">{actions(row.original)}</div>,
    },
  ];
}

export type RowActionProps = {
  /** The action's accessible name, naming the row, such as "Delete staging". */
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  /** Why the row's server refuses this action whoever asks; the button is then shown off with it. */
  refused?: string;
};

/**
 * One action of a row, as an icon button, in the column `withRowActions`
 * adds only for a caller holding the permission the actions need.
 */
export function RowAction({ label, icon: Icon, onClick, refused }: RowActionProps) {
  const button = (
    <Button variant="ghost" size="icon" aria-label={label} onClick={onClick}>
      <Icon aria-hidden />
    </Button>
  );
  return refused === undefined ? (
    button
  ) : (
    <DisabledAction reason={refused}>{button}</DisabledAction>
  );
}

export type RowMenuProps = {
  /** The button's accessible name, naming the row, such as "Actions for staging". */
  label: string;
  /** The row's actions, each a `RowMenuItem`. */
  children: ReactNode;
};

/**
 * A row's actions behind one "⋯" button at the row's end, in the column
 * `withRowActions` adds, so a list shows its rows rather than a column of
 * icons. Each item keeps the name the action would have as a button of
 * its own, such as "Delete staging", so it is found the same way.
 */
export function RowMenu({ label, children }: RowMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={label}>
          <EllipsisIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

export type RowMenuItemProps = {
  /** The item's accessible name, naming the row, such as "Edit staging". */
  label: string;
  /** Whether the action destroys something, which colours it as such. */
  destructive?: boolean;
  onSelect: () => void;
  /** The word shown, such as "Edit"; the row is named by the menu's button. */
  children: ReactNode;
};

/** One action in a row's menu. */
export function RowMenuItem({ label, destructive = false, onSelect, children }: RowMenuItemProps) {
  return (
    <DropdownMenuItem
      aria-label={label}
      onSelect={onSelect}
      className={cn(destructive && "text-destructive focus:text-destructive")}
    >
      {children}
    </DropdownMenuItem>
  );
}

export type RowDialogProps<Row> = {
  /** The row the dialog is open for; none while it is closed. */
  row: Row | undefined;
  onClose: () => void;
  title: (row: Row) => string;
  /** The dialog's content for the row, mounted only while it is open. */
  children: (row: Row) => ReactNode;
};

/** A dialog opened for one row of a table, such as the form editing it. */
export function RowDialog<Row>({ row, onClose, title, children }: RowDialogProps<Row>) {
  return (
    <Dialog
      open={row !== undefined}
      onOpenChange={(open) => !open && onClose()}
      title={row === undefined ? "" : title(row)}
    >
      {row === undefined ? null : children(row)}
    </Dialog>
  );
}

export type DeleteRowDialogProps = {
  /** The key of the row to delete; none while the dialog is closed. */
  rowKey: string | undefined;
  onDone: () => void;
  title: (key: string) => string;
  confirmLabel: ReactNode;
  /** Whether the key must be typed out before the deletion is offered. */
  typeToConfirm?: boolean;
  remove: (key: string) => Promise<unknown>;
  /** The list the row is in, read again once it is gone. */
  list: QueryKey;
  /** The consequence of deleting it, said plainly. */
  children: (key: string) => ReactNode;
};

/**
 * The confirmation of deleting one row of a list, which explains a refusal
 * in place and keeps the dialog open until the member closes it.
 */
export function DeleteRowDialog({
  rowKey,
  onDone,
  title,
  confirmLabel,
  typeToConfirm = false,
  remove,
  list,
  children,
}: DeleteRowDialogProps) {
  const deletion = useListMutation(remove, list, onDone);
  const key = rowKey ?? "";
  return (
    <ConfirmDialog
      open={rowKey !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          deletion.reset();
          onDone();
        }
      }}
      title={title(key)}
      confirmLabel={confirmLabel}
      destructive
      pending={deletion.isPending}
      refusal={deletion.error}
      typeToConfirm={typeToConfirm ? key : undefined}
      onConfirm={() => deletion.mutate(key)}
    >
      {children(key)}
    </ConfirmDialog>
  );
}
