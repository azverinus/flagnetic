import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { AuthProviderScreen } from "@/components/auth-provider-detail";
import { authProviderQuery } from "@/lib/auth-providers";
import { groupMappingsQuery } from "@/lib/group-mappings";
import { projectsQuery, rolesQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { scimGroupsQuery } from "@/lib/scim";

export const Route = createFileRoute("/_signed-in/admin/auth-providers/$provider")({
  staticData: { crumb: msg`Auth provider` },
  loader: ({ context, params: { provider } }) =>
    readAhead(context, (read) => [
      read(authProviderQuery(provider)),
      read(groupMappingsQuery(provider)),
      read(scimGroupsQuery(provider)),
      read(projectsQuery),
      read(rolesQuery),
    ]),
  component: AuthProvider,
});

function AuthProvider() {
  const { provider } = Route.useParams();
  return <AuthProviderScreen slug={provider} />;
}
