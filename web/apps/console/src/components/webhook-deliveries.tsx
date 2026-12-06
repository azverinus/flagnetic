import type { WebhookDelivery } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EyeIcon, RotateCcwIcon } from "lucide-react";
import { useMemo } from "react";
import { toast } from "sonner";

import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { RowAction, withRowActions } from "@/components/row-dialogs";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { FacetFilter } from "@/components/ui/facet-filter";
import { Input } from "@/components/ui/input";
import { OptionPicker } from "@/components/ui/option-picker";
import { Table, type TableColumn } from "@/components/ui/table";
import { Toolbar } from "@/components/ui/toolbar";
import { WebhookDeliverySheet } from "@/components/webhook-delivery-sheet";
import { DeliveryStatusBadge } from "@/components/webhook-status";
import {
  auditEntryType,
  deliveriesKey,
  deliveriesQuery,
  deliveryStatus,
  deliveryStatuses,
  type DeliverySearch,
  isDeliveryFiltered,
  latestResponse,
  queuedRangeName,
  queuedRanges,
  type WebhookScope,
  webhookApi,
  webhookEventTypesQuery,
} from "@/lib/webhooks";

/** The Queued picker's value for no range: the picker needs one for every choice. */
const anyTime = "any";

/**
 * One subscription's delivery log: the newest first, filtered by any of
 * several statuses and event types and by when each was queued, every
 * delivery opening its attempts beside the log and redeliverable. The
 * filters and the open delivery are in the address.
 */
