import {
  type AuditEntry,
  type Environment,
  type Flag,
  type FlagConfiguration,
  revertFlagConfiguration,
} from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ExternalLinkIcon, HistoryIcon, Undo2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import type { Place } from "@/components/audit-log";
import { Can } from "@/components/can";
import { ExpandableHistory } from "@/components/expandable-history";
import { useEnvironmentPlace } from "@/components/project-audit";
import { type Proposal, ProposeDialog } from "@/components/propose-dialog";
import { QueryError } from "@/components/query-error";
import { ConfigurationDiff, DefinitionDiff } from "@/components/structural-diff-view";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { FacetFilter } from "@/components/ui/facet-filter";
import { ListFooter } from "@/components/ui/list-footer";
import { Toolbar } from "@/components/ui/toolbar";
import { actionLabel, actorOptions } from "@/lib/audit";
import { environmentLabel } from "@/lib/environments";
import { ApiError, unwrap } from "@/lib/errors";
import { flagActions, flagHistoryFacets, type FlagHistorySearch } from "@/lib/flag-detail";
import {
  configurationSides,
  definitionSides,
  revertVersion,
  versionBefore,
} from "@/lib/flag-history";
import { ifMatch } from "@/lib/http";
import {
  auditQueryKey,
  environmentsQuery,
  flagHistoryQuery,
  flagQuery,
  projectMembersQuery,
} from "@/lib/queries";
import { diffConfigurations, diffDefinitions } from "@/lib/structural-diff";
import { useConfigurationAnswer } from "@/lib/use-configuration-answer";

export type FlagHistoryProps = {
  project: string;
  flag: Flag;
  /** The facets in force, as the address holds them. */
  facets: FlagHistorySearch;
  /** Applies other facets, in place of the history entry. */
  onFacets: (facets: FlagHistorySearch) => void;
  nameOf: (member: string) => string;
};

/**
 * Every change to a flag, its definition and its configuration in every
 * environment, newest first and a page at a time, narrowed by
 * environment, action and actor. A row opens in place to what it
 * changed; one that changed a configuration offers to revert the
 * configuration to the version it made, and every row opens its audit
 * entry.
 */
