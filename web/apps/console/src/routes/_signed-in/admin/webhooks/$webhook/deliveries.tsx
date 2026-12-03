import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { WebhookDeliveries } from "@/components/webhook-deliveries";
import { validateDeliverySearch } from "@/lib/webhooks";

export const Route = createFileRoute("/_signed-in/admin/webhooks/$webhook/deliveries")({
  validateSearch: validateDeliverySearch,
  staticData: { crumb: msg`Deliveries` },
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
