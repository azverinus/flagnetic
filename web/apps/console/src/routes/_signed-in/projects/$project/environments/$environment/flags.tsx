import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { EnvironmentFlags } from "@/components/environment-flags";
import { useEnvironmentPage, validateEnvironmentFlagsSearch } from "@/lib/environment-page";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/environments/$environment/flags",
)({
  validateSearch: validateEnvironmentFlagsSearch,
  component: EnvironmentFlagsTab,
});

/**
 * The flags as the environment serves them, the search, facets and page
 * held in the address so a link opens the list narrowed. Searching and
 * paging replace the address rather than adding to the history.
 */
function EnvironmentFlagsTab() {
  const { project, environment } = useEnvironmentPage();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <EnvironmentFlags
      project={project}
      environment={environment}
      search={search}
      onSearch={(q) =>
        void navigate({ search: (prev) => ({ ...prev, q, cursor: undefined }), replace: true })
      }
      onPage={(cursor) => void navigate({ search: (prev) => ({ ...prev, cursor }), replace: true })}
    />
  );
}
