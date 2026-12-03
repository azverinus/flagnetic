import { createFileRoute, redirect } from "@tanstack/react-router";

/** The address that once held the page creating a sink opens the list with its create dialog. */
export const Route = createFileRoute("/_signed-in/projects/$project/sinks/new")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/projects/$project/sinks",
      params,
      search: { create: true },
      replace: true,
    });
  },
});
