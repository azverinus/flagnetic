import { Trans, useLingui } from "@lingui/react/macro";

import { Button } from "@/components/ui/button";
import { formatNumber } from "@/i18n/format";

export type ListFooterProps = {
  /** What the pages are called for a screen reader, such as "Pages of flags". */
  label: string;
  /** How many rows this page shows. */
  count: number;
  /** How many rows the list holds under its filters, where the list answers it. */
  total?: number;
  /** Where this page starts, counting from 1, where it is known. */
  from?: number;
  /** The rows in words, such as `plural(n, { one: "# flag", other: "# flags" })`. */
  items: (n: number) => string;
  /** Opens the page before; absent on the first page. */
  onPrevious?: () => void;
  /** Opens the page after; absent on the last page. */
  onNext?: () => void;
  /** Disables both while a page is read. */
  busy?: boolean;
};

/**
 * Under a list: how many rows there are ("1–12 of 37 flags" where the
 * list answers a total, "12 flags" otherwise) and Previous and Next.
 */
export function ListFooter({
  label,
  count,
  total,
  from,
  items,
  onPrevious,
  onNext,
  busy = false,
}: ListFooterProps) {
  const { i18n, t } = useLingui();
  let summary: string;
  if (total === undefined) {
    summary = items(count);
  } else {
    const all = items(total);
    const shown =
      from === undefined || count === 0
        ? formatNumber(i18n, count)
        : `${formatNumber(i18n, from)}–${formatNumber(i18n, from + count - 1)}`;
    summary = t({
      message: `${shown} of ${all}`,
      comment: "Under a list: the rows shown, then all of them, such as 1–12 of 37 flags.",
    });
  }
  const paged = onPrevious !== undefined || onNext !== undefined;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-muted-foreground tabular-nums">{summary}</p>
      {paged ? (
        <nav aria-label={label} className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={!onPrevious || busy} onClick={onPrevious}>
            <Trans>Previous</Trans>
          </Button>
          <Button variant="outline" size="sm" disabled={!onNext || busy} onClick={onNext}>
            <Trans>Next</Trans>
          </Button>
        </nav>
      ) : null}
    </div>
  );
}
