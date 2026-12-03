import { msg } from "@lingui/core/macro";
import { createFileRoute, Outlet } from "@tanstack/react-router";

import { WebhookLayout } from "@/components/webhook-detail";

/**
 * One subscription of a project as a page: its header, then the tabs
 * Settings and Deliveries, each its own address under this one.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/webhooks/$webhook")({
  staticData: { crumb: msg`Webhook` },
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
