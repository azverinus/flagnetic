import type { AuditEntry } from "@flagnetic/api";
import { Card } from "@/components/ui/card";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { HistoryIcon } from "lucide-react";
import { type ComponentType, type ReactNode, useMemo, useState } from "react";

import { type AuditFilters } from "@/components/audit-filters";
import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FacetFilter } from "@/components/ui/facet-filter";
import { Input } from "@/components/ui/input";
import { OptionPicker } from "@/components/ui/option-picker";
import { Table, type TableColumn } from "@/components/ui/table";
import { Toolbar } from "@/components/ui/toolbar";
import {
  actionLabel,
  actorKindLabel,
  auditActions,
  auditActorKinds,
  type AuditDays,
  auditDayRanges,
  auditEntityKinds,
  auditFacets,
  type AuditSearch,
  entityKindLabel,
  firstDayOf,
  isFiltered,
  localDay,
} from "@/lib/audit";
import { auditEntriesQuery } from "@/lib/queries";

export type AuditLogProps = {
  /** The log's filters: the address's, edited in the toolbar. */
  filters: AuditFilters;
  /** The link to an entry's detail, keeping the search. */
  EntryLink: EntryLinkComponent;
};

/** A link to one entry's detail, around what the row shows of it. */
export type EntryLinkComponent = ComponentType<{
  entry: AuditEntry;
  className?: string;
  children: ReactNode;
}>;

/** Where an entry happened, as a column: its environment in a project, its project on the instance. */
export type Place = {
  label: string;
  /** The cell of an entry, such as the environment's name. */
  of: (entry: AuditEntry) => ReactNode;
};

export type AuditEntriesTableProps = {
  caption: string;
  entries: AuditEntry[];
  loading: boolean;
  EntryLink: EntryLinkComponent;
  place: Place;
  /** Show when as how long ago, with the full time on hover, for a short list of recent entries. */
  relativeTimes?: boolean;
};

/** Audit entries in the order given: when, who, what, on which entity, and where. */
export function AuditEntriesTable({
  caption,
  entries,
  loading,
  EntryLink,
  place,
  relativeTimes = false,
}: AuditEntriesTableProps) {
  const { i18n, t } = useLingui();
  const columns = useMemo<TableColumn<AuditEntry>[]>(
    () => [
      {
        id: "time",
        header: t`Time`,
        cell: ({ row }) =>
          relativeTimes ? (
            <Moment value={row.original.occurred_at} relative />
          ) : (
            <Moment value={row.original.occurred_at} full />
          ),
      },
      {
        id: "actor",
        header: t`Actor`,
        cell: ({ row }) => <ActorCell entry={row.original} />,
      },
      {
        id: "action",
        header: t`Action`,
        cell: ({ row }) => (
          <EntryLink entry={row.original} className="flex flex-col hover:underline">
            <span className="font-medium">{actionLabel(i18n, row.original.action)}</span>
            <code className="font-mono text-xs text-muted-foreground">{row.original.action}</code>
          </EntryLink>
        ),
      },
      {
        id: "entity",
        header: t`Entity`,
        cell: ({ row }) => (
          <span className="flex flex-col">
            <span>{entityKindLabel(i18n, row.original.entity.kind)}</span>
            <code className="font-mono text-xs text-muted-foreground">
              {row.original.entity.key}
            </code>
          </span>
        ),
      },
      { id: "place", header: place.label, cell: ({ row }) => place.of(row.original) },
    ],
    [EntryLink, i18n, place, relativeTimes, t],
  );
  return (
    <Card list>
      <Table
        caption={caption}
        hideCaption
        columns={columns}
        data={entries}
        loading={loading}
        getRowId={(entry) => entry.id}
      />
    </Card>
  );
}

/**
 * An audit log: a toolbar of its search, its facets and its dates over
 * the entries, newest first on the `Table` primitive, and keyset paging,
 * so entries arriving while the member reads never shift an older page.
 */
