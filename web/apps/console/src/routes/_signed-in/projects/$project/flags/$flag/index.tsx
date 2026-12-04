import { createFileRoute, redirect } from "@tanstack/react-router";

import { validateFlagDetailSearch } from "@/lib/flag-detail";

/**
 * A flag's page opens on its targeting. An address written before the
 * tabs were routes still opens what it meant: the History tab, or the
 * audit entry it had open in its drawer, or the environment and tester.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/flags/$flag/")({
  beforeLoad: ({ params, location }) => {
    const search = validateFlagDetailSearch(location.search as Record<string, unknown>);
    if (search.tab === "history" && search.entry) {
      throw redirect({
        to: "/projects/$project/audit/$entry",
        params: { project: params.project, entry: search.entry },
        replace: true,
      });
    }
    if (search.tab === "history") {
      throw redirect({ to: "/projects/$project/flags/$flag/history", params, replace: true });
    }
    throw redirect({
      to: "/projects/$project/flags/$flag/targeting",
      params,
      search: { environment: search.environment, tester: search.tester },
      replace: true,
    });
  },
});
