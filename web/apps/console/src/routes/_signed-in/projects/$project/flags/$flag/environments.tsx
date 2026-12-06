import type { Environment, FlagConfiguration } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { Can, DisabledAction } from "@/components/can";
import { CopyConfigurationDialog } from "@/components/copy-configuration-dialog";
import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EnvironmentName } from "@/components/ui/environment-picker";
import { Lamp } from "@/components/ui/lamp";
import { opensRow } from "@/components/ui/row-open";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatNumber } from "@/i18n/format";
import { describeServe } from "@/lib/conditions";
import { lastEvaluatedIn } from "@/lib/evaluations";
import { useFlagPage } from "@/lib/flag-page";
import { environmentsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag/environments")({
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [read(environmentsQuery(project))]),
  component: FlagEnvironments,
});

/** One environment's row: the environment and the flag's configuration in it. */
type Row = { environment: Environment; configuration: FlagConfiguration };

/**
 * What the flag does in every environment at once, in the project's
 * order: on or off, how many rules, which rollouts and experiments they
 * serve, and when an SDK last evaluated it; each opens on Targeting, or
 * takes another environment's configuration.
 */
function FlagEnvironments() {
  const { i18n, t } = useLingui();
  const { project, flag } = useFlagPage();
  const environments = useQuery(environmentsQuery(project));
  const [copyInto, setCopyInto] = useState<string>();
  const archived = flag.archived_at !== null;
  const several = flag.environments.length > 1;

  const rows = useMemo<Row[]>(
    () =>
      (environments.data ?? []).flatMap((environment) => {
        const configuration = flag.environments.find(
          (candidate) => candidate.environment === environment.key,
        );
        return configuration ? [{ environment, configuration }] : [];
      }),
    [environments.data, flag.environments],
  );

  const columns = useMemo<TableColumn<Row>[]>(
    () => [
      {
        id: "environment",
        header: t`Environment`,
        cell: ({ row }) => (
          // A table cell grows with its content, so a long name wraps
          // rather than widening the sticky column over the row's actions.
          <span className="flex min-w-48 items-center gap-1.5 font-medium">
            <EnvironmentName environment={row.original.environment} wrap />
          </span>
        ),
      },
      {
        id: "state",
        header: t`State`,
        cell: ({ row }) => <Lamp on={row.original.configuration.on} />,
      },
      {
        id: "rules",
        header: t`Rules`,
        cell: ({ row }) => {
          const count = row.original.configuration.rules.length;
          return (
            <span className={count === 0 ? "text-muted-foreground tabular-nums" : "tabular-nums"}>
              {formatNumber(i18n, count)}
            </span>
          );
        },
      },
      {
        id: "rollout",
        header: t`Rollout`,
        cell: ({ row }) => {
          const rollouts = row.original.configuration.rules
            .filter((rule) => rule.serve.kind === "rollout")
            .map((rule) => describeServe(i18n, rule.serve));
          return rollouts.length === 0 ? (
            <span className="text-muted-foreground">
              <Trans>None</Trans>
            </span>
          ) : (
            <span className="flex flex-col">
              {rollouts.map((rollout, index) => (
                <span key={index}>{rollout}</span>
              ))}
            </span>
          );
        },
      },
      {
        id: "experiment",
        header: t`Experiment`,
        cell: ({ row }) => {
          const served = [
            ...new Set(
              row.original.configuration.rules
                .filter((rule) => rule.serve.kind === "experiment")
                .map((rule) => rule.serve.experiment ?? ""),
            ),
          ];
          return served.length === 0 ? (
            <span className="text-muted-foreground">
              <Trans>None</Trans>
            </span>
          ) : (
            <span className="flex flex-col">
              {served.map((experiment) => (
                <Link
                  key={experiment}
                  to="/projects/$project/experiments/$experiment"
                  params={{ project, experiment }}
                  className="font-mono text-xs underline-offset-4 hover:underline"
                >
                  {experiment}
                </Link>
              ))}
            </span>
          );
        },
      },
      {
        id: "evaluated",
        header: t`Last evaluated`,
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-muted-foreground">
            <Moment
              value={lastEvaluatedIn(flag.last_evaluated, row.original.environment.key)}
              relative
            />
          </span>
        ),
      },
      {
        id: "actions",
        header: () => (
          <span className="sr-only">
            <Trans>Actions</Trans>
          </span>
        ),
        cell: ({ row }) => {
          const { environment } = row.original;
          const name = environment.name;
          const copy = (
            <Button variant="ghost" size="sm" onClick={() => setCopyInto(environment.key)}>
              <Trans>Copy from…</Trans>
            </Button>
          );
          return (
            <span className="flex justify-end gap-1">
              <Button variant="ghost" size="sm" asChild>
                <Link
                  {...opensRow}
                  to="/projects/$project/flags/$flag/targeting"
                  params={{ project, flag: flag.key }}
                  search={{ environment: environment.key }}
                  aria-label={t`Open ${name}`}
                >
                  <Trans context="verb on a button">Open</Trans>
                </Link>
              </Button>
              {!several ? null : archived ? (
                <DisabledAction
                  reason={t`The flag is archived. Restore it to change its configurations.`}
                >
                  {copy}
                </DisabledAction>
              ) : environment.protected ? (
                // A copy writes the configuration at once; a protected
                // environment takes no write that changes what its SDKs
                // receive without a review.
                <DisabledAction
                  reason={t`${name} is protected, so a copy is not written into it: it would change what its SDKs receive without a review.`}
                >
                  {copy}
                </DisabledAction>
              ) : (
                <Can permission="flag_configuration.update" whenMissing="disable">
                  {copy}
                </Can>
              )}
            </span>
          );
        },
      },
    ],
    [archived, flag.key, flag.last_evaluated, i18n, project, several, t],
  );

  if (environments.isError && environments.data === undefined) {
    return <QueryError error={environments.error} onRetry={() => void environments.refetch()} />;
  }
  return (
    <>
      <Card list>
        <Table
          caption={t`The flag in every environment`}
          hideCaption
          columns={columns}
          data={rows}
          loading={environments.isPending}
          getRowId={(row) => row.environment.key}
          stickyFirstColumn
        />
      </Card>
      <CopyConfigurationDialog
        project={project}
        flag={flag}
        environments={environments.data ?? []}
        open={copyInto !== undefined}
        onOpenChange={(open) => !open && setCopyInto(undefined)}
        into={copyInto}
      />
    </>
  );
}
