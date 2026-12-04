import { createFileRoute } from "@tanstack/react-router";

import { SdkKeys } from "@/components/sdk-keys";
import { useEnvironmentPage } from "@/lib/environment-page";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/environments/$environment/sdk-keys",
)({ component: EnvironmentSdkKeys });

/** The keys SDKs are served from the environment with. */
function EnvironmentSdkKeys() {
  const { project, environment } = useEnvironmentPage();
  return <SdkKeys project={project} environment={environment.key} />;
}
