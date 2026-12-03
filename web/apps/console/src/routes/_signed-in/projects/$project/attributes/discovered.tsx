import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { DiscoveredAttributes } from "@/components/discovered-attributes";

export const Route = createFileRoute("/_signed-in/projects/$project/attributes/discovered")({
  staticData: { crumb: msg`Discovered` },
  component: Discovered,
});

function Discovered() {
  const { project } = Route.useParams();
  return <DiscoveredAttributes project={project} />;
}
