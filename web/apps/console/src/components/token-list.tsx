import { type ApiToken, createMyToken, revokeMyToken } from "@flagnetic/api";
import { Card } from "@/components/ui/card";
import { Trans, useLingui } from "@lingui/react/macro";
import { type QueryKey, useQuery } from "@tanstack/react-query";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";

import { QueryError } from "@/components/query-error";
import { RowAction, withRowActions } from "@/components/row-dialogs";
import { TokenCreateForm } from "@/components/token-create-form";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { RevealSecretDialog } from "@/components/ui/reveal-secret";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatDateTime } from "@/i18n/format";
import { unwrap } from "@/lib/errors";
import { useListMutation } from "@/lib/mutations";
import {
  offeredScopes,
  type TokenPolicy,
  type TokenState,
  tokenState,
} from "@/lib/personal-tokens";
import { myTokensQuery } from "@/lib/queries";
import { useNowPassing } from "@/lib/use-now";

/**
 * The columns of a list of API tokens: name and hint, then any columns of
 * the kind of token, scopes, expiry, creation, last use and where each is
 * in its life at now.
 */
function useTokenColumns<Token extends ApiToken>(
  now: Date,
  /** Memoized by the caller, so the cells keep their identity between renders. */
  kindColumns?: readonly TableColumn<Token>[],
): TableColumn<Token>[] {
  const { i18n, t } = useLingui();
  return useMemo<TableColumn<Token>[]>(() => {
    const stateName: Record<TokenState, string> = {
      active: t`Active`,
      expired: t`Expired`,
      revoked: t`Revoked`,
    };
    return [
      {
        id: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <span className="flex flex-col">
            <span>{row.original.name}</span>
            <code className="font-mono text-xs text-muted-foreground">{row.original.hint}</code>
          </span>
        ),
      },
      ...(kindColumns ?? []),
      {
        id: "scopes",
        header: t`Scopes`,
        cell: ({ row }) => (
          <span className="flex flex-wrap gap-1">
            {row.original.scopes.map((scope) => (
              <code key={scope} className="rounded-sm border px-1.5 py-0.5 font-mono text-xs">
                {scope}
              </code>
            ))}
          </span>
        ),
      },
      {
        id: "expires",
        header: t`Expires`,
        cell: ({ row }) =>
          row.original.expires_at ? formatDateTime(i18n, row.original.expires_at) : t`Never`,
      },
      {
        id: "created",
        header: t`Created`,
        cell: ({ row }) => formatDateTime(i18n, row.original.created_at),
      },
      {
        id: "used",
        header: t`Last used`,
        cell: ({ row }) => {
          const { last_used_at: at, last_used_ip: ip } = row.original;
          if (!at) return t`Never`;
          const when = formatDateTime(i18n, at);
          return ip ? t`${when} from ${ip}` : when;
        },
      },
      {
        id: "state",
        header: t`State`,
        cell: ({ row }) => stateName[tokenState(row.original, now)],
      },
    ];
  }, [i18n, kindColumns, now, t]);
}

/**
 * The member's personal access tokens, by their hint, with creating one
 * (its value shown once) and revoking one.
 */
