import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { WebhookSettings } from "@/components/webhook-detail";
import { readAhead } from "@/lib/read-ahead";
import { webhookEventTypesQuery } from "@/lib/webhooks";

export const Route = createFileRoute("/_signed-in/admin/webhooks/$webhook/settings")({
  staticData: { crumb: msg`Settings` },
  loader: ({ context }) => readAhead(context, (read) => [read(webhookEventTypesQuery)]),
  component: InstanceWebhookSettings,
});

function InstanceWebhookSettings() {
  const { webhook } = Route.useParams();
  return <WebhookSettings scope="instance" webhook={webhook} />;
}
