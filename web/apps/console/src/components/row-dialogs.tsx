import { Trans, useLingui } from "@lingui/react/macro";
import type { QueryKey } from "@tanstack/react-query";
import type { RowData } from "@tanstack/react-table";
import { EllipsisIcon, type LucideIcon } from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useId, useRef } from "react";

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
import { opensRow } from "@/components/ui/row-open";
import { cn } from "@/lib/cn";
import type { TableColumn } from "@/components/ui/table";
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
  /** Whether the action opens what the row is about, so a click anywhere in the row does it too. */
  opens?: boolean;
};

/**
 * One action of a row, as an icon button, in the column `withRowActions`
 * adds only for a caller holding the permission the actions need.
 */
export function RowAction({ label, icon: Icon, onClick, refused, opens = false }: RowActionProps) {
  const button = (
    <Button
      {...(opens ? opensRow : undefined)}
      variant="ghost"
      size="icon"
      aria-label={label}
      onClick={onClick}
    >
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
  /** What names the row, such as its key; the menu's button is "Actions for" it. */
  name: string;
  /** The row's actions, each a `RowMenuItem`. */
  children: ReactNode;
};

/**
 * A row's actions behind one "⋯" button, in the column `withRowActions`
 * adds: the table keeps one quiet control per row however many actions
 * it has, and each action keeps the name that says which row it acts on.
 */
export function RowMenu({ name, children }: RowMenuProps) {
  const { t } = useLingui();
  const trigger = useRef<HTMLButtonElement>(null);
  // The item chosen, run once the menu has closed. Run while its item still
  // had focus, a dialog it opens would take the vanishing item for its
  // opener and, on closing, leave focus on the page's body; run after the
  // menu's button has focus again, the dialog gives focus back to it.
  const chosen = useRef<(() => void) | null>(null);
  const choose = useCallback((action: () => void) => {
    chosen.current = action;
  }, []);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="ghost" size="icon" aria-label={t`Actions for ${name}`}>
          <EllipsisIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          const action = chosen.current;
          if (!action) return;
          chosen.current = null;
          event.preventDefault();
          trigger.current?.focus();
          action();
        }}
      >
        <ChooseContext.Provider value={choose}>{children}</ChooseContext.Provider>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// How a `RowMenuItem` runs its action: deferred by the `RowMenu` around it
// until the menu has closed, at once outside one.
const ChooseContext = createContext<(action: () => void) => void>((action) => action());

export type RowMenuItemProps = {
  /** The action's accessible name, naming the row, such as "Revoke fn_scim_ab12". */
  label: string;
  /** The action as the menu shows it, such as "Revoke"; the row is already in view. */
  children: ReactNode;
  icon?: LucideIcon;
  onSelect: () => void;
  /** An action that destroys or takes away something, shown in the destructive colour. */
  destructive?: boolean;
  /**
   * Why the row's server refuses this action whoever asks. The item stays
   * in the menu, marked disabled rather than made disabled, so the keyboard
   * still reaches it and its reason; choosing it does nothing.
   */
  refused?: string;
};

/** One action of a row's `RowMenu`. */
export function RowMenuItem({
  label,
  children,
  icon: Icon,
  onSelect,
  destructive = false,
  refused,
}: RowMenuItemProps) {
  const choose = useContext(ChooseContext);
  const reason = useId();
  return (
    <DropdownMenuItem
      aria-label={label}
      aria-disabled={refused ? true : undefined}
      aria-describedby={refused ? reason : undefined}
      title={refused}
      onSelect={(event) => {
        if (refused) {
          event.preventDefault();
          return;
        }
        choose(onSelect);
      }}
      className={cn(
        destructive && "text-destructive focus:text-destructive",
        refused && "opacity-50",
      )}
    >
      {Icon ? <Icon aria-hidden /> : null}
      {children}
      {refused ? (
        <span id={reason} className="sr-only">
          {refused}
        </span>
      ) : null}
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
