import { createFileRoute } from "@tanstack/react-router";

import { SinkList } from "@/components/sink-list";
import { environmentsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { sinksQuery } from "@/lib/sinks";

/** The list's search parameters: whether the create dialog is open. */
type SinksSearch = { create?: true };

export const Route = createFileRoute("/_signed-in/projects/$project/sinks/")({
  validateSearch: (search: Record<string, unknown>): SinksSearch =>
    search.create === true || search.create === "true" ? { create: true } : {},
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [read(sinksQuery(project)), read(environmentsQuery(project))]),
  component: ProjectSinks,
});

function ProjectSinks() {
  const { project } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <SinkList
      project={project}
      creating={search.create === true}
      // The dialog is a search parameter, so a link opens it and Back closes it.
      onCreatingChange={(create) =>
        void navigate({
          search: (prev) => ({ ...prev, create: create ? true : undefined }),
          replace: !create,
        })
      }
    />
  );
}
