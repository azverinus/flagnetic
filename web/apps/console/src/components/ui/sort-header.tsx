import { Trans } from "@lingui/react/macro";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, ChevronDownIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** An order a column offers: the value the address holds and the words for it. */
export type SortChoice = { value: string; label: string };

export type SortHeaderProps = {
  /** The column's header, such as "Updated". */
  label: string;
  /**
   * The orders the column offers: one makes the header a button, several a
   * menu, such as a column showing a name and a key.
   */
  choices: readonly SortChoice[];
  /** The order in force, which the column holds when it is one of `choices`. */
  value: string | undefined;
  /** Which way the order in force runs, for the arrow beside the header. */
  direction: "ascending" | "descending";
  onSort: (value: string) => void;
};

/**
 * A column header that orders a list by its column: a button, or a menu
 * when the column can be ordered more than one way. An arrow shows the
 * column holding the order; the table marks that header as sorted for a
 * screen reader through its `sorted` prop.
 */
export function SortHeader({ label, choices, value, direction, onSort }: SortHeaderProps) {
  const held = choices.some((choice) => choice.value === value);
  let Arrow = ArrowUpDownIcon;
  if (held) Arrow = direction === "ascending" ? ArrowUpIcon : ArrowDownIcon;
  const arrow = (
    <Arrow aria-hidden className={held ? "text-foreground" : "text-muted-foreground/60"} />
  );
  const className = "-ml-2 h-7 px-2 text-[13px] text-muted-foreground hover:text-foreground";

  if (choices.length === 1) {
    const [only] = choices as [SortChoice];
    return (
      <Button variant="ghost" size="sm" className={className} onClick={() => onSort(only.value)}>
        {label}
        {arrow}
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className={className}>
          {label}
          {held ? arrow : <ChevronDownIcon aria-hidden className="text-muted-foreground/60" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>
          <Trans>Sort by</Trans>
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={held ? value : ""} onValueChange={onSort}>
          {choices.map((choice) => (
            <DropdownMenuRadioItem key={choice.value} value={choice.value}>
              {choice.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