export function FlagHistory({ project, flag, facets, onFacets, nameOf }: FlagHistoryProps) {
  const { i18n, t } = useLingui();
  const environments = useQuery(environmentsQuery(project));
  const members = useQuery(projectMembersQuery(project));
  const environmentPlace = useEnvironmentPlace(project);
  const place = useMemo<Place>(
    () => ({
      label: environmentPlace.label,
      // A change to the definition applies in every environment.
      of: (entry) => (entry.environment_id ? environmentPlace.of(entry) : t`Every environment`),
    }),
    [environmentPlace, t],
  );
  // The cursor of the page shown, and those of the pages before it, so
  // "Previous" goes back one page at a time; other facets start again
  // from the newest page.
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const facetsKey = JSON.stringify(facets);
  const [facetsOfCursors, setFacetsOfCursors] = useState(facetsKey);
  if (facetsOfCursors !== facetsKey) {
    setFacetsOfCursors(facetsKey);
    setCursors([undefined]);
  }
  const cursor = cursors.at(-1);
  const page = useQuery(flagHistoryQuery(project, flag.id, cursor, facets));
  const entries = useMemo(() => page.data?.items ?? [], [page.data]);
  const next = page.data?.next_cursor ?? undefined;

  const known = useMemo(
    () =>
      (members.data ?? []).map((member) => ({
        value: member.member,
        label: member.display_name || member.email,
      })),
    [members.data],
  );
  const actors = useMemo(
    () => actorOptions(i18n, known, entries, facets.actor),
    [i18n, known, entries, facets.actor],
  );
  const facet = (name: keyof FlagHistorySearch) => ({
    value: facets[name] ?? [],
    onChange: (values: string[]) =>
      onFacets({ ...facets, [name]: values.length > 0 ? values : undefined }),
  });
  const filtered = flagHistoryFacets.some((name) => facets[name] !== undefined);
  const byEnvironment = (id: string | null) =>
    environments.data?.find((environment) => environment.id === id);

  return (
    <div className="flex flex-col gap-3">
      <Toolbar
        facets={
          <>
            <FacetFilter
              label={t`Environment`}
              options={(environments.data ?? []).map((environment) => ({
                value: environment.id,
                label: environmentLabel(i18n, environment),
              }))}
              {...facet("environment")}
            />
            <FacetFilter
              label={t`Action`}
              options={flagActions.map((action) => ({
                value: action,
                label: actionLabel(i18n, action),
              }))}
              {...facet("action")}
            />
            <FacetFilter label={t`Actor`} options={actors} {...facet("actor")} />
          </>
        }
        filtered={filtered}
        onReset={() => onFacets({})}
      />
      {page.isError ? (
        <QueryError error={page.error} onRetry={() => void page.refetch()} />
      ) : entries.length === 0 && !page.isPending && cursor === undefined ? (
        <Card list>
          <EmptyState
            icon={<HistoryIcon />}
            title={
              filtered ? (
                <Trans>No change matches these filters.</Trans>
              ) : (
                <Trans>Nothing has changed on this flag yet.</Trans>
              )
            }
          />
        </Card>
      ) : (
        <>
          <Card list>
            <ExpandableHistory
              caption={t`History of the flag`}
              entries={entries}
              loading={page.isPending}
              place={place}
              diff={(entry) => <HistoryEntryChanges entry={entry} nameOf={nameOf} />}
              expanded={(entry) => {
                const environment = byEnvironment(entry.environment_id);
                const current = flag.environments.find(
                  (configuration) => configuration.environment === environment?.key,
                );
                return environment && current ? (
                  <RevertAction
                    project={project}
                    flag={flag}
                    entry={entry}
                    environment={environment}
                    current={current}
                  />
                ) : null;
              }}
              actions={(entry) => (
                <Button variant="ghost" size="icon" asChild>
                  <Link
                    to="/projects/$project/audit/$entry"
                    params={{ project, entry: entry.id }}
                    aria-label={t`Open the audit entry`}
                    title={t`Open the audit entry`}
                  >
                    <ExternalLinkIcon aria-hidden />
                  </Link>
                </Button>
              )}
            />
          </Card>
          <ListFooter
            label={t`Pages of the history`}
            count={entries.length}
            items={(n) => t`${plural(n, { one: "# change", other: "# changes" })}`}
            busy={page.isFetching}
            onPrevious={cursors.length > 1 ? () => setCursors(cursors.slice(0, -1)) : undefined}
            onNext={next === undefined ? undefined : () => setCursors([...cursors, next])}
          />
        </>
      )}
    </div>
  );
}

/** What a history entry changed, item by item, when it changed a configuration or the definition. */
function HistoryEntryChanges({
  entry,
  nameOf,
}: {
  entry: AuditEntry;
  nameOf: (member: string) => string;
}) {
  const configuration = configurationSides(entry);
  if (configuration?.before && configuration.after) {
    return (
      <ConfigurationDiff changes={diffConfigurations(configuration.before, configuration.after)} />
    );
  }
  const definition = definitionSides(entry);
  if (definition?.before && definition.after) {
    return (
      <DefinitionDiff
        changes={diffDefinitions(definition.before, definition.after)}
        nameOf={nameOf}
      />
    );
  }
  return null;
}

/**
 * Writing again, whole, the configuration a history entry made, or the
 * one from before its change, rule identifiers and salts included, so a
 * rollout's units stay where they were. It is based on the version the page shows; a configuration
 * changed since is refused and read again, so confirming again is based
 * on the newer one.
 */
