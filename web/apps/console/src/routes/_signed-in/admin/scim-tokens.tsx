import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";

import { ScimTokensScreen } from "@/components/scim-tokens";
import { authProvidersQuery } from "@/lib/auth-providers";
import { readAhead } from "@/lib/read-ahead";
import { scimTokensQuery } from "@/lib/scim";

export const Route = createFileRoute("/_signed-in/admin/scim-tokens")({
  staticData: { crumb: msg`SCIM tokens` },
  loader: ({ context }) =>
    readAhead(context, (read) => [read(scimTokensQuery), read(authProvidersQuery)]),
  component: ScimTokensScreen,
});
