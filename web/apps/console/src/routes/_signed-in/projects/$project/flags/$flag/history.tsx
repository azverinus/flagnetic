import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { FlagHistory } from "@/components/flag-history";
import { validateFlagHistorySearch } from "@/lib/flag-detail";
import { useFlagPage } from "@/lib/flag-page";
import { environmentsQuery, flagHistoryQuery, flagQuery, projectMembersQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag/history")({
  validateSearch: validateFlagHistorySearch,
  loader: ({ context, params: { project, flag }, location }) => {
    const facets = validateFlagHistorySearch(location.search as Record<string, unknown>);
    return readAhead(context, (read) => [
      read(flagQuery(project, flag)).then(({ id }) =>
        read(flagHistoryQuery(project, id, undefined, facets)),
      ),
      read(environmentsQuery(project)),
      read(projectMembersQuery(project)),
    ]);
  },
  component: FlagHistoryTab,
});

/** The flag's history, its facets held in the address so a link opens it narrowed. */
function FlagHistoryTab() {
  const { project, flag, nameOf } = useFlagPage();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <FlagHistory
      project={project}
      flag={flag}
      facets={search}
      onFacets={(facets) => void navigate({ search: facets, replace: true })}
      nameOf={nameOf}
    />
  );
}
