import type { AuthProvider } from "@flagnetic/api";
import { Card } from "@/components/ui/card";
import { Page } from "@/components/ui/page";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ListChecksIcon,
  PlusIcon,
  PowerIcon,
  PowerOffIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { ExperimentalBadge } from "@/components/experimental-badge";
import { NewAuthProvider } from "@/components/new-auth-provider";
import { ProviderStateBadge, ProviderTypeName } from "@/components/provider-facts";
import { ProviderIcon } from "@/components/provider-icon";
import { QueryError } from "@/components/query-error";
import { DeleteRowDialog, RowMenu, RowMenuItem, withRowActions } from "@/components/row-dialogs";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { IconTile } from "@/components/ui/icon-tile";
import { PageHeader } from "@/components/ui/page-header";
import { opensRow } from "@/components/ui/row-open";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatNumber } from "@/i18n/format";
import {
  authProviderApi,
  authProvidersKey,
  authProvidersQuery,
  providerState,
  providerType,
} from "@/lib/auth-providers";
import { useExperimentalFeatures } from "@/lib/experimental-features";
import { authMethodsQuery } from "@/lib/queries";

/**
 * The instance's auth providers: what each is, the email domains it vouches
 * for, how many members use it, and whether the sign-in page offers it. A
 * new one is created as a draft, whose page walks through the setup.
 */
