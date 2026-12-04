import { createFileRoute } from "@tanstack/react-router";

import { EnvironmentExperiments } from "@/components/environment-experiments";
import { useEnvironmentPage } from "@/lib/environment-page";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/environments/$environment/experiments",
)({ component: EnvironmentExperimentsTab });

/** The experiments the environment holds. */
function EnvironmentExperimentsTab() {
  const { project, environment } = useEnvironmentPage();
  return <EnvironmentExperiments project={project} environment={environment} />;
}
