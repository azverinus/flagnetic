import { createFileRoute } from "@tanstack/react-router";

import { AuthProviderList } from "@/components/auth-provider-list";
import { authProvidersQuery } from "@/lib/auth-providers";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/admin/auth-providers/")({
  loader: ({ context }) => readAhead(context, (read) => [read(authProvidersQuery)]),
  component: AuthProviders,
});

function AuthProviders() {
  return <AuthProviderList />;
}
