import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The address that once held the page creating a flag opens the flags list
 * with its create dialog. It lives under `flags/-/` rather than at
 * `flags/new`, because `new` is a key a flag may have and that flag's page
 * is `flags/new`; a flag key starts with a letter, so no flag's address
 * passes through `flags/-`.
 */
export const Route = createFileRoute("/_signed-in/projects/$project/flags/-/new")({
  beforeLoad: ({ params, search }) => {
    throw redirect({
      to: "/projects/$project/flags",
      params,
      search: { ...search, create: true },
      replace: true,
    });
  },
});
