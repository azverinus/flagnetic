import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { SinkSettings } from "@/components/sink-screen";
import { environmentsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/projects/$project/sinks/$sink/settings")({
  staticData: { crumb: msg`Settings` },
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [read(environmentsQuery(project))]),
  component: ProjectSinkSettings,
});

function ProjectSinkSettings() {
  const { project, sink } = Route.useParams();
  return <SinkSettings project={project} sink={sink} />;
}
