import type { DeclarationUsage } from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";

/**
 * What names a unit type or attribute, kind by kind, such as "31 flags,
 * 2 segments, 3 experiments": a kind nothing of which names it is left
 * out, and a declaration nothing names reads "Nothing yet".
 */
export function usageSummary(i18n: I18n, usage: DeclarationUsage): string {
  const { flags, segments, experiments } = usage;
  const parts: string[] = [];
  if (flags > 0) parts.push(i18n._(msg`${plural(flags, { one: "# flag", other: "# flags" })}`));
  if (segments > 0) {
    parts.push(i18n._(msg`${plural(segments, { one: "# segment", other: "# segments" })}`));
  }
  if (experiments > 0) {
    parts.push(
      i18n._(msg`${plural(experiments, { one: "# experiment", other: "# experiments" })}`),
    );
  }
  if (parts.length === 0) return i18n._(msg`Nothing yet`);
  // A list of measures, read as a tally rather than a sentence: the
  // locale's unit list joins Russian ones with bare spaces, so commas join
  // them in every language.
  return parts.join(", ");
}
