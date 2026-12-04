import { createFileRoute, redirect } from "@tanstack/react-router";

import { validateFlagDetailSearch } from "@/lib/flag-detail";
import { environmentsQuery } from "@/lib/queries";

/**
 * A flag's page opens on its targeting. An address written before the
 * tabs were routes still opens what it meant: the History tab, or the
 * audit entry it had open in its drawer, or the environment and tester.
 * The History tab filters by environment identifier where the old address
 * named the environment by key, so the key is looked up; one the project
 * no longer has leaves the history unfiltered.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag/")({
  beforeLoad: async ({ context, params, location }) => {
    const search = validateFlagDetailSearch(location.search as Record<string, unknown>);
    if (search.tab === "history" && search.entry) {
      throw redirect({
        to: "/projects/$project/audit/$entry",
        params: { project: params.project, entry: search.entry },
        replace: true,
      });
    }
    if (search.tab === "history") {
      const environments = search.environment
        ? await context.queryClient
            .ensureQueryData(environmentsQuery(params.project))
            .catch(() => [])
        : [];
      const id = environments.find((each) => each.key === search.environment)?.id;
      throw redirect({
        to: "/projects/$project/flags/$flag/history",
        params,
        search: id ? { environment: [id] } : {},
        replace: true,
      });
    }
    throw redirect({
      to: "/projects/$project/flags/$flag/targeting",
      params,
      search: { environment: search.environment, tester: search.tester },
      replace: true,
    });
  },
});
