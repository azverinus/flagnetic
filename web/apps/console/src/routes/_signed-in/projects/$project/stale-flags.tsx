import { createFileRoute, redirect } from "@tanstack/react-router";

import { validateStaleFlagsSearch } from "@/lib/stale-flags";

/**
 * The stale flags are a view of the flags list: the address that once held
 * their screen opens that view, narrowed by the reasons it asked for. Its
 * page is dropped, since the list pages in an order of its own.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/stale-flags")({
  validateSearch: validateStaleFlagsSearch,
  beforeLoad: ({ params, search }) => {
    throw redirect({
      to: "/projects/$project/flags",
      params,
      search: { view: "stale", ...(search.reason ? { stale_reason: search.reason } : {}) },
      replace: true,
    });
  },
});
