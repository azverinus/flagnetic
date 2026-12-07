import { msg } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";

import { SignInMethods } from "@/components/sign-in-methods";
import { authMethodsQuery, meQuery, myIdentitiesQuery, myPasskeysQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { validatePasskeyResume } from "@/lib/reauthentication";
import { validateLinkErrorSearch } from "@/lib/signed-in";

export const Route = createFileRoute("/_signed-in/settings/sign-in-methods")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...validateLinkErrorSearch(search),
    ...validatePasskeyResume(search),
  }),
  staticData: { crumb: msg`Sign-in methods` },
  loader: ({ context }) =>
    readAhead(context, (read) => [
      // Not shown while they are switched off.
      read(meQuery).then(({ experimental_features: on }) =>
        on.includes("passkeys") ? read(myPasskeysQuery) : undefined,
      ),
      read(myIdentitiesQuery),
      read(authMethodsQuery),
    ]),
  component: SignInMethodsPage,
});

function SignInMethodsPage() {
  const { error, provider, ...resume } = Route.useSearch();
  const navigate = Route.useNavigate();
  const resuming = Object.keys(resume).length > 0;
  // The page picked it up as it opened; a reload must not open it again.
  useEffect(() => {
    if (resuming) void navigate({ search: {}, replace: true });
  }, [navigate, resuming]);
  return <SignInMethods error={error} errorProvider={provider} resume={resume} />;
}
