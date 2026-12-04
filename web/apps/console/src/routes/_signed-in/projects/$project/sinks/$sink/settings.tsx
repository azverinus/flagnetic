import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { SinkSettings } from "@/components/sink-screen";

export const Route = createFileRoute("/_signed-in/projects/$project/sinks/$sink/settings")({
  staticData: { crumb: msg`Settings` },
  component: ProjectSinkSettings,
});

function ProjectSinkSettings() {
  const { project, sink } = Route.useParams();
  return <SinkSettings project={project} sink={sink} />;
}
