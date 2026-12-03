import { msg } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { DeadLettersTab } from "@/components/sink-recovery";
import { sinkQuery } from "@/lib/sinks";

export const Route = createFileRoute("/_signed-in/projects/$project/sinks/$sink/dead-letters")({
  staticData: { crumb: msg`Dead letters` },
  component: ProjectSinkDeadLetters,
});

/**
 * The sink is read already by the page above, which keeps it fresh; the
 * tab reads it from there rather than again.
 */
function ProjectSinkDeadLetters() {
  const { project, sink: id } = Route.useParams();
  const sink = useQuery({ ...sinkQuery(project, id), refetchOnMount: false }).data;
  return sink === undefined ? null : <DeadLettersTab project={project} sink={sink} />;
}
