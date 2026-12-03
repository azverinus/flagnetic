import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { WebhookDeliveries } from "@/components/webhook-deliveries";
import { validateDeliverySearch } from "@/lib/webhooks";

export const Route = createFileRoute("/_signed-in/projects/$project/webhooks/$webhook/deliveries")(
  {
    validateSearch: validateDeliverySearch,
    staticData: { crumb: msg`Deliveries` },
    component: ProjectWebhookDeliveries,
  },
);

function ProjectWebhookDeliveries() {
  const { project, webhook } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <WebhookDeliveries
      scope={{ project }}
      webhook={webhook}
      search={search}
      // The log's filters and page replace the address, so Back leaves the
      // log instead of walking through them.
      onSearch={(next) => void navigate({ search: next, replace: true })}
    />
  );
}
