import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * An experiment's page opens on its overview. An address written before
 * the tabs were routes that names an environment meant that environment's
 * exposures, now on the Results tab.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/experiments/$experiment/")({
  beforeLoad: ({ params, location }) => {
    const environment = (location.search as Record<string, unknown>).environment;
    if (typeof environment === "string" && environment !== "") {
      throw redirect({
        to: "/projects/$project/experiments/$experiment/results",
        params,
        search: { environment },
        replace: true,
      });
    }
    throw redirect({
      to: "/projects/$project/experiments/$experiment/overview",
      params,
      replace: true,
    });
  },
});
