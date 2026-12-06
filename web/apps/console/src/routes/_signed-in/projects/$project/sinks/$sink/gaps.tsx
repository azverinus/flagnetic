import { msg } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { GapsTab } from "@/components/sink-recovery";
import { readAhead } from "@/lib/read-ahead";
import { sinkQuery, gapsQuery } from "@/lib/sinks";

export const Route = createFileRoute("/_signed-in/projects/$project/sinks/$sink/gaps")({
  staticData: { crumb: msg`Gaps` },
  loader: ({ context, params: { project, sink } }) =>
    readAhead(context, (read) => [read(gapsQuery(project, sink))]),
  component: ProjectSinkGaps,
});

/**
 * The sink is read already by the page above, which keeps it fresh; the
 * tab reads it from there rather than again.
 */
function ProjectSinkGaps() {
  const { project, sink: id } = Route.useParams();
  const sink = useQuery({ ...sinkQuery(project, id), refetchOnMount: false }).data;
  return sink === undefined ? null : <GapsTab project={project} sink={sink} />;
}