export function WebhookDeliveries({
  scope,
  webhook,
  search,
  onSearch,
}: {
  scope: WebhookScope;
  webhook: string;
  search: DeliverySearch;
  onSearch: (search: DeliverySearch) => void;
}) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const { delivery: open, ...filters } = search;
  const log = useInfiniteQuery(deliveriesQuery(scope, webhook, filters));
  const instance = scope === "instance";
  // An instance subscription is sent audit entries and pings only, so the
  // project catalogue would offer types it can never have been sent.
  const catalogue = useQuery({ ...webhookEventTypesQuery, enabled: !instance });
  const deliveries = useMemo(() => log.data?.pages.flatMap((page) => page.items) ?? [], [log.data]);
  const { mutate: redeliver } = useMutation({
    mutationFn: (delivery: WebhookDelivery) => webhookApi(scope).redeliver(webhook, delivery.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: deliveriesKey(scope, webhook) });
      toast.success(t`The event is queued to be sent again.`);
    },
  });

  // An emptied facet leaves the address rather than staying in it as an empty list.
  const filter = (patch: Partial<typeof filters>) => {
    const next: DeliverySearch = { ...search, ...patch };
    if (next.status?.length === 0) delete next.status;
    if (next.event_type?.length === 0) delete next.event_type;
    onSearch(next);
  };
  const columns = useMemo<TableColumn<WebhookDelivery>[]>(() => {
    const base: TableColumn<WebhookDelivery>[] = [
      {
        id: "queued",
        header: t`Queued`,
        cell: ({ row }) => <Moment value={row.original.created_at} />,
      },
      {
        id: "event",
        header: t`Event`,
        cell: ({ row }) => <code className="font-mono text-xs">{row.original.event_type}</code>,
      },
      {
        id: "status",
        header: t`Status`,
        cell: ({ row }) => <DeliveryStatusBadge status={row.original.status} />,
      },
      {
        id: "attempts",
        header: t`Attempts`,
        cell: ({ row }) => row.original.attempts.length,
      },
      {
        id: "response",
        header: t`Latest response`,
        cell: ({ row }) => latestResponse(i18n, row.original),
      },
      {
        id: "next",
        header: t`Next attempt`,
        cell: ({ row }) =>
          row.original.next_attempt_at ? <Moment value={row.original.next_attempt_at} /> : "—",
      },
    ];
    return withRowActions(base, true, (delivery) => {
      const type = delivery.event_type;
      return (
        <>
          <RowAction
            label={t`Open the ${type} delivery`}
            icon={EyeIcon}
            opens
            onClick={() => onSearch({ ...search, delivery: delivery.id })}
          />
          <RowAction
            label={t`Redeliver the ${type} delivery`}
            icon={RotateCcwIcon}
            onClick={() => redeliver(delivery)}
          />
        </>
      );
    });
  }, [i18n, onSearch, redeliver, search, t]);

  const types = new Set(
    instance ? [auditEntryType] : (catalogue.data ?? []).map((info) => info.type),
  );
  for (const type of filters.event_type ?? []) types.add(type);
  types.add("ping");
  const filtered = isDeliveryFiltered(filters);
  const custom = filters.queued === "custom";

  return (
    <div className="flex flex-col gap-4">
      <div role="search" aria-label={t`Filter the deliveries`}>
        <Toolbar
          facets={
            <>
              <FacetFilter
                label={t`Status`}
                options={deliveryStatuses.map((status) => ({
                  value: status,
                  label: deliveryStatus(i18n, status).label,
                }))}
                value={filters.status ?? []}
                onChange={(values) =>
                  filter({
                    status: deliveryStatuses.filter((status) => values.includes(status)),
                  })
                }
              />
              <FacetFilter
                label={t`Event type`}
                options={[...types].sort().map((type) => ({ value: type, label: type }))}
                value={filters.event_type ?? []}
                onChange={(values) => filter({ event_type: values })}
              />
              <OptionPicker
                label={t`Queued`}
                value={filters.queued ?? anyTime}
                options={[
                  { value: anyTime, label: queuedRangeName(i18n, undefined) },
                  ...queuedRanges.map((range) => ({
                    value: range,
                    label: queuedRangeName(i18n, range),
                  })),
                ]}
                onChange={(value) => {
                  const queued = queuedRanges.find((range) => range === value);
                  // Days belong to custom dates alone: a preset or any time drops them.
                  onSearch({
                    ...search,
                    queued,
                    from: queued === "custom" ? search.from : undefined,
                    to: queued === "custom" ? search.to : undefined,
                  });
                }}
              />
              {custom ? (
                <>
                  <Input
                    type="date"
                    aria-label={t`From`}
                    className="h-8 w-40"
                    value={filters.from ?? ""}
                    onChange={(event) => filter({ from: event.target.value || undefined })}
                  />
                  <Input
                    type="date"
                    aria-label={t`To`}
                    className="h-8 w-40"
                    value={filters.to ?? ""}
                    onChange={(event) => filter({ to: event.target.value || undefined })}
                  />
                </>
              ) : null}
            </>
          }
          filtered={filtered}
          onReset={() => onSearch({})}
        />
      </div>
      {log.isError ? (
        <QueryError error={log.error} onRetry={() => void log.refetch()} />
      ) : (
        <Card>
          <Table
            caption={t`Deliveries`}
            hideCaption
            columns={columns}
            data={deliveries}
            loading={log.isPending}
            empty={
              filtered ? (
                <Trans>No delivery matches the filters.</Trans>
              ) : (
                <Trans>Nothing has been sent to this webhook yet.</Trans>
              )
            }
            getRowId={(delivery) => delivery.id}
          />
        </Card>
      )}
      {log.hasNextPage ? (
        <div>
          <Button
            variant="outline"
            disabled={log.isFetchingNextPage}
            onClick={() => void log.fetchNextPage()}
          >
            <Trans>Load older deliveries</Trans>
          </Button>
        </div>
      ) : null}
      {open ? (
        <WebhookDeliverySheet
          scope={scope}
          webhook={webhook}
          id={open}
          listed={deliveries.find((delivery) => delivery.id === open)}
          redeliver={(delivery) => redeliver(delivery)}
          onClose={() => onSearch({ ...search, delivery: undefined })}
        />
      ) : null}
    </div>
  );
}
