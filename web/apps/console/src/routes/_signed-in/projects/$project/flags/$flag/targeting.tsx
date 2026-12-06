import type { Environment, Flag, FlagConfiguration, UnitType } from "@flagnetic/api";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useContext } from "react";

import { ConfigurationEditor } from "@/components/configuration-editor";
import { QueryError } from "@/components/query-error";
import { Banner } from "@/components/ui/banner";
import { EnvironmentBar } from "@/components/ui/environment-bar";
import type { PickedEnvironment } from "@/components/ui/environment-picker";
import { Skeleton } from "@/components/ui/skeleton";
import { WaitingChangeRequests } from "@/components/waiting-change-requests";
import { AccessContext, missingPermissionReason } from "@/lib/access";
import { configurationEditing } from "@/lib/change-requests";
import { validateFlagTargetingSearch } from "@/lib/flag-detail";
import { useFlagPage } from "@/lib/flag-page";
import {
  attributesQuery,
  environmentsQuery,
  flagChoicesQuery,
  flagExperimentsQuery,
  segmentsQuery,
  unitTypesQuery,
  flagWaitingQuery,
} from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { useEnvironmentInAddress } from "@/lib/use-environment-in-address";

export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag/targeting")({
  validateSearch: validateFlagTargetingSearch,
  loader: ({ context, params: { project, flag } }) =>
    readAhead(context, (read) => [
      read(environmentsQuery(project)),
      read(unitTypesQuery(project)),
      read(attributesQuery(project)),
      read(segmentsQuery(project)),
      read(flagChoicesQuery(project)),
      read(flagExperimentsQuery(project, flag)),
      read(flagWaitingQuery(project, flag)),
    ]),
  component: FlagTargeting,
});

/**
 * What the flag serves in one environment: the environment bar above,
 * then that environment's targeting. The environment is the one the
 * address names, else the one shown last in the project, else the first.
 */
function FlagTargeting() {
  const { project, flag, nameOf, testerButton } = useFlagPage();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const environments = useQuery(environmentsQuery(project));
  const unitTypes = useQuery(unitTypesQuery(project));
  const choices = flagEnvironments(flag, environments.data);
  const { environment, choose } = useEnvironmentInAddress(
    project,
    environments.data ? choices : undefined,
    { resets: [] },
  );
  const configuration =
    flag.environments.find((candidate) => candidate.environment === environment) ??
    flag.environments[0];
  const known = environments.data?.find((env) => env.key === configuration?.environment);
  // Closing the tester returns the keyboard to the button that opens it.
  const setTester = (open: boolean) => {
    void navigate({
      search: (prev) => ({ ...prev, tester: open ? (true as const) : undefined }),
      replace: true,
    });
    if (!open) testerButton.current?.focus();
  };

  return (
    <div className="flex flex-col gap-4">
      <EnvironmentBar
        environments={choices}
        value={configuration?.environment}
        onChange={choose}
        states={flag.environments.map(({ environment: key, on }) => ({ environment: key, on }))}
      />
      {configuration ? (
        <EnvironmentPage
          // Another environment starts afresh: its drafts and dialogs are its own.
          key={configuration.environment}
          project={project}
          flag={flag}
          configuration={configuration}
          environment={known}
          environments={choices}
          projectEnvironments={environments.data ?? []}
          environmentsRead={{
            error: environments.error,
            retry: () => void environments.refetch(),
          }}
          unitTypes={unitTypes.data ?? []}
          nameOf={nameOf}
          onSwitch={choose}
          tester={{ open: search.tester === true, onOpenChange: setTester }}
        />
      ) : null}
    </div>
  );
}

/**
 * The environments the flag has a configuration in, in the project's
 * order; until the project's environments are read, or when they cannot
 * be, the flag's own, named by their keys.
 */
function flagEnvironments(
  flag: Flag,
  environments: readonly Environment[] | undefined,
): PickedEnvironment[] {
  const keys = new Set(flag.environments.map((configuration) => configuration.environment));
  if (environments) return environments.filter((environment) => keys.has(environment.key));
  return flag.environments.map(({ environment }) => ({
    key: environment,
    name: environment,
    protected: false,
  }));
}

type EnvironmentPageProps = {
  project: string;
  flag: Flag;
  configuration: FlagConfiguration;
  /** The environment, once the project's environments are read. */
  environment: Environment | undefined;
  environments: readonly PickedEnvironment[];
  projectEnvironments: readonly Environment[];
  /** Reading the environments again, and why they could not be read. */
  environmentsRead: { error: unknown; retry: () => void };
  unitTypes: readonly UnitType[];
  nameOf: (member: string) => string;
  onSwitch: (key: string) => void;
  tester: { open: boolean; onOpenChange: (open: boolean) => void };
};

/**
 * One environment's targeting, once what it names is read: the project's
 * attributes, segments, flags and the flag's experiments.
 */
function EnvironmentPage(props: EnvironmentPageProps) {
  const { i18n, t } = useLingui();
  const { project, flag, configuration, environment } = props;
  const access = useContext(AccessContext);
  const archived = flag.archived_at !== null;
  const frozen = archived
    ? t`The flag is archived. Restore it to change its configurations.`
    : undefined;
  // A protected environment's configuration is proposed for review, so it
  // is edited by whoever may propose; until the environments are read it
  // is taken as unprotected, which the server judges on saving anyway.
  const editing = configurationEditing(environment?.protected ?? false, access.permissions);
  const missing =
    editing.kind === "read"
      ? missingPermissionReason(i18n, editing.missing, access.roles)
      : undefined;
  const attributes = useQuery(attributesQuery(project));
  const segments = useQuery(segmentsQuery(project));
  const flags = useQuery(flagChoicesQuery(project));
  const experiments = useQuery(flagExperimentsQuery(project, flag.key));
  const reads = [attributes, segments, flags, experiments];
  // A refetch that failed keeps the data it held, and with it the editor.
  const failed = reads.find((read) => read.isError && read.data === undefined);

  if (failed) {
    return <QueryError error={failed.error} onRetry={() => void failed.refetch()} />;
  }
  if (!environment && props.environmentsRead.error) {
    return (
      <QueryError error={props.environmentsRead.error} onRetry={props.environmentsRead.retry} />
    );
  }
  if (!(environment && attributes.data && segments.data && flags.data && experiments.data)) {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  return (
    <ConfigurationEditor
      project={project}
      flag={flag}
      configuration={configuration}
      environment={environment}
      environments={props.environments}
      projectEnvironments={props.projectEnvironments}
      declarations={{
        attributes: attributes.data,
        unitTypes: props.unitTypes,
        segments: segments.data,
        flags: flags.data,
        experiments: experiments.data,
      }}
      nameOf={props.nameOf}
      onSwitch={props.onSwitch}
      notices={
        <>
          <WaitingChangeRequests
            project={project}
            flag={flag.key}
            environment={configuration.environment}
          />
          {frozen ? (
            <Banner role="status" title={frozen} />
          ) : missing !== undefined ? (
            <Banner role="status" title={missing} />
          ) : null}
        </>
      }
      readOnly={frozen ?? missing}
      frozen={frozen !== undefined}
      proposes={editing.kind === "propose"}
      tester={props.tester}
    />
  );
}
