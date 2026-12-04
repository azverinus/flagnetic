import { createFileRoute, redirect } from "@tanstack/react-router";

import { webhookTabRedirect } from "@/lib/webhooks";

/**
 * A subscription's page opens on its settings. Its delivery log was once
 * the search parameter `tab=deliveries` of this address, so a link kept
 * from then still opens the log, with the filters it named.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/webhooks/$webhook/")({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ params, search }) => {
    const { deliveries, rest } = webhookTabRedirect(search);
    throw redirect(
      deliveries
        ? {
            to: "/projects/$project/webhooks/$webhook/deliveries",
            params,
            search: rest,
            replace: true,
          }
        : { to: "/projects/$project/webhooks/$webhook/settings", params, replace: true },
    );
  },
});
