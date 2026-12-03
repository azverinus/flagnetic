import { createFileRoute, redirect } from "@tanstack/react-router";

import { webhookTabRedirect } from "@/lib/webhooks";

/**
 * An instance subscription's page opens on its settings; an address of
 * the time its delivery log was `tab=deliveries` still opens the log.
 */
export const Route = createFileRoute("/_signed-in/admin/webhooks/$webhook/")({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ params, search }) => {
    const { deliveries, rest } = webhookTabRedirect(search);
    throw redirect(
      deliveries
        ? { to: "/admin/webhooks/$webhook/deliveries", params, search: rest, replace: true }
        : { to: "/admin/webhooks/$webhook/settings", params, replace: true },
    );
  },
});
