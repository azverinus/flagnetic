import type { ScimGroup } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";

import { QueryError } from "@/components/query-error";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatNumber } from "@/i18n/format";
import { scimGroupsQuery } from "@/lib/scim";

/**
 * The groups an auth provider's directory pushed through SCIM, with how
 * many of its provisioned members each holds. Read only: the directory owns
 * the groups and who is in them, and the provider's group mappings match
 * them by name.
 */
export function ScimGroups({ provider }: { provider: string }) {
  const { i18n, t } = useLingui();
  const groups = useQuery(scimGroupsQuery(provider));
  const columns = useMemo<TableColumn<ScimGroup>[]>(
    () => [
      {
        id: "name",
        header: t`Group`,
        cell: ({ row }) => <span className="font-medium">{row.original.display_name}</span>,
      },
      {
        id: "external-id",
        header: t`External ID`,
        cell: ({ row }) =>
          row.original.external_id === null ? (
            <span className="text-muted-foreground">{t`None`}</span>
          ) : (
            <code className="font-mono text-xs break-all">{row.original.external_id}</code>
          ),
      },
      {
        id: "members",
        header: t`Members`,
        cell: ({ row }) => formatNumber(i18n, row.original.member_count),
      },
    ],
    [i18n, t],
  );
  if (groups.isError && groups.data === undefined) {
    return <QueryError error={groups.error} onRetry={() => void groups.refetch()} />;
  }
  // Most providers push none, and an empty table would only raise a question.
  if (!groups.data || groups.data.length === 0) return null;
  return (
    <section aria-labelledby="scim-groups" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id="scim-groups" className="text-sm font-medium">
          <Trans>SCIM groups</Trans>
        </h3>
        <p className="text-sm text-muted-foreground">
          <Trans>
            Pushed by the directory with a{" "}
            <Link to="/admin/scim-tokens" className="underline">
              SCIM token
            </Link>
            , which owns them and who is in them. Name one in a row below to give its members a
            role.
          </Trans>
        </p>
      </div>
      <div className="rounded-md border">
        <Table
          caption={t`SCIM groups`}
          hideCaption
          columns={columns}
          data={groups.data}
          getRowId={(group) => group.id}
        />
      </div>
    </section>
  );
}
