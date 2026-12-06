import { msg } from "@lingui/core/macro";
import { Page } from "@/components/ui/page";
import { useLingui } from "@lingui/react/macro";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useContext } from "react";

import { PermissionGate } from "@/components/can";
import { ProjectTokenList } from "@/components/project-token-list";
import { QueryError } from "@/components/query-error";
import { AccessContext } from "@/lib/access";
import { tokenPolicy } from "@/lib/personal-tokens";
import { meQuery, projectMeQuery, projectTokensQuery } from "@/lib/queries";
import { readAhead, readKnownMembers } from "@/lib/read-ahead";
import { useKnownMembers } from "@/lib/use-known-members";
import { projectSettingsArea } from "@/components/area-screens";

export const Route = createFileRoute("/_signed-in/projects/$project/tokens")({
  staticData: {
    crumb: msg`Project tokens`,
    area: projectSettingsArea,
  },
  loader: ({ context, params: { project } }) =>
    readAhead(context, (read) => [
      ...readKnownMembers(read, project, context.member),
      read(projectMeQuery(project)).then(({ permissions }) =>
        permissions.includes("project_token.manage") ? read(projectTokensQuery(project)) : [],
      ),
    ]),
  component: ProjectTokens,
});

/** The credentials that belong to the project, for its pipelines. */
function ProjectTokens() {
  const { t } = useLingui();
  return (
    <PermissionGate permission="project_token.manage" title={t`Project tokens`}>
      <ProjectTokensScreen />
    </PermissionGate>
  );
}

function ProjectTokensScreen() {
  const { project } = Route.useParams();
  const { data: me } = useSuspenseQuery(meQuery);
  const { roles } = useContext(AccessContext);
  // Who created each token is named from the members the caller can read.
  const { names, failure } = useKnownMembers(project);
  return (
    <Page>
      <ProjectTokenList
        project={project}
        roles={roles}
        policy={tokenPolicy(me)}
        names={names}
        notice={failure ? <QueryError error={failure.error} onRetry={failure.retry} /> : null}
      />
    </Page>
  );
}
