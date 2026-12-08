import { msg } from "@lingui/core/macro";
import { Page } from "@/components/ui/page";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { AuthSettingsForm } from "@/components/auth-settings-form";
import { QueryError } from "@/components/query-error";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { authProvidersQuery } from "@/lib/auth-providers";
import { authSettingsQuery, meQuery, myPasskeysQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/admin/auth-settings")({
  staticData: { crumb: msg`Auth settings` },
  loader: ({ context }) =>
    readAhead(context, (read) => [
      read(authSettingsQuery),
      read(authProvidersQuery),
      // The passkeys card says when the instance can have none, and is not
      // shown while they are switched off.
      read(meQuery).then(({ experimental_features: on }) =>
        on.includes("passkeys") ? read(myPasskeysQuery) : undefined,
      ),
    ]),
  component: AuthSettingsPage,
});

/** The instance's rules for sessions, API tokens, passwords, passkeys, local login and SSO enforcement. */
function AuthSettingsPage() {
  const { t } = useLingui();
  const settings = useQuery(authSettingsQuery);
  return (
    <Page measure="form">
      <PageHeader
        title={t`Auth settings`}
        description={<Trans>Every replica of the instance applies a change within a second.</Trans>}
      />
      {settings.data ? (
        <AuthSettingsForm settings={settings.data} />
      ) : settings.isError ? (
        <QueryError error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <div className="flex measure-form flex-col gap-5" aria-busy>
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
    </Page>
  );
}
