import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

import { Swatch, swatchOf } from "@/components/swatch";
import { OptionPicker } from "@/components/ui/option-picker";
import { formatDay, formatNumber, formatShortDay } from "@/i18n/format";
import { cn } from "@/lib/cn";
import { type DayRange, dayRanges, type StackedDays } from "@/lib/daily-counts";

/** Picking how many days, today's included, a chart of daily counts covers. */
export function DayRangePicker({
  value,
  onChange,
}: {
  value: DayRange;
  onChange: (days: DayRange) => void;
}) {
  const { t } = useLingui();
  return (
    <OptionPicker
      label={t`Range`}
      value={String(value)}
      options={dayRanges.map((days) => ({
        value: String(days),
        label: t`${plural(days, { one: "Last # day", other: "Last # days" })}`,
      }))}
      onChange={(next) => {
        const days = dayRanges.find((range) => String(range) === next);
        if (days !== undefined) onChange(days);
      }}
    />
  );
}

export type DailyChartProps = {
  /** What the chart counts, naming the chart for a screen reader. */
  label: string;
  stacked: StackedDays;
  /** The name of a key of the stack, as the legend shows it. */
  nameOf: (key: string) => string;
  /** Days whose counts are known to miss something, marked under their column. */
  marked?: { days: ReadonlySet<string>; name: string };
  /** Shown in place of the columns when nothing was counted in the range. */
  empty: ReactNode;
  /**
   * Where the same counts are read day by day: a table below the chart,
   * or the page's Table view in its place.
   */
  everyDay?: "below" | "table-view";
};

/**
 * Counts per UTC day as stacked columns, one per day of the range, the
 * oldest on the left, with a legend naming each key's colour and its total
 * over the range. The columns are a picture only: a column's title reads
 * its counts on hover, and each page offers the same counts as a table,
 * which is what a screen reader or a keyboard reads.
 */
export function DailyChart({
  label,
  stacked,
  nameOf,
  marked,
  empty,
  everyDay = "below",
}: DailyChartProps) {
  const { i18n, t } = useLingui();
  const first = stacked.days[0]?.day;
  const last = stacked.days.at(-1)?.day;
  const middle = stacked.days[Math.floor(stacked.days.length / 2)]?.day;
  const total = formatNumber(i18n, stacked.total);
  const dayCount = stacked.days.length;

  return (
    <div className="flex flex-col gap-3">
      <ul aria-label={t`Legend`} className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {stacked.keys.map((key, index) => (
          <li key={key} className="flex items-center gap-2">
            <Swatch index={index} />
            <span>{nameOf(key)}</span>
            <span className="font-medium tabular-nums">
              {formatNumber(i18n, stacked.totals[key] ?? 0)}
            </span>
          </li>
        ))}
        {marked && marked.days.size > 0 ? (
          <li className="flex items-center gap-2">
            <span aria-hidden className="h-1 w-2.5 rounded-sm bg-destructive" />
            <span>{marked.name}</span>
          </li>
        ) : null}
      </ul>
      {stacked.total === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="flex gap-2">
          <div
            aria-hidden
            className="flex h-40 flex-col justify-between text-right font-mono text-xs text-muted-foreground tabular-nums"
          >
            <span>{formatNumber(i18n, stacked.max)}</span>
            <span>0</span>
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div
              role="img"
              aria-label={
                everyDay === "below"
                  ? t`${label}: ${total} ${plural(dayCount, {
                      one: "over # day",
                      other: "over # days",
                    })}; the table below lists every day.`
                  : t`${label}: ${total} ${plural(dayCount, {
                      one: "over # day",
                      other: "over # days",
                    })}; the Table view lists every day.`
              }
              className="relative flex h-40 items-end gap-px border-b border-border/60"
            >
              {/* A muted line at the top and the middle, so the columns read against the axis. */}
              {[0, 50].map((from) => (
                <span
                  key={from}
                  aria-hidden
                  className="absolute inset-x-0 border-t border-border/40"
                  style={{ top: `${from}%` }}
                />
              ))}
              {stacked.days.map((day) => {
                const date = formatDay(i18n, day.day);
                const counts =
                  stacked.keys
                    .filter((key) => (day.counts[key] ?? 0) > 0)
                    .map((key) => `${nameOf(key)} ${formatNumber(i18n, day.counts[key] ?? 0)}`)
                    .join(", ") || formatNumber(i18n, 0);
                const mark = marked?.days.has(day.day) ? marked.name : undefined;
                const title = mark
                  ? t`${date} (UTC): ${counts}; ${mark}`
                  : t`${date} (UTC): ${counts}`;
                return (
                  <div
                    key={day.day}
                    title={title}
                    className="relative flex h-full min-w-0 flex-1 flex-col-reverse hover:opacity-80"
                  >
                    {stacked.keys.map((key, index) => {
                      const count = day.counts[key] ?? 0;
                      if (count === 0) return null;
                      return (
                        <div
                          key={key}
                          className={cn("w-full", swatchOf(index))}
                          style={{ height: `${(count / stacked.max) * 100}%` }}
                        />
                      );
                    })}
                  </div>
                );
              })}
            </div>
            {marked ? (
              <div aria-hidden className="flex h-1 gap-px">
                {stacked.days.map((day) => (
                  <span
                    key={day.day}
                    className={cn(
                      "flex-1 rounded-sm",
                      marked.days.has(day.day) ? "bg-destructive" : undefined,
                    )}
                  />
                ))}
              </div>
            ) : null}
            <div
              aria-hidden
              className="flex justify-between font-mono text-xs text-muted-foreground"
            >
              {[first, middle, last].map((day, index) =>
                day ? <span key={index}>{formatShortDay(i18n, day)}</span> : null,
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
