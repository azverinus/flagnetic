import { createFileRoute } from "@tanstack/react-router";

import { SdkInventory } from "@/components/sdk-inventory";
import { useEnvironmentPage } from "@/lib/environment-page";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/environments/$environment/sdks",
)({ component: EnvironmentSdks });

/** The SDKs seen using the environment. */
function EnvironmentSdks() {
  const { project, environment } = useEnvironmentPage();
  return <SdkInventory project={project} environment={environment.key} />;
}