export function AuditLog({ filters, EntryLink }: AuditLogProps) {
  const { i18n, t } = useLingui();
  const { scope, search, apply, turnPage, filter, place, actors } = filters;
  const page = useQuery(auditEntriesQuery(scope, search));
  const filtered = isFiltered(search);
  const facetSet = auditFacets.some((name) => search[name] !== undefined);
  const facet = (name: (typeof auditFacets)[number]) => ({
    value: search[name] ?? [],
    onChange: (values: string[]) => filter({ [name]: values.length > 0 ? values : undefined }),
  });
  const count = page.data?.items.length ?? 0;

  return (
    <div className="flex flex-col gap-4">
      <Toolbar
        search={{
          value: search.q ?? "",
          placeholder: t`Action, key or actor`,
          onChange: (q) => filter({ q: q.trim() || undefined }),
        }}
        facets={
          <>
            <FacetFilter label={t`Actor`} options={actors} {...facet("actor")} />
            <FacetFilter
              label={t`Actor kind`}
              options={auditActorKinds.map((kind) => ({
                value: kind,
                label: actorKindLabel(i18n, kind),
              }))}
              value={search.actor_kind ?? []}
              onChange={(values) =>
                filter({
                  actor_kind:
                    values.length > 0
                      ? auditActorKinds.filter((kind) => values.includes(kind))
                      : undefined,
                })
              }
            />
            <FacetFilter
              label={t`Action`}
              options={auditActions.map((action) => ({
                value: action,
                label: actionLabel(i18n, action),
              }))}
              {...facet("action")}
            />
            <FacetFilter
              label={t`Entity`}
              options={auditEntityKinds.map((kind) => ({
                value: kind,
                label: entityKindLabel(i18n, kind),
              }))}
              {...facet("entity_kind")}
            />
            <FacetFilter label={place.label} options={place.options} {...facet(place.filter)} />
          </>
        }
        filtered={facetSet}
        // The search and the dates are no facet: resetting the facets keeps them.
        onReset={() => filter(Object.fromEntries(auditFacets.map((name) => [name, undefined])))}
        actions={<AuditDates search={search} filter={filter} />}
      />
      {page.isError ? (
        <QueryError error={page.error} onRetry={() => void page.refetch()} />
      ) : page.data?.items.length === 0 && !search.cursor ? (
        <Card list>
          <EmptyState
            icon={<HistoryIcon />}
            title={
              filtered ? (
                <Trans>No entry matches these filters.</Trans>
              ) : (
                <Trans>Nothing has been recorded yet.</Trans>
              )
            }
            action={
              filtered ? (
                <Button variant="outline" onClick={() => apply({})}>
                  <Trans>Clear filters</Trans>
                </Button>
              ) : null
            }
          />
        </Card>
      ) : (
        <>
          <AuditEntriesTable
            caption={t`Audit entries, newest first`}
            entries={page.data?.items ?? []}
            loading={page.isPending}
            EntryLink={EntryLink}
            place={place}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground tabular-nums">
              {t`${plural(count, { one: "# entry on this page", other: "# entries on this page" })}`}
            </p>
            <nav aria-label={t`Pages of entries`} className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!search.cursor}
                onClick={() => turnPage(undefined)}
              >
                <Trans>Newest entries</Trans>
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!page.data?.next_cursor || page.isPlaceholderData}
                onClick={() => turnPage(page.data?.next_cursor ?? undefined)}
              >
                <Trans>Older entries</Trans>
              </Button>
            </nav>
          </div>
        </>
      )}
    </div>
  );
}

type DatesChoice = "all" | `${AuditDays}` | "custom";

/**
 * The log's dates: all time, the last 7, 30 or 90 days, or a custom range
 * of whole days typed in two fields beside the picker. Picking the custom
 * range after one of the last days starts it from that range's days.
 */
export function AuditDates({
  search,
  filter,
}: {
  search: AuditSearch;
  filter: (patch: Partial<AuditSearch>) => void;
}) {
  const { t } = useLingui();
  const fromAddress: DatesChoice =
    search.from || search.to ? "custom" : search.days ? `${search.days}` : "all";
  // Custom chosen with no day typed yet holds nothing in the address.
  const [customOpen, setCustomOpen] = useState(false);
  const choice = customOpen && fromAddress === "all" ? "custom" : fromAddress;
  const lastDays = (days: number) =>
    t`${plural(days, { one: "Last # day", other: "Last # days" })}`;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <OptionPicker
        label={t`Dates`}
        value={choice}
        options={[
          { value: "all", label: t`All time` },
          ...auditDayRanges.map((n) => ({ value: `${n}`, label: lastDays(n) })),
          { value: "custom", label: t`Custom range…` },
        ]}
        onChange={(next) => {
          if (next === "custom") {
            setCustomOpen(true);
            if (search.days !== undefined) {
              const today = new Date();
              filter({
                days: undefined,
                from: firstDayOf(search.days, today),
                to: localDay(today),
              });
            }
            return;
          }
          setCustomOpen(false);
          const range = auditDayRanges.find((n) => `${n}` === next);
          filter({ days: range, from: undefined, to: undefined });
        }}
      />
      {choice === "custom" ? (
        <>
          <DayField label={t`From`} value={search.from} onChange={(from) => filter({ from })} />
          <DayField label={t`To`} value={search.to} onChange={(to) => filter({ to })} />
        </>
      ) : null}
    </div>
  );
}

/**
 * A day of a custom range. A date is typed in several parts, so it
 * applies when the field loses focus or Enter is pressed, never on the
 * way, and an address that changes meanwhile replaces what was typed.
 */
function DayField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const [typed, setTyped] = useState(value ?? "");
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    setTyped(value ?? "");
  }
  const apply = () => {
    const next = typed === "" ? undefined : typed;
    if (next !== value) onChange(next);
  };
  return (
    <Input
      type="date"
      aria-label={label}
      title={label}
      value={typed}
      onChange={(event) => setTyped(event.target.value)}
      onBlur={apply}
      onKeyDown={(event) => {
        if (event.key === "Enter") apply();
      }}
      className="h-8 w-40"
    />
  );
}

function ActorCell({ entry }: { entry: AuditEntry }) {
  const { i18n } = useLingui();
  return (
    <span className="flex flex-col">
      <span>{entry.actor.name}</span>
      <span className="text-xs text-muted-foreground">
        {actorKindLabel(i18n, entry.actor.kind)}
      </span>
    </span>
  );
}
