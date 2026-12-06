import { createFileRoute } from "@tanstack/react-router";

import { WebhookList } from "@/components/webhook-list";
import { readAhead } from "@/lib/read-ahead";
import { webhookEventTypesQuery, webhooksQuery } from "@/lib/webhooks";

export const Route = createFileRoute("/_signed-in/admin/webhooks/")({
  loader: ({ context }) =>
    readAhead(context, (read) => [read(webhooksQuery("instance")), read(webhookEventTypesQuery)]),
  component: InstanceWebhooks,
});

function InstanceWebhooks() {
  return <WebhookList scope="instance" />;
}
