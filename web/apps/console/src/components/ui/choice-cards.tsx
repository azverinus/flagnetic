import { type ReactNode, useId } from "react";

import { cn } from "@/lib/cn";

export type ChoiceCard = {
  value: string;
  title: ReactNode;
  description: ReactNode;
  /** A mark before the title, which names the choice in words. */
  icon?: ReactNode;
  /** A badge after the title, such as Experimental. */
  badge?: ReactNode;
  disabled?: boolean;
};

/** Cards of one choice that belong together, under a heading of their own. */
export type ChoiceCardGroup = { label: ReactNode; options: readonly ChoiceCard[] };

export type ChoiceCardsProps = {
  /** The question the cards answer, such as "Kind", as the group's legend. */
  label: ReactNode;
  /** A sentence under the legend. */
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  /** The cards, or groups of them where one list would be long; it stays one choice. */
  options: readonly ChoiceCard[] | readonly ChoiceCardGroup[];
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
  const cards = (choices: readonly ChoiceCard[]) => (
    <div
      className={cn(
        "grid gap-3",
        columns === 2 && "sm:grid-cols-2",
        columns === 3 && "sm:grid-cols-3",
      )}
    >
      {choices.map((option) => (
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
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium [&>svg]:size-4 [&>svg]:shrink-0">
            {option.icon}
            {option.title}
            {option.badge}
          </span>
          <span className="text-xs text-muted-foreground">{option.description}</span>
        </label>
      ))}
    </div>
  );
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
      {grouped(options) ? (
        <div className="flex flex-col gap-4">
          {options.map((group, index) => (
            <div
              key={index}
              role="group"
              aria-labelledby={`${name}-${index}`}
              className="flex min-w-0 flex-col gap-2"
            >
              <p id={`${name}-${index}`} className="text-sm text-muted-foreground">
                {group.label}
              </p>
              {cards(group.options)}
            </div>
          ))}
        </div>
      ) : (
        cards(options)
      )}
    </fieldset>
  );
}

function grouped(
  options: readonly ChoiceCard[] | readonly ChoiceCardGroup[],
): options is readonly ChoiceCardGroup[] {
  return options.some((option) => "options" in option);
}
