import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { AuthProviderScreen } from "@/components/auth-provider-detail";
import { authProviderQuery } from "@/lib/auth-providers";
import { groupMappingsQuery } from "@/lib/group-mappings";
import { projectsQuery, rolesQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { scimGroupsQuery } from "@/lib/scim";
import { testSignInQuery, validateTestSignInSearch } from "@/lib/test-sign-in";

export const Route = createFileRoute("/_signed-in/admin/auth-providers/$provider")({
  validateSearch: validateTestSignInSearch,
  staticData: { crumb: msg`Auth provider` },
  loader: ({ context, params: { provider }, location }) => {
    const { test } = validateTestSignInSearch(location.search as Record<string, unknown>);
    return readAhead(context, (read) => [
      read(authProviderQuery(provider)),
      read(groupMappingsQuery(provider)),
      read(scimGroupsQuery(provider)),
      read(projectsQuery),
      read(rolesQuery),
      test === undefined ? undefined : read(testSignInQuery(provider, test)),
    ]);
  },
  component: AuthProvider,
});

function AuthProvider() {
  const { provider } = Route.useParams();
  const { test } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AuthProviderScreen
      slug={provider}
      test={test}
      onTestOutdated={() => void navigate({ search: {}, replace: true })}
    />
  );
}
