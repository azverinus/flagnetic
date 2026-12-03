import { Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";

import { ExportProject } from "@/components/export-project";
import { ImportProject } from "@/components/import-project";
import { Button } from "@/components/ui/button";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { SettingsSection } from "@/components/ui/settings-section";
import { useCan } from "@/lib/access";

export const Route = createFileRoute("/_signed-in/projects/$project/import-export/")({
  component: ImportExport,
});

/**
 * Where a project's configuration leaves and enters as a project
 * document. Every reader of the project exports; the sections that write
 * are listed to owners alone, since nobody else may import. The Firebase
 * import is a walk of its own, on its own page.
 */
function ImportExport() {
  const { t } = useLingui();
  const { project } = Route.useParams();
  const mayImport = useCan("project.import");
  return (
    <Page>
      <PageHeader
        title={t`Import and export`}
        description={
          <Trans>
            Move the project's configuration as one project document, in JSON or YAML. Members,
            tokens, SDK keys, webhooks, change requests and the audit log are never in it.
          </Trans>
        }
      />
      <SettingsSection
        title={t({ message: "Export", context: "section title" })}
        description={
          <Trans>
            Downloads the flags, segments, experiments, environments, unit types and attributes of
            the project, with the rule ids and salts that keep every unit in its bucket.
          </Trans>
        }
      >
        <ExportProject project={project} />
      </SettingsSection>
      {mayImport ? (
        <>
          <SettingsSection
            title={t`Import`}
            description={
              <Trans>
                Merges a project document into this project, or replaces the project's configuration
                with it. You see everything it would create, update and delete before you apply it.
              </Trans>
            }
          >
            <ImportProject project={project} />
          </SettingsSection>
          <SettingsSection
            title={t`Import from Firebase`}
            description={
              <Trans>
                Turns the parameters of a Firebase Remote Config template into flags, and its
                conditions into rules, in one environment. You see the flags, rules and warnings
                before you apply it.
              </Trans>
            }
          >
            <div>
              <Button variant="outline" asChild>
                <Link to="/projects/$project/import-export/firebase" params={{ project }}>
                  <Trans>Start the import</Trans>
                  <ArrowRightIcon aria-hidden />
                </Link>
              </Button>
            </div>
          </SettingsSection>
        </>
      ) : null}
    </Page>
  );
}
