import { type ReactNode, useId } from "react";

import { cn } from "@/lib/cn";

export type ChoiceCard = {
  value: string;
  title: ReactNode;
  description: ReactNode;
  disabled?: boolean;
};

export type ChoiceCardsProps = {
  /** The question the cards answer, such as "Kind", as the group's legend. */
  label: ReactNode;
  /** A sentence under the legend. */
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  options: readonly ChoiceCard[];
  /** Cards side by side from a small screen up; one under another below it. */
  columns?: 1 | 2 | 3;
  className?: string;
};

/**
 * One choice among a few that each need a sentence, as cards with a
 * title and a description: radio buttons in every respect, the chosen
 * card outlined in the foreground colour.
 */
export function ChoiceCards({
  label,
  hint,
  value,
  onChange,
  options,
  columns = 1,
  className,
}: ChoiceCardsProps) {
  const name = useId();
  const hintId = useId();
  return (
    <fieldset
      aria-describedby={hint ? hintId : undefined}
      className={cn("flex min-w-0 flex-col gap-2", className)}
    >
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      {hint ? (
        <p id={hintId} className="-mt-2 text-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}
      <div
        className={cn(
          "grid gap-3",
          columns === 2 && "sm:grid-cols-2",
          columns === 3 && "sm:grid-cols-3",
        )}
      >
        {options.map((option) => (
          <label
            key={option.value}
            className="relative flex cursor-pointer flex-col gap-1 rounded-lg border p-4 text-sm transition-colors hover:bg-accent/50 has-checked:border-foreground has-checked:bg-accent has-disabled:cursor-not-allowed has-disabled:opacity-50 has-focus-visible:ring-2 has-focus-visible:ring-ring"
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
              // Over the whole card rather than visually hidden, so a click
              // anywhere on the card lands on the radio itself.
              className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed"
            />
            <span className="font-medium">{option.title}</span>
            <span className="text-xs text-muted-foreground">{option.description}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
