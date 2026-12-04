import { Trans, useLingui } from "@lingui/react/macro";
import { ChevronDownIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import {
  EnvironmentChoices,
  EnvironmentName,
  type EnvironmentServing,
  type PickedEnvironment,
} from "@/components/ui/environment-picker";
import { Lamp } from "@/components/ui/lamp";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";

export type EnvironmentBarProps = {
  /** The project's environments, in the project's order. */
  environments: readonly PickedEnvironment[];
  /** The key of the environment in force. */
  value: string | undefined;
  onChange: (key: string) => void;
  /** The object's state in each environment, for a lamp on each chip. */
  states?: readonly EnvironmentServing[];
  /** The most chips shown before "More", however wide the bar is. */
  max?: number;
  /**
   * Shows every chip, wrapping onto more rows, and never "More": for a
   * short list the page has already narrowed, every one of which is to be
   * seen at once.
   */
  wrap?: boolean;
};

/** The space between two chips, in pixels: Tailwind's `gap-2`. */
const chipGap = 8;

/**
 * How many chips fit a bar of the given width, with "More" after them
 * whenever some are left out; never fewer than one, so the environment in
 * force always shows. `current`, the index of the environment in force,
 * takes the last place when it falls beyond the row, so the row is
 * measured with its width in that place.
 */
export function chipsThatFit(
  available: number,
  chips: readonly number[],
  more: number,
  current = -1,
): number {
  for (let count = chips.length; count > 1; count--) {
    let used = chipGap * (count - 1) + (count < chips.length ? chipGap + more : 0);
    for (let index = 0; index < count; index++) {
      const replaced = index === count - 1 && current >= count;
      used += chips[replaced ? current : index]!;
    }
    if (used <= available) return count;
  }
  return Math.min(1, chips.length);
}

/** The chip that opens the environments left out of the row, saying how many. */
function MoreLabel({ hidden }: { hidden: number }) {
  return <Trans>More ({hidden})</Trans>;
}

/**
 * The environments of an object as a row of chips in the project's order,
 * as many as fit the row, each with its lock and, where it applies, its
 * state lamp; the rest under "More (N)", a searchable list. The one in
 * force is pressed and is never left out: it takes the last place when it
 * would fall beyond the row. Choosing one is the page's to apply, through
 * the address, so a guard against leaving unsaved work sees it.
 */
export function EnvironmentBar({
  environments,
  value,
  onChange,
  states,
  max = 6,
  wrap = false,
}: EnvironmentBarProps) {
  const { t } = useLingui();
  const bar = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [fits, setFits] = useState<number | null>(null);

  // The chips are laid out once, unseen, at their natural width, and as
  // many are shown as fit the bar's width, which follows the window. A
  // browser that lays nothing out (width zero) shows `max`.
  useLayoutEffect(() => {
    const element = bar.current;
    const sizes = measure.current;
    if (!element || !sizes) return;
    const fit = () => {
      const available = element.clientWidth;
      if (available <= 0) {
        setFits(null);
        return;
      }
      const widths = Array.from(sizes.children, (child) => (child as HTMLElement).offsetWidth);
      const more = widths.pop() ?? 0;
      const current = environments.findIndex((environment) => environment.key === value);
      setFits(chipsThatFit(available, widths, more, current));
    };
    fit();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [environments, states, value]);

  const count = wrap
    ? environments.length
    : Math.max(1, Math.min(max, fits ?? max, environments.length));
  let shown = environments.slice(0, count);
  const current = environments.find((environment) => environment.key === value);
  if (current && !shown.includes(current)) shown = [...shown.slice(0, count - 1), current];
  const rest = environments.filter((environment) => !shown.includes(environment));

  const chip = (environment: PickedEnvironment) => {
    const state = states?.find((entry) => entry.environment === environment.key);
    return (
      <>
        <EnvironmentName environment={environment} />
        {state ? (
          <>
            {" "}
            <Lamp on={state.on} className="text-xs" />
          </>
        ) : null}
      </>
    );
  };
  const chipClassName =
    "inline-flex h-8 max-w-48 shrink-0 items-center gap-2 rounded-md border px-3 text-sm whitespace-nowrap transition-colors hover:bg-muted";

  return (
    <div ref={bar} className="relative min-w-0">
      <div role="group" aria-label={t`Environment`} className="flex flex-wrap items-center gap-2">
        {shown.map((environment) => {
          const pressed = environment.key === value;
          return (
            <button
              key={environment.key}
              type="button"
              aria-pressed={pressed}
              onClick={() => {
                if (!pressed) onChange(environment.key);
              }}
              className={cn(
                chipClassName,
                pressed ? "border-foreground bg-muted font-medium" : "bg-transparent",
              )}
            >
              {chip(environment)}
            </button>
          );
        })}
        {rest.length > 0 ? (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <button type="button" className={cn(chipClassName, "bg-transparent")}>
                <MoreLabel hidden={rest.length} />
                <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-72 p-1">
              <EnvironmentChoices
                environments={rest}
                value={value}
                label={t`More environments`}
                states={states}
                onChoose={(key) => {
                  setOpen(false);
                  if (key !== value) onChange(key);
                }}
              />
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
      {/* Every chip at its natural width, unseen and out of the page's flow, for the fit above. */}
      <div
        aria-hidden
        inert
        className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
      >
        <div ref={measure} className="flex w-max gap-2">
          {environments.map((environment) => (
            <span key={environment.key} className={cn(chipClassName, "font-medium")}>
              {chip(environment)}
            </span>
          ))}
          <span className={chipClassName}>
            <MoreLabel hidden={environments.length} />
            <ChevronDownIcon aria-hidden className="size-3.5" />
          </span>
        </div>
      </div>
    </div>
  );
}