function RevertAction({
  project,
  flag,
  entry,
  environment,
  current,
}: {
  project: string;
  flag: Flag;
  entry: AuditEntry;
  environment: Environment;
  current: FlagConfiguration;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const answered = useConfigurationAnswer(project, flag.key);
  // The version the member asked to revert to, while confirming.
  const [asking, setAsking] = useState<number>();
  const [proposing, setProposing] = useState<Proposal>();
  const made = revertVersion(entry, current.version);
  const earlier = versionBefore(entry, current.version);
  const now = current.version;
  const name = environment.name;

  const revert = useMutation({
    mutationFn: (to: number) =>
      unwrap(
        revertFlagConfiguration({
          path: { project, flag: flag.key, environment: environment.key },
          body: { version: to },
          headers: ifMatch(current.version),
        }),
      ),
    meta: { toast: false },
    onSuccess: (configuration, to) => {
      answered(configuration);
      void queryClient.invalidateQueries({ queryKey: auditQueryKey });
      setAsking(undefined);
      toast.success(t`The configuration in ${name} is back to version ${to}.`);
    },
    onError: (error, to) => {
      if (error instanceof ApiError && error.code === "version_mismatch") {
        void queryClient.invalidateQueries({ queryKey: flagQuery(project, flag.key).queryKey });
      }
      // A protected environment is reverted through review: the same
      // revert is offered as a change request, which the server fills
      // with the version reverted to.
      if (error instanceof ApiError && error.code === "change_request_required") {
        setAsking(undefined);
        setProposing({
          kind: "flag_configuration",
          flag: flag.key,
          environment: environment.key,
          revert_to: to,
        });
      }
    },
  });

  const atThisVersion =
    configurationSides(entry)?.after?.version === current.version ? (
      <p className="text-sm text-muted-foreground">
        <Trans>The configuration in {name} is at this version now.</Trans>
      </p>
    ) : null;
  if (made === undefined && earlier === undefined) return atThisVersion;
  if (flag.archived_at !== null) {
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>The flag is archived. Restore it to change its configurations.</Trans>
      </p>
    );
  }
  const ask = (version: number) => {
    revert.reset();
    setAsking(version);
  };
  const version = asking;
  const proposedVersion = proposing?.revert_to;
  return (
    <>
      {atThisVersion}
      {made !== undefined ? (
        <Can permission="flag_configuration.revert" whenMissing="disable">
          <Button variant="outline" onClick={() => ask(made)}>
            <Undo2Icon aria-hidden />
            <Trans>Revert to this version</Trans>
          </Button>
        </Can>
      ) : null}
      {earlier !== undefined ? (
        <Can permission="flag_configuration.revert" whenMissing="disable">
          <Button variant="outline" onClick={() => ask(earlier)}>
            <Undo2Icon aria-hidden />
            <Trans>Revert to the version before</Trans>
          </Button>
        </Can>
      ) : null}
      <ConfirmDialog
        open={version !== undefined}
        onOpenChange={(open) => !open && setAsking(undefined)}
        title={t`Revert to version ${version}`}
        confirmLabel={<Trans>Revert</Trans>}
        pending={revert.isPending}
        refusal={revert.error}
        onConfirm={() => version !== undefined && revert.mutate(version)}
      >
        <p>
          <Trans>
            The configuration in {name}, now at version {now}, becomes again what version {version}{" "}
            was: on or off, its variations, overrides, prerequisites and rules, with the rules'
            identifiers and salts, so rollouts keep their units.
          </Trans>
        </p>
      </ConfirmDialog>
      <ProposeDialog
        project={project}
        proposal={proposing}
        onOpenChange={(open) => !open && setProposing(undefined)}
        onProposed={() => setProposing(undefined)}
      >
        <p className="text-sm">
          <Trans>
            {name} is protected, so reverting its configuration to version {proposedVersion} goes
            through a change request. What it proposes is that version, as it was; nobody edits it.
          </Trans>
        </p>
      </ProposeDialog>
    </>
  );
}
