import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, isRedirect, redirect } from "@tanstack/react-router";
import { LayersIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { NewProjectDialog } from "@/components/new-project-dialog";
import { ProjectCards } from "@/components/project-cards";
import { QueryError } from "@/components/query-error";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { Toolbar } from "@/components/ui/toolbar";
import { lastProject } from "@/lib/preferences";
import { meQuery, projectsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

type ProjectsSearch = {
  /** Set to list every project instead of reopening the last one. */
  all?: true;
  /** Words the name, key or description of a listed project holds. */
  q?: string;
};

function validateProjectsSearch(search: Record<string, unknown>): ProjectsSearch {
  const out: ProjectsSearch = {};
  if (search.all === true || search.all === "true") out.all = true;
  if (typeof search.q === "string" && search.q.trim() !== "") out.q = search.q.trim();
  return out;
}

/** Whether a project's name, key or description holds the search, in any case. */
function matches(project: { name: string; key: string; description: string }, q: string) {
  const needle = q.toLocaleLowerCase();
  return [project.name, project.key, project.description].some((text) =>
    text.toLocaleLowerCase().includes(needle),
  );
}

export const Route = createFileRoute("/_signed-in/")({
  validateSearch: validateProjectsSearch,
  beforeLoad: async ({ context, search }) => {
    // A member searching the list stays on it.
    if (search.all || search.q) return;
    const last = lastProject();
    if (!last) return;
    try {
      // Reopened only while the member still holds a grant in it.
      const projects = await context.queryClient.ensureQueryData(projectsQuery);
      if (projects.some((project) => project.key === last)) {
        throw redirect({ to: "/projects/$project", params: { project: last } });
      }
    } catch (error) {
      if (isRedirect(error)) throw error;
      // The list renders its own error below.
    }
  },
  staticData: { crumb: msg`Projects` },
  loader: ({ context }) => readAhead(context, (read) => [read(projectsQuery)]),
  component: Projects,
});

/**
 * The projects the member holds a grant in, every project for an instance
 * admin, as cards found by a search of the list already read. An instance
 * admin creates a project here in a dialog.
 */
function Projects() {
  const { t } = useLingui();
  const navigate = Route.useNavigate();
  const search = Route.useSearch();
  const { data: me } = useSuspenseQuery(meQuery);
  const projects = useQuery(projectsQuery);
  const [creating, setCreating] = useState(false);
  const instanceAdmin = me.member?.instance_admin === true;

  const newProject = instanceAdmin ? (
    <Button onClick={() => setCreating(true)}>
      <PlusIcon aria-hidden />
      <Trans>New project</Trans>
    </Button>
  ) : null;
  // The header carries the create action once projects are known to exist:
  // while the list loads, fails or is empty, the empty state carries it.
  const known = (projects.data?.length ?? 0) > 0;
  const q = search.q ?? "";
  const shown = (projects.data ?? []).filter((project) => q === "" || matches(project, q));

  return (
    <Page>
      <PageHeader
        title={t`Projects`}
        description={<Trans>Choose a project to work in.</Trans>}
        actions={known ? newProject : null}
      />
      {projects.isError ? (
        <QueryError error={projects.error} onRetry={() => void projects.refetch()} />
      ) : projects.data?.length === 0 ? (
        <Card list>
          <EmptyState
            icon={<LayersIcon />}
            title={<Trans>No projects yet</Trans>}
            description={
              instanceAdmin ? (
                <Trans>Create the first project to start declaring what it serves.</Trans>
              ) : (
                <Trans>
                  You hold no grant in any project yet. Ask a project owner or an instance admin.
                </Trans>
              )
            }
            action={newProject}
          />
        </Card>
      ) : (
        <>
          <Toolbar
            search={{
              value: q,
              placeholder: t`Search projects`,
              onChange: (value) =>
                void navigate({
                  search: (prev) => ({
                    ...prev,
                    q: value.trim() === "" ? undefined : value.trim(),
                  }),
                  replace: true,
                }),
            }}
          />
          <ProjectCards
            label={t`Projects`}
            projects={shown}
            loading={projects.isPending}
            empty={
              <p className="text-sm text-muted-foreground">
                <Trans>No project matches the search.</Trans>
              </p>
            }
          />
        </>
      )}
      <NewProjectDialog open={creating} onClose={() => setCreating(false)} />
    </Page>
  );
}
