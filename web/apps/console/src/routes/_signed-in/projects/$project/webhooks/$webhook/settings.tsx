import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { WebhookSettings } from "@/components/webhook-detail";

export const Route = createFileRoute("/_signed-in/projects/$project/webhooks/$webhook/settings")({
  staticData: { crumb: msg`Settings` },
  component: ProjectWebhookSettings,
});

function ProjectWebhookSettings() {
  const { project, webhook } = Route.useParams();
  return <WebhookSettings scope={{ project }} webhook={webhook} />;
}
