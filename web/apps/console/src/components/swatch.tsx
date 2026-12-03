import { cn } from "@/lib/cn";

/**
 * One grey per series, such as a variation in its flag's or its
 * experiment's order, each stepped for its theme so neighbours stay apart
 * in both. The first four are the console's series tokens, the colours a
 * `SplitBar` paints its parts in, so a bar, a table's dots and a chart
 * agree; a ninth series and on share the muted ink. The numbers beside
 * every bar carry the values, so no colour has to be told apart to read
 * them. Tailwind reads class names literally, so each pair is spelled out.
 */
/* eslint-disable lingui/no-unlocalized-strings -- class names, not text */
const swatchClassNames = [
  "bg-series-1",
  "bg-series-2",
  "bg-series-3",
  "bg-series-4",
  "bg-[oklch(0.3_0_0)] dark:bg-[oklch(0.55_0_0)]",
  "bg-[oklch(0.65_0_0)] dark:bg-[oklch(0.35_0_0)]",
  "bg-[oklch(0.85_0_0)] dark:bg-[oklch(0.7_0_0)]",
  "bg-[oklch(0.47_0_0)] dark:bg-[oklch(0.87_0_0)]",
];
/* eslint-enable lingui/no-unlocalized-strings */

/** The background of the series at an index. */
export const swatchOf = (index: number) => swatchClassNames[index] ?? "bg-muted-foreground";

/** The series' colour as a legend shows it, beside its name. */
export function Swatch({ index }: { index: number }) {
  return <span aria-hidden className={cn("size-2.5 shrink-0 rounded-sm", swatchOf(index))} />;
}
