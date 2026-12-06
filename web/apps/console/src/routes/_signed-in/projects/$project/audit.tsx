import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, Outlet } from "@tanstack/react-router";

import { useProjectAuditFilters } from "@/components/audit-filters";
import { AuditLog } from "@/components/audit-log";
import { DownloadAudit } from "@/components/download-audit";
import { ProjectAuditEntryLink } from "@/components/project-audit";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { validateProjectAuditSearch } from "@/lib/audit";
import { auditEntriesQuery, environmentsQuery } from "@/lib/queries";
import { readAhead, readKnownMembers } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/projects/$project/audit")({
  validateSearch: validateProjectAuditSearch,
  staticData: { crumb: msg`Audit log` },
  loader: ({ context, params: { project }, location }) =>
    readAhead(context, (read) => [
      read(
        auditEntriesQuery(
          { project },
          validateProjectAuditSearch(location.search as Record<string, unknown>),
        ),
      ),
      read(environmentsQuery(project)),
      ...readKnownMembers(read, project, context.member),
    ]),
  component: ProjectAudit,
});

/** Every change made in the project, by whom and when. */
function ProjectAudit() {
  const { t } = useLingui();
  // A route's search also carries what its children read, such as an open
  // entry's way back; the filters take the log's own alone, so opening an
  // entry does not read the page again or count as a filter.
  const filters = useProjectAuditFilters();
  return (
    <Page>
      <PageHeader
        title={t`Audit log`}
        actions={<DownloadAudit scope={filters.scope} search={filters.search} />}
      />
      <AuditLog filters={filters} EntryLink={ProjectAuditEntryLink} />
      <Outlet />
    </Page>
  );
}
