import { createFileRoute, redirect } from "@tanstack/react-router";

import { sinkTabOf } from "@/lib/sinks";

/**
 * A sink's page opens on its settings. Its other tabs were once the
 * search parameter `tab` of this address, so a link kept from then still
 * opens the tab it named.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/sinks/$sink/")({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ params, search }) => {
    const tab = sinkTabOf(search);
    throw redirect({
      to:
        tab === "dead-letters"
          ? "/projects/$project/sinks/$sink/dead-letters"
          : tab === "replay"
            ? "/projects/$project/sinks/$sink/replay"
            : tab === "gaps"
              ? "/projects/$project/sinks/$sink/gaps"
              : "/projects/$project/sinks/$sink/settings",
      params,
      replace: true,
    });
  },
});
