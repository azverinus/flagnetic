import { createFileRoute, redirect } from "@tanstack/react-router";

import { environmentTabs, legacyEnvironmentTab } from "@/lib/environment-page";

/**
 * An environment's page opens on its flags. An address written before the
 * tabs were routes, `?tab=sdks` or `?tab=sdk-keys`, still opens that tab.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/environments/$environment/")({
  beforeLoad: ({ params, location }) => {
    throw redirect({
      to: environmentTabs[legacyEnvironmentTab(location.search as Record<string, unknown>)],
      params,
      replace: true,
    });
  },
});
