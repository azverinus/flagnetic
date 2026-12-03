import { useNavigate, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

export type SegmentedOption = {
  /** The value the search parameter takes for this choice. */
  value: string;
  label: ReactNode;
};

export type SegmentedControlProps = {
  /** What the choice is called for a screen reader, such as "View". */
  label: string;
  /** Two to four choices, the default first. */
  options: readonly SegmentedOption[];
  /**
   * The search parameter that holds the choice, so a link opens it. The
   * first choice is the plain address: choosing it removes the parameter.
   * A change replaces the history entry and drops `resets`.
   */
  param?: string;
  /** Other parameters a change drops, such as a page's cursor; `cursor` by default. */
  resets?: readonly string[];
  /** The choice and how to make another, for a choice that is not one search parameter. */
  value?: string;
  onValueChange?: (value: string) => void;
  className?: string;
};

/**
 * Two to four views of one list (All, Stale, Archived) or ways to show the
 * same thing (Chart, Table), side by side as toggle buttons: the one in
 * force is pressed. It sits in the toolbar's row, and its choice is in the
 * address.
 */
export function SegmentedControl(props: SegmentedControlProps) {
  return props.onValueChange ? (
    <Segments {...props} value={props.value} onValueChange={props.onValueChange} />
  ) : (
    <SearchSegments {...props} />
  );
}

function SearchSegments({
  param = "view",
  resets = ["cursor"],
  options,
  ...rest
}: SegmentedControlProps) {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const first = options[0]?.value ?? "";
  return (
    <Segments
      {...rest}
      options={options}
      value={search[param]}
      onValueChange={(next) =>
        void navigate({
          to: ".",
          search: (prev: Record<string, unknown>) => ({
            ...prev,
            ...Object.fromEntries(resets.map((reset) => [reset, undefined])),
            [param]: next === first ? undefined : next,
          }),
          replace: true,
        } as never)
      }
    />
  );
}

function Segments({
  label,
  options,
  value: asked,
  onValueChange,
  className,
}: Pick<SegmentedControlProps, "label" | "options" | "className"> & {
  value: unknown;
  onValueChange: (value: string) => void;
}) {
  const first = options[0]?.value ?? "";
  const value = options.some((option) => option.value === asked) ? (asked as string) : first;
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "inline-flex h-8 w-max items-center gap-1 rounded-md bg-muted p-0.5",
        className,
      )}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => {
            if (option.value !== value) onValueChange(option.value);
          }}
          className="inline-flex h-7 items-center rounded-sm px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm dark:aria-pressed:bg-foreground/10"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
