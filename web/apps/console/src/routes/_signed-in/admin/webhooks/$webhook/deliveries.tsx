import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { WebhookDeliveries } from "@/components/webhook-deliveries";
import { readAhead } from "@/lib/read-ahead";
import { validateDeliverySearch, deliveriesQuery } from "@/lib/webhooks";

export const Route = createFileRoute("/_signed-in/admin/webhooks/$webhook/deliveries")({
  validateSearch: validateDeliverySearch,
  staticData: { crumb: msg`Deliveries` },
  loader: ({ context, params: { webhook }, location }) => {
    const { delivery: _open, ...filters } = validateDeliverySearch(
      location.search as Record<string, unknown>,
    );
    return readAhead(context, () => [
      context.queryClient.ensureInfiniteQueryData(deliveriesQuery("instance", webhook, filters)),
    ]);
  },
  component: InstanceWebhookDeliveries,
});

function InstanceWebhookDeliveries() {
  const { webhook } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <WebhookDeliveries
      scope="instance"
      webhook={webhook}
      search={search}
      onSearch={(next) => void navigate({ search: next, replace: true })}
    />
  );
}