export function AuthProviderList() {
  const { i18n, t } = useLingui();
  const features = useExperimentalFeatures();
  const passkeys = features.includes("passkeys");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const providers = useQuery(authProvidersQuery);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string>();

  const { mutate: toggle } = useMutation({
    mutationFn: (provider: AuthProvider) =>
      provider.enabled
        ? authProviderApi.disable(provider.slug)
        : authProviderApi.enable(provider.slug),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: authProvidersKey });
      // The sign-in page offers what is enabled.
      await queryClient.invalidateQueries({ queryKey: authMethodsQuery.queryKey });
      const { display_name: name } = saved;
      toast.success(saved.enabled ? t`${name} is enabled.` : t`${name} is disabled.`);
    },
  });

  const columns = useMemo<TableColumn<AuthProvider>[]>(() => {
    const base: TableColumn<AuthProvider>[] = [
      {
        id: "name",
        header: t`Name`,
        cell: ({ row: { original: provider } }) => (
          <span className="flex items-center gap-3 max-sm:items-start max-sm:gap-1.5">
            {/* The held column of a phone is narrow: there the icon stands without its tile. */}
            <span className="max-sm:hidden">
              <IconTile>
                <ProviderIcon icon={provider.icon} />
              </IconTile>
            </span>
            <span aria-hidden className="pt-0.5 sm:hidden [&_svg]:size-4">
              <ProviderIcon icon={provider.icon} />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Link
                  {...opensRow}
                  to="/admin/auth-providers/$provider"
                  params={{ provider: provider.slug }}
                  className="max-w-full font-medium hover:underline max-sm:line-clamp-2 max-sm:wrap-anywhere max-sm:whitespace-normal sm:truncate"
                >
                  {provider.display_name}
                </Link>
                {provider.experimental_feature === null ? null : <ExperimentalBadge />}
              </span>
              <code className="truncate font-mono text-xs text-muted-foreground">
                {provider.slug}
              </code>
            </span>
          </span>
        ),
      },
      {
        id: "type",
        header: t`Protocol`,
        cell: ({ row }) => (
          <span className="whitespace-nowrap">
            <ProviderTypeName type={providerType(row.original)} />
          </span>
        ),
      },
      {
        id: "domains",
        header: t`Domains`,
        cell: ({ row }) =>
          row.original.domains.length === 0 ? (
            <span className="text-muted-foreground">
              <Trans context="domains">None yet</Trans>
            </span>
          ) : (
            <span className="flex flex-wrap gap-x-2 font-mono text-xs">
              {row.original.domains.map((domain, index, { length }) => (
                <span key={domain} className="whitespace-nowrap">
                  {index < length - 1 ? `${domain},` : domain}
                </span>
              ))}
            </span>
          ),
      },
      {
        id: "members",
        header: t`Members`,
        cell: ({ row }) => (
          <span className="tabular-nums">{formatNumber(i18n, row.original.member_count)}</span>
        ),
      },
      {
        id: "status",
        header: t`Status`,
        cell: ({ row }) => {
          const state = providerState(row.original, features);
          return state === "feature_off" ? (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <ProviderStateBadge state={state} />
              <Link to="/admin/experimental-features" className="text-xs underline">
                <Trans>Switch it on</Trans>
              </Link>
            </span>
          ) : (
            <ProviderStateBadge state={state} />
          );
        },
      },
    ];
    return withRowActions(base, true, (provider) => {
      const { display_name: name } = provider;
      const state = providerState(provider, features);
      return (
        <RowMenu name={name}>
          {state === "draft" ? (
            <RowMenuItem
              label={t`Continue setup of ${name}`}
              icon={ListChecksIcon}
              onSelect={() =>
                void navigate({
                  to: "/admin/auth-providers/$provider",
                  params: { provider: provider.slug },
                })
              }
            >
              <Trans>Continue setup</Trans>
            </RowMenuItem>
          ) : state === "feature_off" && !provider.enabled ? null : (
            <RowMenuItem
              label={provider.enabled ? t`Disable ${name}` : t`Enable ${name}`}
              icon={provider.enabled ? PowerOffIcon : PowerIcon}
              onSelect={() => toggle(provider)}
            >
              {provider.enabled ? <Trans>Disable</Trans> : <Trans>Enable</Trans>}
            </RowMenuItem>
          )}
          {state === "feature_off" && !provider.enabled ? null : <DropdownMenuSeparator />}
          <RowMenuItem
            label={t`Delete ${name}`}
            icon={Trash2Icon}
            destructive
            refused={
              provider.member_count > 0
                ? t`Members have signed in through it, so it cannot be deleted. Disable it instead.`
                : undefined
            }
            onSelect={() => setDeleting(provider.slug)}
          >
            <Trans>Delete</Trans>
          </RowMenuItem>
        </RowMenu>
      );
    });
  }, [t, i18n, toggle, features, navigate]);

  const nameOf = (slug: string) =>
    providers.data?.find((provider) => provider.slug === slug)?.display_name ?? slug;

  const newProvider = (
    <Button onClick={() => setCreating(true)}>
      <PlusIcon aria-hidden />
      <Trans>New provider</Trans>
    </Button>
  );

  return (
    <Page>
      <PageHeader
        title={t`Auth providers`}
        description={
          <Trans>
            Let members sign in with an account they already have. Each enabled provider is a button
            on the sign-in page.
          </Trans>
        }
        actions={(providers.data?.length ?? 0) > 0 ? newProvider : undefined}
      />
      {providers.isError ? (
        <QueryError error={providers.error} onRetry={() => void providers.refetch()} />
      ) : providers.data?.length === 0 ? (
        <Card list>
          <EmptyState
            icon={<ShieldCheckIcon />}
            title={<Trans>No auth provider yet.</Trans>}
            description={
              passkeys ? (
                <Trans>
                  Add one to let members sign in with an account they already have, such as your
                  company's. Members sign in with a password or a passkey until you do.
                </Trans>
              ) : (
                <Trans>
                  Add one to let members sign in with an account they already have, such as your
                  company's. Members sign in with a password until you do.
                </Trans>
              )
            }
            action={newProvider}
          />
        </Card>
      ) : (
        <>
          <Card list>
            <Table
              caption={t`Auth providers`}
              hideCaption
              columns={columns}
              data={providers.data ?? []}
              loading={providers.isPending}
              getRowId={(provider) => provider.slug}
            />
          </Card>
          <p className="text-xs text-muted-foreground">
            {passkeys ? (
              <Trans>
                Members keep signing in with their password or passkey as well, unless those are
                switched off or their domain is enforced in Auth settings.
              </Trans>
            ) : (
              <Trans>
                Members keep signing in with their password as well, unless it is switched off or
                their domain is enforced in Auth settings.
              </Trans>
            )}
          </p>
        </>
      )}

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        size="2xl"
        title={t`New auth provider`}
        description={
          <Trans>
            The next page walks you through the setup, and nothing shows on the sign-in page until
            you enable it.
          </Trans>
        }
      >
        <NewAuthProvider
          onCancel={() => setCreating(false)}
          onSaved={(saved) => {
            setCreating(false);
            void navigate({
              to: "/admin/auth-providers/$provider",
              params: { provider: saved.slug },
            });
          }}
        />
      </Dialog>
      <DeleteRowDialog
        rowKey={deleting}
        onDone={() => {
          setDeleting(undefined);
          void queryClient.invalidateQueries({ queryKey: authMethodsQuery.queryKey });
        }}
        title={(slug) => {
          const name = nameOf(slug);
          return t`Delete ${name}`;
        }}
        confirmLabel={<Trans>Delete provider</Trans>}
        remove={(slug) => authProviderApi.remove(slug)}
        list={authProvidersKey}
      >
        {() => (
          <p>
            <Trans>
              Members can no longer sign in through it. A provider that members have signed in
              through cannot be deleted; disable it instead. This cannot be undone.
            </Trans>
          </p>
        )}
      </DeleteRowDialog>
    </Page>
  );
}
