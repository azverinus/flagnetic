import { Trans, useLingui } from "@lingui/react/macro";

import { formatDate, formatDateTime, formatInstant, formatRelative } from "@/i18n/format";

/**
 * A date and time in the member's language, or that there is none to show.
 * With `relative` it reads as how long ago ("5 minutes ago") up to seven
 * days and as a short date after, the full time on hover and in the
 * element's title for screen readers. With `day` it is the date alone, for
 * a sentence such as "since 9 March", the full time on hover. With `full` it is the exact time to
 * the second in mono, which a record such as the audit log is read as.
 */
export function Moment({
  value,
  relative = false,
  day = false,
  full = false,
}: {
  value: string | null;
  relative?: boolean;
  day?: boolean;
  full?: boolean;
}) {
  const { i18n } = useLingui();
  return value === null ? (
    <span className="text-muted-foreground">
      <Trans>Never</Trans>
    </span>
  ) : full ? (
    <time
      dateTime={value}
      title={formatInstant(i18n, value)}
      className="font-mono whitespace-nowrap"
    >
      {formatInstant(i18n, value)}
    </time>
  ) : (
    <time
      dateTime={value}
      title={relative || day ? formatInstant(i18n, value) : undefined}
      className="whitespace-nowrap"
    >
      {day
        ? formatDate(i18n, value)
        : relative
          ? formatRelative(i18n, value)
          : formatDateTime(i18n, value)}
    </time>
  );
}
