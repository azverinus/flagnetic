import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { AuditEntityLink } from "@/components/audit-entity-link";
import { AuditEntrySheet } from "@/components/audit-entry-sheet";
import { useEnvironmentName } from "@/components/project-audit";
import { validateProjectAuditSearch } from "@/lib/audit";
import { projectAuditEntryQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

/** One entry of the project's audit log, over the log, the filters kept. */
export const Route = createFileRoute("/_signed-in/projects/$project/audit/$entry")({
  loader: ({ context, params: { project, entry } }) =>
    readAhead(context, (read) => [read(projectAuditEntryQuery(project, entry))]),
  component: ProjectAuditEntry,
});

function ProjectAuditEntry() {
  const { t } = useLingui();
  const { project, entry: id } = Route.useParams();
  const navigate = Route.useNavigate();
  const entry = useQuery(projectAuditEntryQuery(project, id));
  const environmentName = useEnvironmentName(project);
  const environmentId = entry.data?.environment_id;
  const environment = environmentId ? environmentName(environmentId) : undefined;

  return (
    <AuditEntrySheet
      entry={entry.data}
      pending={entry.isPending}
      error={entry.error}
      onRetry={() => void entry.refetch()}
      place={environment ? { label: t`Environment`, value: environment } : undefined}
      entityLink={entry.data ? <AuditEntityLink entry={entry.data} project={project} /> : null}
      onClose={() =>
        void navigate({
          to: "/projects/$project/audit",
          params: { project },
          search: (current) => validateProjectAuditSearch(current),
        })
      }
    />
  );
}
