import type { WebhookDelivery } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { CopyIcon } from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";

import { QueryError } from "@/components/query-error";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { DeliveryStatusBadge } from "@/components/webhook-status";
import { formatDateTime, formatNumber } from "@/i18n/format";
import { type WebhookScope, deliveryQuery } from "@/lib/webhooks";

/**
 * One delivery beside the log: the event it carries, where it stands,
 * every call made to the receiver, with what the receiver answered, and
 * the body sent. The log's own row shows when the log lists it, at once and
 * as the log refreshes it while the delivery is pending; the delivery is
 * read by its identifier all the same, since only a delivery read alone
 * carries its body, and so an address naming an older one still opens it.
 */
export function WebhookDeliverySheet({
  scope,
  webhook,
  id,
  listed,
  redeliver,
  onClose,
}: {
  scope: WebhookScope;
  webhook: string;
  id: string;
  /** The delivery as the log lists it, when it does. */
  listed: WebhookDelivery | undefined;
  /** Sends the delivery's event again. */
  redeliver: (delivery: WebhookDelivery) => void;
  onClose: () => void;
}) {
  const { i18n, t } = useLingui();
  const read = useQuery(deliveryQuery(scope, webhook, id));
  // The log's row wins: the log polls while a delivery is pending, and the
  // read alone is not refetched, so its status and attempts would stand
  // still while the row behind the sheet moves on.
  const delivery = listed ?? read.data;
  const payload = read.data?.payload;
  const payloadHeading = useId();
  return (
    <Sheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={delivery?.event_type ?? t`Delivery`}
    >
      {delivery === undefined ? (
        read.isError ? (
          <QueryError error={read.error} onRetry={() => void read.refetch()} />
        ) : (
          <div className="flex flex-col gap-3" aria-busy>
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-24 w-full" />
          </div>
        )
      ) : (
        <>
          <div>
            <Button variant="outline" size="sm" onClick={() => redeliver(delivery)}>
              <Trans>Redeliver</Trans>
            </Button>
          </div>
          <KeyValue>
            <KeyValueItem term={<Trans>Status</Trans>}>
              <DeliveryStatusBadge status={delivery.status} />
            </KeyValueItem>
            <KeyValueItem term={<Trans>Event ID</Trans>}>
              <code className="font-mono text-xs">{delivery.event_id}</code>
            </KeyValueItem>
            <KeyValueItem term={<Trans>Delivery ID</Trans>}>
              <code className="font-mono text-xs">{delivery.id}</code>
            </KeyValueItem>
            <KeyValueItem term={<Trans>Queued</Trans>}>
              {formatDateTime(i18n, delivery.created_at)}
            </KeyValueItem>
            {delivery.next_attempt_at ? (
              <KeyValueItem term={<Trans>Next attempt</Trans>}>
                {formatDateTime(i18n, delivery.next_attempt_at)}
              </KeyValueItem>
            ) : null}
          </KeyValue>
          <section aria-labelledby="attempts" className="flex flex-col gap-2">
            <h3 id="attempts" className="text-sm font-medium">
              <Trans>Attempts</Trans>
            </h3>
            {delivery.attempts.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <Trans>No attempt has been made yet.</Trans>
              </p>
            ) : (
              <ol className="flex flex-col gap-3">
                {delivery.attempts.map((attempt) => {
                  const number = attempt.n;
                  const latency = formatNumber(i18n, attempt.latency_ms);
                  return (
                    <li
                      key={attempt.n}
                      aria-label={t`Attempt ${number}`}
                      className="flex flex-col gap-1 rounded-md border p-3 text-sm"
                    >
                      <span className="font-medium">
                        <Trans>Attempt {number}</Trans>
                        {" · "}
                        {attempt.status_code === null ? (
                          <Trans>No response</Trans>
                        ) : (
                          attempt.status_code
                        )}
                      </span>
                      <span className="text-muted-foreground">
                        {formatDateTime(i18n, attempt.at)}
                        {" · "}
                        {t`${latency} ms`}
                      </span>
                      {attempt.error ? (
                        <span className="text-destructive">{attempt.error}</span>
                      ) : null}
                      {attempt.response_snippet ? (
                        <pre className="max-h-40 overflow-auto rounded-sm bg-muted/40 p-2 font-mono text-xs break-all whitespace-pre-wrap">
                          {attempt.response_snippet}
                        </pre>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
          <section className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 id={payloadHeading} className="text-sm font-medium">
                <Trans>Payload</Trans>
              </h3>
              {payload ? <CopyPayload payload={payload} /> : null}
            </div>
            {payload ? (
              // Focusable, so a keyboard scrolls a body longer or wider
              // than the sheet.
              <pre
                role="region"
                aria-labelledby={payloadHeading}
                tabIndex={0}
                className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs"
              >
                {formatPayload(payload)}
              </pre>
            ) : read.isError ? (
              <QueryError error={read.error} onRetry={() => void read.refetch()} />
            ) : read.isPending ? (
              <Skeleton className="h-24 w-full" />
            ) : null}
          </section>
        </>
      )}
    </Sheet>
  );
}

/** The body as sent, indented two spaces a level to read. */
function formatPayload(payload: Record<string, unknown>): string {
  return JSON.stringify(payload, null, 2);
}

/**
 * Puts the body on the clipboard, formatted as the sheet shows it, and says
 * so; a browser that refuses the clipboard leaves the body on the screen to
 * select.
 */
function CopyPayload({ payload }: { payload: Record<string, unknown> }) {
  const { t } = useLingui();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatPayload(payload));
      toast.success(t`Copied to the clipboard.`);
    } catch {
      toast.error(t`The browser refused the clipboard. Select the payload and copy it by hand.`);
    }
  };
  return (
    <Button variant="outline" size="sm" aria-label={t`Copy payload`} onClick={() => void copy()}>
      <CopyIcon aria-hidden />
      <Trans>Copy</Trans>
    </Button>
  );
}
