import { createFileRoute } from "@tanstack/react-router";

import { WebhookList } from "@/components/webhook-list";
import { environmentsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { webhookEventTypesQuery, webhooksQuery } from "@/lib/webhooks";

export const Route = createFileRoute("/_signed-in/projects/$project/webhooks/")({
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [
      read(webhooksQuery({ project })),
      read(webhookEventTypesQuery),
      read(environmentsQuery(project)),
    ]),
  component: ProjectWebhooks,
});

function ProjectWebhooks() {
  const { project } = Route.useParams();
  return <WebhookList scope={{ project }} />;
}
