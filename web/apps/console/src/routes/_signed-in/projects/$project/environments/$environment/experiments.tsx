import { createFileRoute } from "@tanstack/react-router";

import { EnvironmentExperiments } from "@/components/environment-experiments";
import { useEnvironmentPage } from "@/lib/environment-page";
import { environmentExperimentsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/environments/$environment/experiments",
)({
  loader: ({ context, params: { project, environment } }) =>
    readAhead(context, (read) => [
      read(environmentExperimentsQuery(project, environment, undefined)),
    ]),
  component: EnvironmentExperimentsTab,
});

/** The experiments the environment holds. */
function EnvironmentExperimentsTab() {
  const { project, environment } = useEnvironmentPage();
  return <EnvironmentExperiments project={project} environment={environment} />;
}
