import { msg } from "@lingui/core/macro";
import { createFileRoute, Outlet } from "@tanstack/react-router";

import { WebhookLayout } from "@/components/webhook-detail";
import { readAhead } from "@/lib/read-ahead";
import { webhookQuery } from "@/lib/webhooks";

/**
 * One instance subscription as a page: its header, then the tabs
 * Settings and Deliveries, each its own address under this one.
 */
export const Route = createFileRoute("/_signed-in/admin/webhooks/$webhook")({
  staticData: { crumb: msg`Webhook` },
  loader: ({ context, params: { webhook } }) =>
    readAhead(context, (read) => [read(webhookQuery("instance", webhook))]),
  component: InstanceWebhook,
});

function InstanceWebhook() {
  const { webhook } = Route.useParams();
  return (
    <WebhookLayout scope="instance" webhook={webhook}>
      <Outlet />
    </WebhookLayout>
  );
}
