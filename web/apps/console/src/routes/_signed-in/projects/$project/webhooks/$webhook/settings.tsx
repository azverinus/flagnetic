import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { WebhookSettings } from "@/components/webhook-detail";
import { environmentsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { webhookEventTypesQuery } from "@/lib/webhooks";

export const Route = createFileRoute("/_signed-in/projects/$project/webhooks/$webhook/settings")({
  staticData: { crumb: msg`Settings` },
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [read(webhookEventTypesQuery), read(environmentsQuery(project))]),
  component: ProjectWebhookSettings,
});

function ProjectWebhookSettings() {
  const { project, webhook } = Route.useParams();
  return <WebhookSettings scope={{ project }} webhook={webhook} />;
}
