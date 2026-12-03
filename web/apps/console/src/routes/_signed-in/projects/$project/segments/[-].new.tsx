import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The address that once held the page creating a segment opens the
 * segments list with its create dialog. It lives under `segments/-/`
 * rather than at `segments/new`, because `new` is a key a segment may
 * have; a segment key starts with a letter, so no segment's address
 * passes through `segments/-`.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/segments/-/new")({
  beforeLoad: ({ params, search }) => {
    throw redirect({
      to: "/projects/$project/segments",
      params,
      search: { ...search, create: true },
      replace: true,
    });
  },
});
