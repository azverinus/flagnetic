import { createFileRoute } from "@tanstack/react-router";

import { EnvironmentSettings } from "@/components/environment-settings";
import { useEnvironmentPage } from "@/lib/environment-page";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/environments/$environment/settings",
)({ component: EnvironmentSettingsTab });

/** The environment's name, protection, ruleset and deletion. */
function EnvironmentSettingsTab() {
  const { project, environment } = useEnvironmentPage();
  return <EnvironmentSettings project={project} environment={environment} />;
}
