import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { Badge } from "@/components/ui/badge";
import { OneLine } from "@/components/ui/one-line";
import { Tooltip } from "@/components/ui/tooltip";

/**
 * A flag's tags as badges, the first `shown` of them, the rest counted in
 * one more badge that names them on hover and to a screen reader: a flag
 * may carry dozens, which would otherwise fill a row or a phone's screen.
 * A long tag stays on one line, cut short and readable in full on hover.
 */
export function FlagTags({ tags, shown }: { tags: readonly string[]; shown: number }) {
  const { t } = useLingui();
  if (tags.length === 0) return null;
  const rest = tags.slice(shown);
  const more = rest.length;
  return (
    <ul aria-label={t`Tags`} className="flex flex-wrap items-center gap-1">
      {tags.slice(0, shown).map((tag) => (
        <li key={tag}>
          <Badge variant="muted">
            <OneLine text={tag} size="sm" />
          </Badge>
        </li>
      ))}
      {more > 0 ? (
        <li>
          <Tooltip content={rest.join(", ")}>
            <Badge variant="muted" tabIndex={0}>
              <span aria-hidden>+{more}</span>
              <span className="sr-only">{t`${plural(more, { one: "# more tag", other: "# more tags" })}`}</span>
            </Badge>
          </Tooltip>
        </li>
      ) : null}
    </ul>
  );
}
