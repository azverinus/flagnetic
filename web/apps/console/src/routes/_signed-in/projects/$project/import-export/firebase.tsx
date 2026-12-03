import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { PermissionGate } from "@/components/can";
import { FirebaseWizard } from "@/components/firebase-wizard";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";

export const Route = createFileRoute("/_signed-in/projects/$project/import-export/firebase")({
  staticData: { crumb: msg`Import from Firebase` },
  component: FirebaseImport,
});

/**
 * The Firebase import, step by step on a page of its own: it writes, so
 * only a member who may import the project reaches it.
 */
function FirebaseImport() {
  const { t } = useLingui();
  const { project } = Route.useParams();
  return (
    <PermissionGate permission="project.import" title={t`Import from Firebase`}>
      <Page>
        <PageHeader
          title={t`Import from Firebase`}
          description={
            <Trans>
              Turns the parameters of a Firebase Remote Config template into flags, and its
              conditions into rules, in one environment.
            </Trans>
          }
        />
        <FirebaseWizard project={project} />
      </Page>
    </PermissionGate>
  );
}
