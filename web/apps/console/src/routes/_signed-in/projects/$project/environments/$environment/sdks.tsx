import { createFileRoute } from "@tanstack/react-router";

import { SdkInventory } from "@/components/sdk-inventory";
import { useEnvironmentPage } from "@/lib/environment-page";
import { sdkInventoryQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute(
  "/_signed-in/projects/$project/environments/$environment/sdks",
)({
  loader: ({ context, params: { project, environment } }) =>
    readAhead(context, (read) => [read(sdkInventoryQuery(project, environment))]),
  component: EnvironmentSdks,
});

/** The SDKs seen using the environment. */
function EnvironmentSdks() {
  const { project, environment } = useEnvironmentPage();
  return <SdkInventory project={project} environment={environment.key} />;
}