export function TokenList({
  instanceAdmin,
  policy,
}: {
  instanceAdmin: boolean;
  /** The instance's bound on a token's expiry, which a new token's expiries follow. */
  policy: TokenPolicy;
}) {
  const { t } = useLingui();
  const tokens = useQuery(myTokensQuery);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ value: string }>();
  const { columns, revokeDialog } = useRevocableTokens(
    tokens.data,
    (token) => unwrap(revokeMyToken({ path: { token: token.id } })),
    myTokensQuery.queryKey,
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          <Trans>
            A token lets a script act for you, narrowed to its scopes. Only a signed-in session
            creates or revokes one.
          </Trans>
        </p>
        <Button onClick={() => setCreating(true)}>
          <PlusIcon aria-hidden />
          <Trans>New API token</Trans>
        </Button>
      </div>
      {tokens.isError ? (
        <QueryError error={tokens.error} onRetry={() => void tokens.refetch()} />
      ) : (
        <Card list>
          <Table
            caption={t`Your API tokens`}
            hideCaption
            columns={columns}
            data={tokens.data ?? []}
            loading={tokens.isPending}
            empty={<Trans>You have no API token yet.</Trans>}
            getRowId={(token) => token.id}
          />
        </Card>
      )}

      <Dialog open={creating} onOpenChange={setCreating} title={t`New API token`}>
        <TokenCreateForm
          kind="personal"
          scopes={offeredScopes({ instanceAdmin })}
          policy={policy}
          create={(body) => unwrap(createMyToken({ body }))}
          list={myTokensQuery.queryKey}
          onCancel={() => setCreating(false)}
          onCreated={(token) => {
            setCreating(false);
            setCreated(token);
          }}
        />
      </Dialog>
      <RevealSecretDialog
        open={created !== undefined}
        title={t`Your new API token`}
        value={created?.value ?? ""}
        kept="hash"
        onClose={() => setCreated(undefined)}
      >
        <Trans>
          Send it as a bearer token in the Authorization header. Keep it where only what uses it can
          read it.
        </Trans>
      </RevealSecretDialog>
      {revokeDialog}
    </div>
  );
}

/**
 * Revoking a list's live tokens: the time the list reads each token's
 * state at, which moves on as a token expires while the page is open,
 * asking to revoke one, and the dialog that confirms it.
 */
export function useTokenRevocation<Token extends ApiToken>(
  tokens: Token[] | undefined,
  revokeToken: (token: Token) => Promise<unknown>,
  list: QueryKey,
): { now: Date; ask: (token: Token) => void; revokeDialog: ReactNode } {
  const { t } = useLingui();
  const now = useNowPassing(
    (tokens ?? []).filter((token) => !token.revoked_at).map((token) => token.expires_at),
  );
  const [revoking, setRevoking] = useState<Token>();
  const revoke = useListMutation(revokeToken, list, () => {
    setRevoking(undefined);
    toast.success(t`The token is revoked.`);
  });

  const revokingName = revoking?.name ?? "";
  const revokeDialog = (
    <ConfirmDialog
      open={revoking !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          revoke.reset();
          setRevoking(undefined);
        }
      }}
      title={t`Revoke ${revokingName}`}
      confirmLabel={<Trans>Revoke token</Trans>}
      destructive
      pending={revoke.isPending}
      refusal={revoke.error}
      onConfirm={() => revoking && revoke.mutate(revoking)}
    >
      <p>
        <Trans>Whatever uses the token is refused from now on. This cannot be undone.</Trans>
      </p>
    </ConfirmDialog>
  );
  return { now, ask: setRevoking, revokeDialog };
}

/**
 * The columns of a list of API tokens with revoking each live one, and the
 * dialog that confirms it. A token that expires while the page is open
 * shows so as it does.
 */
export function useRevocableTokens<Token extends ApiToken>(
  tokens: Token[] | undefined,
  revokeToken: (token: Token) => Promise<unknown>,
  list: QueryKey,
  kindColumns?: readonly TableColumn<Token>[],
): { columns: TableColumn<Token>[]; revokeDialog: ReactNode } {
  const { t } = useLingui();
  const { now, ask, revokeDialog } = useTokenRevocation(tokens, revokeToken, list);
  const tokenColumns = useTokenColumns(now, kindColumns);
  const columns = useMemo<TableColumn<Token>[]>(() => {
    return withRowActions(tokenColumns, true, (token) => {
      if (token.revoked_at) return null;
      const { name } = token;
      return <RowAction label={t`Revoke ${name}`} icon={Trash2Icon} onClick={() => ask(token)} />;
    });
  }, [ask, t, tokenColumns]);
  return { columns, revokeDialog };
}
