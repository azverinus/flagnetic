import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The bare address opens the declared attributes. The discovered ones
 * were once the search parameter `tab=discovered` of this address, so a
 * link kept from then still opens them.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/attributes/")({
  validateSearch: (search: Record<string, unknown>): { tab?: string } =>
    typeof search.tab === "string" ? { tab: search.tab } : {},
  beforeLoad: ({ params, search }) => {
    throw redirect({
      to:
        search.tab === "discovered"
          ? "/projects/$project/attributes/discovered"
          : "/projects/$project/attributes/declared",
      params,
      replace: true,
    });
  },
});
