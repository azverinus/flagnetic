import { msg } from "@lingui/core/macro";
import { createFileRoute, Outlet } from "@tanstack/react-router";

import { SinkLayout } from "@/components/sink-screen";

/**
 * One sink as a page: its header, then the tabs Settings, Dead letters,
 * Replay and Gaps, each its own address under this one.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/sinks/$sink")({
  staticData: { crumb: msg`Sink` },
  component: ProjectSink,
});

function ProjectSink() {
  const { project, sink } = Route.useParams();
  return (
    <SinkLayout project={project} sink={sink}>
      <Outlet />
    </SinkLayout>
  );
}
