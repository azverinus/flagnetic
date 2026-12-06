import type { Reference } from "@flagnetic/api";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { FlagIcon } from "lucide-react";
import { useMemo } from "react";

import { QueryError } from "@/components/query-error";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ListFooter } from "@/components/ui/list-footer";
import { opensRow } from "@/components/ui/row-open";
import { Table, type TableColumn } from "@/components/ui/table";
import { environmentsQuery, segmentUsagesQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { ruleLabel, usedByFlags } from "@/lib/segments";

export const Route = createFileRoute("/_signed-in/projects/$project/segments/$segment/used-by")({
  staticData: { crumb: msg`Used by` },
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [read(environmentsQuery(project))]),
  component: SegmentUsedBy,
});

/**
 * Where the segment is used: every rule naming it, by flag and
 * environment, archived flags included, so a member sees what a change to
 * it would affect and which rule to change before deleting it.
 */
function SegmentUsedBy() {
  const { i18n, t } = useLingui();
  const { project, segment } = Route.useParams();
  const usages = useQuery(segmentUsagesQuery(project, segment));
  // The environments' names; their keys stand in while they are read or
  // when they cannot be.
  const environments = useQuery(environmentsQuery(project));
  const names = useMemo(
    () => new Map((environments.data ?? []).map((env) => [env.key, env.name])),
    [environments.data],
  );

  const columns = useMemo<TableColumn<Reference>[]>(
    () => [
      {
        id: "flag",
        header: t`Flag`,
        cell: ({ row }) =>
          row.original.kind === "flag" ? (
            <Link
              {...opensRow}
              to="/projects/$project/flags/$flag/targeting"
              params={{ project, flag: row.original.key }}
              search={row.original.environment ? { environment: row.original.environment } : {}}
              className="font-mono text-xs underline-offset-4 hover:underline"
            >
              {row.original.key}
            </Link>
          ) : (
            <code className="font-mono text-xs">{row.original.key}</code>
          ),
      },
      {
        id: "environment",
        header: t`Environment`,
        cell: ({ row }) =>
          row.original.environment === null
            ? t`Every environment`
            : (names.get(row.original.environment) ?? row.original.environment),
      },
      {
        id: "rule",
        header: t`Rule`,
        cell: ({ row }) => (row.original.rule ? ruleLabel(i18n, row.original.rule) : null),
      },
    ],
    [i18n, names, project, t],
  );

  if (usages.isError) {
    return <QueryError error={usages.error} onRetry={() => void usages.refetch()} />;
  }
  if (usages.data?.length === 0) {
    return (
      <Card list>
        <EmptyState
          icon={<FlagIcon />}
          title={<Trans>No flag's rules use this segment.</Trans>}
          description={<Trans>A rule of any flag can name it in a segment condition.</Trans>}
        />
      </Card>
    );
  }
  const rows = usages.data ?? [];
  const flags = usedByFlags(rows);
  return (
    <div className="flex flex-col gap-3">
      <Card list>
        <Table
          caption={t`Where the segment is used`}
          hideCaption
          columns={columns}
          data={rows}
          loading={usages.isPending}
          getRowId={(usage) =>
            `${usage.kind}/${usage.key}/${usage.environment ?? ""}/${usage.rule?.id ?? ""}`
          }
        />
      </Card>
      {usages.data ? (
        <ListFooter
          label={t`Pages of usages`}
          count={rows.length}
          items={(n) =>
            i18n._(
              msg`${plural(n, { one: "# rule", other: "# rules" })} in ${plural(flags, { one: "# flag", other: "# flags" })}`,
            )
          }
        />
      ) : null}
    </div>
  );
}
