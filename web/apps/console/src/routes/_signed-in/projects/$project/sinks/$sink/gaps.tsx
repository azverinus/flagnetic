import { msg } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { GapsTab } from "@/components/sink-recovery";
import { sinkQuery } from "@/lib/sinks";

export const Route = createFileRoute("/_signed-in/projects/$project/sinks/$sink/gaps")({
  staticData: { crumb: msg`Gaps` },
  component: ProjectSinkGaps,
});

/** The sink is read already by the page above; the tab reads it from there. */
function ProjectSinkGaps() {
  const { project, sink: id } = Route.useParams();
  const sink = useQuery(sinkQuery(project, id)).data;
  return sink === undefined ? null : <GapsTab project={project} sink={sink} />;
}
