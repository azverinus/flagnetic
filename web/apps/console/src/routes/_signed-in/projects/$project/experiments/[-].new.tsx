import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The address that once held the page creating an experiment opens the
 * experiments list with its create dialog. It lives under
 * `experiments/-/` rather than at `experiments/new`, because `new` is a
 * key an experiment may have; an experiment key starts with a letter, so
 * no experiment's address passes through `experiments/-`.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/experiments/-/new")({
  beforeLoad: ({ params, search }) => {
    throw redirect({
      to: "/projects/$project/experiments",
      params,
      search: { ...search, create: true },
      replace: true,
    });
  },
});
