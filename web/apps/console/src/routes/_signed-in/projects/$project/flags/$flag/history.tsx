import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { FlagHistory } from "@/components/flag-history";
import { validateFlagHistorySearch } from "@/lib/flag-detail";
import { useFlagPage } from "@/lib/flag-page";

export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag/history")({
  validateSearch: validateFlagHistorySearch,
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
