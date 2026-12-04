import type { EvaluationSource, Flag, FlagEvaluationDay } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useMemo } from "react";

import { DailyChart } from "@/components/daily-chart";
import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatDay, formatNumber } from "@/i18n/format";
import { type DayRange, rangeOf } from "@/lib/daily-counts";
import {
  evaluationSeries,
  evaluationSources,
  lastEvaluatedIn,
  noVariation,
} from "@/lib/evaluations";
import { flagEvaluationsQuery } from "@/lib/queries";

export type FlagEvaluationsProps = {
  project: string;
  flag: Flag;
  /** The environment counted, by key. */
  environment: string;
  /** Its name, which each card's title carries. */
  environmentName: string;
  days: DayRange;
  /** Charts per source, or every count as a table. */
  view: "chart" | "table";
};

/**
 * Whether code still reads the flag in one environment: when an SDK last
 * evaluated it, and its evaluations per UTC day over a range, what SDKs
 * reported apart from the remote evaluations the server answered, as a
 * chart of each or as one table. The two are never added up: a client
 * SDK is sent every flag whether its application reads it or not, so
 * only what SDKs report shows the flag is read.
 */
export function FlagEvaluations({
  project,
  flag,
  environment,
  environmentName,
  days,
  view,
}: FlagEvaluationsProps) {
  const { t } = useLingui();
  const tableHeading = useId();
  // The range ends on the UTC day the tab opened on.
  const range = useMemo(() => rangeOf(new Date(), days), [days]);
  const evaluations = useQuery(flagEvaluationsQuery(project, flag.key, environment, range));
  const variations = useMemo(() => flag.variations.map((variation) => variation.key), [flag]);
  const series = useMemo(
    () => evaluationSeries(evaluations.data?.items ?? [], range.days, variations),
    [evaluations.data, range, variations],
  );
  const variationName = (key: string) => (key === noVariation ? t`No variation` : key);
  const lastEvaluated = (
    <Trans>
      Last evaluated by an SDK: <Moment value={lastEvaluatedIn(flag.last_evaluated, environment)} />
    </Trans>
  );
  const sourceText: Record<
    EvaluationSource,
    { title: string; description: ReactNode; empty: string }
  > = {
    sdk: {
      title: t`Reported by SDKs`,
      description: (
        <>
          {t`What SDKs counted evaluating in the application, per UTC day the server received their summaries.`}{" "}
          {lastEvaluated}
        </>
      ),
      empty: t`No SDK reported evaluating the flag here in these days.`,
    },
    remote_evaluation: {
      title: t`Remote evaluations`,
      description: t`Every flag of every remote evaluation the server answered, whether the application reads the flag or not.`,
      empty: t`The server answered no remote evaluation of the flag here in these days.`,
    },
  };

  if (evaluations.isError) {
    return <QueryError error={evaluations.error} onRetry={() => void evaluations.refetch()} />;
  }
  if (evaluations.data === undefined) {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (view === "table") {
    return (
      <Card aria-labelledby={tableHeading}>
        <CardHeader
          titleId={tableHeading}
          title={
            <Trans>
              Evaluations <ScopeName name={environmentName} />
            </Trans>
          }
          description={lastEvaluated}
        />
        <CardContent>
          <EvaluationsTable
            items={evaluations.data.items}
            sourceName={(source) => sourceText[source].title}
            variationName={(variation) => variationName(variation ?? noVariation)}
          />
        </CardContent>
      </Card>
    );
  }
  return (
    <>
      {evaluationSources.map((source) => (
        <SourceCard
          key={source}
          title={sourceText[source].title}
          environmentName={environmentName}
          description={sourceText[source].description}
        >
          <DailyChart
            label={sourceText[source].title}
            stacked={series[source]}
            nameOf={variationName}
            empty={sourceText[source].empty}
          />
        </SourceCard>
      ))}
    </>
  );
}

/** The environment a card is about, after its title. */
function ScopeName({ name }: { name: string }) {
  return <span className="font-normal text-muted-foreground">· {name}</span>;
}

function SourceCard({
  title,
  environmentName,
  description,
  children,
}: {
  title: string;
  environmentName: string;
  description: ReactNode;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <Card aria-labelledby={heading}>
      <CardHeader
        titleId={heading}
        title={
          <>
            {title} <ScopeName name={environmentName} />
          </>
        }
        description={description}
      />
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** Every count of the range, the latest day first, by source, variation and reason. */
function EvaluationsTable({
  items,
  sourceName,
  variationName,
}: {
  items: readonly FlagEvaluationDay[];
  sourceName: (source: EvaluationSource) => string;
  variationName: (variation: string | null) => string;
}) {
  const { i18n, t } = useLingui();
  const rows = useMemo(
    () =>
      [...items].sort(
        (a, b) =>
          (a.day < b.day ? 1 : a.day > b.day ? -1 : 0) ||
          evaluationSources.indexOf(a.source) - evaluationSources.indexOf(b.source),
      ),
    [items],
  );
  const columns = useMemo<TableColumn<FlagEvaluationDay>[]>(
    () => [
      {
        id: "day",
        header: t`Day (UTC)`,
        cell: ({ row }) => (
          <time dateTime={row.original.day} className="whitespace-nowrap">
            {formatDay(i18n, row.original.day)}
          </time>
        ),
      },
      { id: "source", header: t`Source`, cell: ({ row }) => sourceName(row.original.source) },
      {
        id: "variation",
        header: t`Variation`,
        cell: ({ row }) =>
          row.original.variation === null ? (
            <span className="text-muted-foreground">{variationName(null)}</span>
          ) : (
            <code className="font-mono text-xs">{row.original.variation}</code>
          ),
      },
      {
        id: "reason",
        header: t`Reason`,
        cell: ({ row }) => <code className="font-mono text-xs">{row.original.reason}</code>,
      },
      {
        id: "evaluations",
        header: t`Evaluations`,
        cell: ({ row }) => (
          <span className="tabular-nums">{formatNumber(i18n, row.original.evaluations)}</span>
        ),
      },
    ],
    [i18n, sourceName, t, variationName],
  );
  return (
    <Table
      caption={t`Evaluations per day`}
      hideCaption
      columns={columns}
      data={rows}
      empty={<Trans>No evaluation in these days.</Trans>}
      getRowId={(row) => `${row.day}/${row.source}/${row.variation ?? ""}/${row.reason}`}
    />
  );
}
