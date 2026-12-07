import type { AuthProvider } from "@flagnetic/api";
import { Card } from "@/components/ui/card";
import { Page } from "@/components/ui/page";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  KeyRoundIcon,
  PlusIcon,
  PowerIcon,
  PowerOffIcon,
  ShieldCheckIcon,
  ShieldIcon,
  Trash2Icon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { AuthProviderKind, AuthProviderStateBadge } from "@/components/auth-provider-badges";
import { QueryError } from "@/components/query-error";
import { NewAuthProvider } from "@/components/new-auth-provider";
import { DeleteRowDialog, RowMenu, RowMenuItem, withRowActions } from "@/components/row-dialogs";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { opensRow } from "@/components/ui/row-open";
import { Table, type TableColumn } from "@/components/ui/table";
import { authMethodsQuery } from "@/lib/queries";
import { authProviderApi, authProvidersKey, authProvidersQuery } from "@/lib/auth-providers";

/**
 * The instance's auth providers: which protocol each speaks, whether it is
 * offered on the sign-in page and the email domains it vouches for. Adding
 * an OIDC or a SAML provider, and from a row's menu enabling, disabling and
 * deleting one that nothing depends on.
 */
export function AuthProviderList() {
  const { t } = useLingui();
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
        cell: ({ row }) => {
          const Icon = row.original.kind === "saml" ? ShieldIcon : KeyRoundIcon;
          return (
            <span className="flex items-center gap-3">
              <span
                aria-hidden
                className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-raised"
              >
                <Icon className="size-4" />
              </span>
              <Link
                {...opensRow}
                to="/admin/auth-providers/$provider"
                params={{ provider: row.original.slug }}
                className="font-medium hover:underline"
              >
                {row.original.display_name}
              </Link>
            </span>
          );
        },
      },
      {
        id: "kind",
        header: t`Protocol`,
        cell: ({ row }) => <AuthProviderKind kind={row.original.kind} />,
      },
      {
        id: "slug",
        header: t`Slug`,
        cell: ({ row }) => <code className="font-mono text-xs">{row.original.slug}</code>,
      },
      {
        id: "domains",
        header: t`Domains`,
        cell: ({ row }) => (
          <span className="font-mono text-xs break-all">{row.original.domains.join(", ")}</span>
        ),
      },
      {
        id: "status",
        header: t`Status`,
        cell: ({ row }) => <AuthProviderStateBadge provider={row.original} />,
      },
    ];
    return withRowActions(base, true, (provider) => {
      const { display_name: name } = provider;
      return (
        <RowMenu name={name}>
          <RowMenuItem
            label={provider.enabled ? t`Disable ${name}` : t`Enable ${name}`}
            icon={provider.enabled ? PowerOffIcon : PowerIcon}
            onSelect={() => toggle(provider)}
          >
            {provider.enabled ? <Trans>Disable</Trans> : <Trans>Enable</Trans>}
          </RowMenuItem>
          <DropdownMenuSeparator />
          <RowMenuItem
            label={t`Delete ${name}`}
            icon={Trash2Icon}
            destructive
            onSelect={() => setDeleting(provider.slug)}
          >
            <Trans>Delete</Trans>
          </RowMenuItem>
        </RowMenu>
      );
    });
  }, [t, toggle]);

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
            Let members sign in through your company's identity provider. Each enabled provider is a
            button on the sign-in page.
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
              <Trans>
                Add one to let members sign in through your company's identity provider. Members
                keep signing in with their password until you do.
              </Trans>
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
            <Trans>
              Members keep signing in with their password as well, unless local login is switched
              off or their domain is enforced in Auth settings.
            </Trans>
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
            Choose the protocol and fill in the connection. The provider stays off the sign-in page
            until you enable it, here or on its page.
          </Trans>
        }
      >
        <NewAuthProvider
          onCancel={() => setCreating(false)}
          onSaved={(saved) => {
            setCreating(false);
            void queryClient.invalidateQueries({ queryKey: authMethodsQuery.queryKey });
            // Its page is where the addresses to register are.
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
