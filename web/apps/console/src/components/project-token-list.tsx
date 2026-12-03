import {
  createProjectToken,
  type ProjectToken,
  type Role,
  revokeProjectToken,
} from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { QueryError } from "@/components/query-error";
import { RowMenu, RowMenuItem, withRowActions } from "@/components/row-dialogs";
import { TokenCreateForm } from "@/components/token-create-form";
import { useTokenRevocation } from "@/components/token-list";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { RevealSecretDialog } from "@/components/ui/reveal-secret";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatDateTime } from "@/i18n/format";
import { roleName } from "@/lib/access-names";
import { unwrap } from "@/lib/errors";
import {
  projectTokenScopes,
  type TokenPolicy,
  type TokenState,
  tokenState,
} from "@/lib/personal-tokens";
import { madeBy } from "@/lib/project-members";
import { projectTokensQuery } from "@/lib/queries";

export type ProjectTokenListProps = {
  project: string;
  /** Every role, in the server's order; a token holds one of them. */
  roles: readonly Role[];
  /** The instance's bound on a token's expiry, which a new token's expiries follow. */
  policy: TokenPolicy;
  /**
   * The names of the members the console knows, by identifier, for who
   * created each token; none while they are read, when the list waits for
   * them rather than name a creator wrongly.
   */
  names: ReadonlyMap<string, string> | undefined;
  /** Something to say above the list, such as why the creators' names could not be read. */
  notice?: ReactNode;
};

/**
 * A project's tokens, as the screen's header and list: each by its name
 * and hint with who created it and when, the role it holds, its scopes,
 * expiry and last use, and where it is in its life; creating one (its
 * value shown once) and revoking one from its row's menu.
 */
export function ProjectTokenList({ project, roles, policy, names, notice }: ProjectTokenListProps) {
  const { i18n, t } = useLingui();
  const list = projectTokensQuery(project);
  const tokens = useQuery(list);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ value: string }>();
  const { now, ask, revokeDialog } = useTokenRevocation(
    tokens.data,
    (token) => unwrap(revokeProjectToken({ path: { project, token: token.id } })),
    list.queryKey,
  );
  const columns = useMemo(() => {
    const stateName: Record<TokenState, string> = {
      active: t`Active`,
      expired: t`Expired`,
      revoked: t`Revoked`,
    };
    const columns: TableColumn<ProjectToken>[] = [
      {
        id: "name",
        header: t`Name`,
        cell: ({ row }) => {
          const when = formatDateTime(i18n, row.original.created_at);
          const by = row.original.created_by;
          const maker = by === null ? undefined : madeBy(i18n, names ?? new Map(), by);
          return (
            <span className="flex flex-col">
              <span className="font-medium">{row.original.name}</span>
              <span className="text-xs text-muted-foreground">
                <code className="font-mono">{row.original.hint}</code>
                {" · "}
                {maker === undefined ? t`Created on ${when}` : t`Created by ${maker} on ${when}`}
              </span>
            </span>
          );
        },
      },
      { id: "role", header: t`Role`, cell: ({ row }) => roleName(i18n, row.original.role) },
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
        cell: ({ row }) => {
          const state = tokenState(row.original, now);
          return (
            <span className={state === "active" ? undefined : "text-muted-foreground"}>
              {stateName[state]}
            </span>
          );
        },
      },
    ];
    return withRowActions(columns, true, (token) => {
      if (token.revoked_at) return null;
      const { name } = token;
      return (
        <RowMenu label={t`Actions for ${name}`}>
          <RowMenuItem label={t`Revoke ${name}`} destructive onSelect={() => ask(token)}>
            <Trans>Revoke</Trans>
          </RowMenuItem>
        </RowMenu>
      );
    });
  }, [ask, i18n, names, now, t]);

  return (
    <>
      <PageHeader
        title={t`Project tokens`}
        description={
          <Trans>
            A project token belongs to the project, not to whoever created it: it keeps working when
            they leave. Only a signed-in session creates one.
          </Trans>
        }
        actions={
          <Button onClick={() => setCreating(true)}>
            <PlusIcon aria-hidden />
            <Trans>New project token</Trans>
          </Button>
        }
      />
      {notice}
      {tokens.isError ? (
        <QueryError error={tokens.error} onRetry={() => void tokens.refetch()} />
      ) : (
        <Card list>
          <Table
            caption={t`Project tokens`}
            hideCaption
            columns={columns}
            data={tokens.data ?? []}
            loading={tokens.isPending || names === undefined}
            empty={<Trans>This project has no token yet.</Trans>}
            getRowId={(token) => token.id}
          />
        </Card>
      )}

      <Dialog open={creating} onOpenChange={setCreating} title={t`New project token`}>
        <TokenCreateForm
          kind="project"
          scopes={projectTokenScopes}
          policy={policy}
          roles={roles}
          create={(body) => unwrap(createProjectToken({ path: { project }, body }))}
          list={list.queryKey}
          onCancel={() => setCreating(false)}
          onCreated={(token) => {
            setCreating(false);
            setCreated(token);
          }}
        />
      </Dialog>
      <RevealSecretDialog
        open={created !== undefined}
        title={t`The new project token`}
        value={created?.value ?? ""}
        kept="hash"
        onClose={() => setCreated(undefined)}
      >
        <Trans>
          Send it as a bearer token in the Authorization header. Keep it where only the pipeline
          that uses it can read it.
        </Trans>
      </RevealSecretDialog>
      {revokeDialog}
    </>
  );
}
