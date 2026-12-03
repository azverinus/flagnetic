import { msg } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { ReplayTab } from "@/components/sink-recovery";
import { useRememberSink } from "@/components/sink-screen";
import { sinkQuery } from "@/lib/sinks";

export const Route = createFileRoute("/_signed-in/projects/$project/sinks/$sink/replay")({
  staticData: { crumb: msg`Replay` },
  component: ProjectSinkReplay,
});

/**
 * The sink is read already by the page above, which keeps it fresh; the
 * tab reads it from there rather than again.
 */
function ProjectSinkReplay() {
  const { project, sink: id } = Route.useParams();
  const sink = useQuery({ ...sinkQuery(project, id), refetchOnMount: false }).data;
  const remember = useRememberSink(project);
  return sink === undefined ? null : (
    <ReplayTab project={project} sink={sink} onReplayed={remember} />
  );
}
