import { Trans, useLingui } from "@lingui/react/macro";
import { Fragment } from "react";

import { type ConditionDraft, operatorLabel } from "@/lib/conditions";

/** The values a condition's row holds as a member typed them, none for an operator that takes none. */
function valuesOf(condition: ConditionDraft): string[] {
  if (condition.list.length > 0) return condition.list;
  return condition.text.trim() === "" ? [] : [condition.text.trim()];
}

/**
 * A segment's conditions read as one sentence, "A context is in the
 * segment if country is one of DE FR and …", following the draft as it is
 * edited, so the member reads what the segment will hold before saving.
 */
export function SegmentSentence({ conditions }: { conditions: readonly ConditionDraft[] }) {
  const { i18n } = useLingui();
  return (
    <p className="rounded-lg border bg-raised px-3 py-2 text-sm/7">
      {conditions.length === 0 ? (
        <Trans>Every context is in the segment: it has no condition.</Trans>
      ) : (
        <>
          <span className="text-muted-foreground">
            <Trans>A context is in the segment if</Trans>
          </span>
          {conditions.map((condition, index) => (
            <Fragment key={condition.key}>
              {index > 0 ? (
                <>
                  {" "}
                  <span className="text-muted-foreground">
                    <Trans>and</Trans>
                  </span>
                </>
              ) : null}{" "}
              <code className="rounded-sm bg-background px-1.5 font-mono text-xs/5">
                {condition.attribute}
              </code>{" "}
              <span>{operatorLabel(i18n, condition.op)}</span>
              {valuesOf(condition).map((value, at) => (
                <Fragment key={at}>
                  {" "}
                  <code className="rounded-sm border bg-background px-1.5 font-mono text-xs/5">
                    {value}
                  </code>
                </Fragment>
              ))}
            </Fragment>
          ))}
        </>
      )}
    </p>
  );
}
