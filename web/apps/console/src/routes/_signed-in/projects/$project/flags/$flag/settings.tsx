import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { DisabledAction } from "@/components/can";
import { FlagDefinitionCard } from "@/components/flag-definition-card";
import { type Retiring, useFlagLifecycle } from "@/components/flag-lifecycle";
import { Button } from "@/components/ui/button";
import { DangerZone, DangerZoneRow } from "@/components/ui/danger-zone";
import { protectedWhereOn } from "@/lib/environments";
import { useFlagPage } from "@/lib/flag-page";
import { environmentsQuery, projectMembersQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag/settings")({
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [
      read(environmentsQuery(project)),
      read(projectMembersQuery(project)),
    ]),
  component: FlagSettings,
});

/**
 * The flag's definition, shared by every environment, and the steps of
 * retiring it: archiving, then restoring or deleting once archived.
 */
function FlagSettings() {
  const { t } = useLingui();
  const { project, flag, nameOf } = useFlagPage();
  const environments = useQuery(environmentsQuery(project));
  const lifecycle = useFlagLifecycle(
    project,
    flag,
    protectedWhereOn(flag, environments.data ?? []),
  );
  const archived = flag.archived_at !== null;

  const action = (step: Retiring, label: ReactNode, refusal?: string) => {
    const why = refusal ?? lifecycle.refused(step);
    // Restoring undoes an archive, so it is not marked as destructive.
    const button = (
      <Button
        variant={step === "restore" ? "outline" : "destructive"}
        onClick={() => lifecycle.ask(step)}
      >
        {label}
      </Button>
    );
    return why === undefined ? button : <DisabledAction reason={why}>{button}</DisabledAction>;
  };

  return (
    <div className="flex flex-col gap-5">
      <FlagDefinitionCard project={project} flag={flag} nameOf={nameOf} />
      <DangerZone>
        {archived ? (
          <DangerZoneRow
            title={<Trans>Restore this flag</Trans>}
            description={
              <Trans>
                SDKs receive the flag again, configured in every environment as it was left.
              </Trans>
            }
            action={action("restore", <Trans>Restore flag</Trans>)}
          />
        ) : (
          <DangerZoneRow
            title={<Trans>Archive this flag</Trans>}
            description={
              <Trans>
                SDKs stop receiving it in every environment and code falls back to its default. It
                can be restored later.
              </Trans>
            }
            action={action("archive", <Trans>Archive flag</Trans>)}
          />
        )}
        <DangerZoneRow
          title={<Trans>Delete this flag</Trans>}
          description={
            <Trans>
              Only an archived flag can be deleted. Its configuration in every environment goes with
              it; its audit entries stay.
            </Trans>
          }
          action={action(
            "delete",
            <Trans>Delete flag</Trans>,
            archived ? undefined : t`Archive the flag before deleting it.`,
          )}
        />
      </DangerZone>
      {lifecycle.dialogs}
    </div>
  );
}
