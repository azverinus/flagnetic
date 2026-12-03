import { createFileRoute, redirect } from "@tanstack/react-router";

/** A segment's page opens on its definition. */
export const Route = createFileRoute("/_signed-in/projects/$project/segments/$segment/")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/projects/$project/segments/$segment/definition",
      params,
      replace: true,
    });
  },
});
