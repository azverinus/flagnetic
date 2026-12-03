import { msg } from "@lingui/core/macro";
import { createFileRoute, Outlet } from "@tanstack/react-router";

import { projectSettingsArea } from "@/components/area-screens";

/** Where a project's configuration leaves and enters: the page, and the Firebase import under it. */
export const Route = createFileRoute("/_signed-in/projects/$project/import-export")({
  staticData: {
    crumb: msg`Import and export`,
    area: projectSettingsArea,
  },
  component: Outlet,
});
