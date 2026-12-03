import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { WebhookSettings } from "@/components/webhook-detail";

export const Route = createFileRoute("/_signed-in/admin/webhooks/$webhook/settings")({
  staticData: { crumb: msg`Settings` },
  component: InstanceWebhookSettings,
});

function InstanceWebhookSettings() {
  const { webhook } = Route.useParams();
  return <WebhookSettings scope="instance" webhook={webhook} />;
}
