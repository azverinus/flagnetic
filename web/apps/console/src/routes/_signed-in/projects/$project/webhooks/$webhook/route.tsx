import { msg } from "@lingui/core/macro";
import { createFileRoute, Outlet } from "@tanstack/react-router";

import { WebhookLayout } from "@/components/webhook-detail";
import { readAhead } from "@/lib/read-ahead";
import { webhookQuery } from "@/lib/webhooks";

/**
 * One subscription of a project as a page: its header, then the tabs
 * Settings and Deliveries, each its own address under this one.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/webhooks/$webhook")({
  staticData: { crumb: msg`Webhook` },
  loader: ({ context, params: { project, webhook } }) =>
    readAhead(context, (read) => [read(webhookQuery({ project }, webhook))]),
  component: ProjectWebhook,
});

function ProjectWebhook() {
  const { project, webhook } = Route.useParams();
  return (
    <WebhookLayout scope={{ project }} webhook={webhook}>
      <Outlet />
    </WebhookLayout>
  );
}
