import type { ChangeRequest, ScheduleFailure } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";

import { Banner } from "@/components/ui/banner";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { formatDateTime } from "@/i18n/format";

/**
 * Why the scheduler could not apply the change request at its time. It
 * leaves the state and version as they were, so the change request stays
 * approved; once the scheduler stops, only cancelling it and copying it
 * proposes it again.
 */
export function ScheduleFailureNotice({
  failure,
  state,
}: {
  failure: ScheduleFailure;
  state: ChangeRequest["state"];
}) {
  const { code, message, attempts } = failure;
  return (
    <Banner tone="error" title={<Trans>The scheduled application failed</Trans>}>
      <KeyValue layout="columns" className="text-foreground">
        <KeyValueItem term={<Trans>Last attempt</Trans>}>
          <TimeOf at={failure.at} />
        </KeyValueItem>
        <KeyValueItem term={<Trans>Attempts failed in a row</Trans>}>{attempts}</KeyValueItem>
        <KeyValueItem term={<Trans>Code</Trans>}>
          <code className="font-mono text-xs">{code}</code>
        </KeyValueItem>
        <KeyValueItem term={<Trans>Reason</Trans>} className="col-span-full">
          <span className="whitespace-pre-wrap">{message}</span>
        </KeyValueItem>
      </KeyValue>
      <p className="text-foreground">
        {state === "superseded" ? (
          <Trans>
            It was superseded afterwards, so it is not applied. Copy it to propose it again.
          </Trans>
        ) : failure.stopped ? (
          <Trans>
            The scheduler stopped after {attempts} failed attempts and will not try again. Cancel
            this change request and copy it to propose it again.
          </Trans>
        ) : (
          <Trans>
            The scheduler tries again at its next round and stops after repeated failures. To
            propose it again, cancel this change request and copy it.
          </Trans>
        )}
      </p>
    </Banner>
  );
}

function TimeOf({ at }: { at: string }) {
  const { i18n } = useLingui();
  return <time dateTime={at}>{formatDateTime(i18n, at)}</time>;
}
