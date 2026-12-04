import type { Environment, Flag, FlagConfiguration, UnitType } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useContext } from "react";

import { ConfigurationEditor } from "@/components/configuration-editor";
import { FlagOnOff } from "@/components/flag-on-off";
import { OverridesSection } from "@/components/overrides-section";
import { QueryError } from "@/components/query-error";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EnvironmentPicker, type PickedEnvironment } from "@/components/ui/environment-picker";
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
} from "@/lib/queries";
import { useEnvironmentInAddress } from "@/lib/use-environment-in-address";

export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag/targeting")({
  validateSearch: validateFlagTargetingSearch,
  component: FlagTargeting,
});

/**
 * What the flag serves in one environment, chosen above the configuration:
 * the environment the address names, else the one shown last in the
 * project, else the first.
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
  const closeTester = () => {
    void navigate({ search: (prev) => ({ ...prev, tester: undefined }), replace: true });
    testerButton.current?.focus();
  };

  return (
    <div className="flex flex-col gap-4">
      <EnvironmentPicker
        environments={choices}
        value={configuration?.environment}
        onChange={choose}
        states={flag.environments.map(({ environment: key, on }) => ({ environment: key, on }))}
        className="self-start"
      />
      {configuration ? (
        <EnvironmentPage
          // Another environment starts afresh: its drafts and dialogs are its own.
          key={configuration.environment}
          project={project}
          flag={flag}
          configuration={configuration}
          environment={known}
          environmentsRead={{
            error: environments.error,
            retry: () => void environments.refetch(),
          }}
          unitTypes={unitTypes.data ?? []}
          nameOf={nameOf}
          tester={search.tester ? { onClose: closeTester } : undefined}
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
  /** Reading the environments again, and why they could not be read. */
  environmentsRead: { error: unknown; retry: () => void };
  unitTypes: readonly UnitType[];
  nameOf: (member: string) => string;
  /** The tester beside the configuration, while it is open. */
  tester?: { onClose: () => void };
};

/**
 * What the flag serves in one environment, in the order evaluation reads
 * it: whether it is on, its off variation, overrides, prerequisites,
 * rules and fallthrough.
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
  // An override is written at once, on its own, and a protected environment
  // refuses every write that changes what its SDKs receive, with no change
  // request that carries one, so overrides are read there.
  const overridesProtected = environment?.protected
    ? t`The environment is protected, so overrides are not added or removed here: each would change what its SDKs receive without a review.`
    : undefined;
  const attributes = useQuery(attributesQuery(project));
  const segments = useQuery(segmentsQuery(project));
  const flags = useQuery(flagChoicesQuery(project));
  const experiments = useQuery(flagExperimentsQuery(project, flag.key));
  const reads = [attributes, segments, flags, experiments];
  // A refetch that failed keeps the data it held, and with it the editor.
  const failed = reads.find((read) => read.isError && read.data === undefined);

  const switches = <FlagOnOff {...props} frozen={frozen !== undefined} />;

  return (
    <div className="flex flex-col gap-5">
      <WaitingChangeRequests
        project={project}
        flag={flag.key}
        environment={configuration.environment}
      />
      {frozen ? (
        <p role="status" className="rounded-md border bg-muted/40 p-3 text-sm">
          {frozen}
        </p>
      ) : missing !== undefined ? (
        <p role="status" className="rounded-md border bg-muted/40 p-3 text-sm">
          {missing}
        </p>
      ) : editing.kind === "propose" ? (
        <p role="status" className="rounded-md border bg-muted/40 p-3 text-sm">
          <Trans>
            The environment is protected: changes to its configuration are proposed as change
            requests and go live once approved and applied.
          </Trans>
        </p>
      ) : null}
      {failed ? (
        <>
          <Card>
            <CardHeader title={<Trans>Serving</Trans>} />
            <CardContent>{switches}</CardContent>
          </Card>
          <QueryError error={failed.error} onRetry={() => void failed.refetch()} />
        </>
      ) : environment && attributes.data && segments.data && flags.data && experiments.data ? (
        <ConfigurationEditor
          // A configuration of another environment starts a draft of its own.
          key={configuration.environment}
          project={project}
          flag={flag}
          configuration={configuration}
          environment={environment}
          declarations={{
            attributes: attributes.data,
            unitTypes: props.unitTypes,
            segments: segments.data,
            flags: flags.data,
            experiments: experiments.data,
          }}
          switches={switches}
          overrides={
            // The archived flag's reason is the page's status above; saying it
            // again under the overrides would repeat it.
            <OverridesSection {...props} frozen={frozen ? true : overridesProtected} />
          }
          readOnly={frozen ?? missing}
          proposes={editing.kind === "propose"}
          tester={props.tester}
        />
      ) : (
        <>
          <Card>
            <CardHeader title={<Trans>Serving</Trans>} />
            <CardContent>
              {switches}
              <div className="flex flex-col gap-3" aria-busy>
                <Skeleton className="h-9 w-64" />
                <Skeleton className="h-32 w-full" />
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
