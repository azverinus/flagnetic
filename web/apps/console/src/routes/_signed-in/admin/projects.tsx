import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { FileUpIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { CreateFromDocumentDialog } from "@/components/create-from-document";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { ProjectsTable } from "@/components/projects-table";
import { QueryError } from "@/components/query-error";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { projectsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/admin/projects")({
  staticData: { crumb: msg`Projects` },
  loader: ({ context }) => readAhead(context, (read) => [read(projectsQuery)]),
  component: InstanceProjects,
});

/**
 * Every project of the instance with its counts, and the dialogs that
 * create one: a new project with its default environments, unit types
 * and standard attributes, or one from a project document.
 */
function InstanceProjects() {
  const { t } = useLingui();
  const projects = useQuery(projectsQuery);
  const [creating, setCreating] = useState<"new" | "document" | null>(null);
  const close = () => setCreating(null);

  return (
    <Page>
      <PageHeader
        title={t`Projects`}
        description={<Trans>Every project of the instance.</Trans>}
        actions={
          <>
            <Button variant="outline" onClick={() => setCreating("document")}>
              <FileUpIcon aria-hidden />
              <Trans>Create from a document</Trans>
            </Button>
            <Button onClick={() => setCreating("new")}>
              <PlusIcon aria-hidden />
              <Trans>New project</Trans>
            </Button>
          </>
        }
      />
      {projects.isError ? (
        <QueryError error={projects.error} onRetry={() => void projects.refetch()} />
      ) : (
        <Card list>
          <ProjectsTable
            caption={t`All projects`}
            projects={projects.data ?? []}
            loading={projects.isPending}
            empty={<Trans>No projects yet</Trans>}
          />
        </Card>
      )}
      <NewProjectDialog open={creating === "new"} onClose={close} />
      <CreateFromDocumentDialog open={creating === "document"} onClose={close} />
    </Page>
  );
}
