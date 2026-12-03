import { type Attribute, type AttributeListItem, deleteAttribute } from "@flagnetic/api";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { TagsIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { AttributeForm, NewAttributeButton } from "@/components/attribute-form";
import { QueryError } from "@/components/query-error";
import {
  DeleteRowDialog,
  RowDialog,
  RowMenu,
  RowMenuItem,
  withRowActions,
} from "@/components/row-dialogs";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatNumber } from "@/i18n/format";
import { useCan } from "@/lib/access";
import { typeName } from "@/lib/attribute-types";
import { unwrap } from "@/lib/errors";
import { ifMatch } from "@/lib/http";
import { attributesQuery } from "@/lib/queries";

export const Route = createFileRoute("/_signed-in/projects/$project/attributes/declared")({
  staticData: { crumb: msg`Declared` },
  component: Declared,
});

/** What targeting can read about a unit, each with a type fixed once declared. */
function Declared() {
  const { i18n, t } = useLingui();
  const { project } = Route.useParams();
  const attributes = useQuery(attributesQuery(project));
  const [editing, setEditing] = useState<Attribute>();
  const [deleting, setDeleting] = useState<Attribute>();

  const canManage = useCan("declaration.manage");

  const columns = useMemo(() => {
    const columns: TableColumn<AttributeListItem>[] = [
      {
        id: "key",
        header: t`Key`,
        cell: ({ row }) => <code className="font-mono text-xs">{row.original.key}</code>,
      },
      {
        id: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <span className="flex flex-wrap items-center gap-2 font-medium">
            {row.original.name}
            {row.original.standard ? (
              <Badge variant="muted">
                <Trans>Standard</Trans>
              </Badge>
            ) : null}
          </span>
        ),
      },
      { id: "type", header: t`Type`, cell: ({ row }) => typeName(i18n, row.original.type) },
      {
        id: "description",
        header: t`Description`,
        cell: ({ row }) => (
          <span className="text-muted-foreground">{row.original.description}</span>
        ),
      },
      {
        id: "usage",
        header: t`Used by`,
        cell: ({ row }) => formatNumber(i18n, row.original.usage_count),
      },
    ];
    return withRowActions(columns, canManage, (row) => {
      const { key } = row;
      return (
        <RowMenu label={t`Actions for ${key}`}>
          <RowMenuItem label={t`Edit ${key}`} onSelect={() => setEditing(row)}>
            <Trans>Edit</Trans>
          </RowMenuItem>
          {/* A standard attribute is in every project: it is renamed, never deleted. */}
          {row.standard ? null : (
            <RowMenuItem label={t`Delete ${key}`} destructive onSelect={() => setDeleting(row)}>
              <Trans>Delete</Trans>
            </RowMenuItem>
          )}
        </RowMenu>
      );
    });
  }, [canManage, i18n, t]);

  return (
    <>
      {attributes.isError ? (
        <QueryError error={attributes.error} onRetry={() => void attributes.refetch()} />
      ) : attributes.data?.length === 0 ? (
        <Card list>
          <EmptyState
            icon={<TagsIcon />}
            title={<Trans>This project has no attribute yet.</Trans>}
            action={<NewAttributeButton />}
          />
        </Card>
      ) : (
        <Card list>
          <Table
            caption={t`Attributes`}
            hideCaption
            columns={columns}
            data={attributes.data ?? []}
            loading={attributes.isPending}
            getRowId={(attribute) => attribute.id}
          />
        </Card>
      )}
      <p className="text-xs text-muted-foreground">
        <Trans>
          The standard attributes are in every project; they can be renamed but not deleted.
        </Trans>
      </p>

      <RowDialog
        row={editing}
        onClose={() => setEditing(undefined)}
        title={({ key }) => t`Edit ${key}`}
      >
        {(attribute) => (
          <AttributeForm
            project={project}
            attribute={attribute}
            onDone={() => setEditing(undefined)}
          />
        )}
      </RowDialog>
      <DeleteRowDialog
        rowKey={deleting?.key}
        onDone={() => setDeleting(undefined)}
        title={(key) => t`Delete ${key}`}
        confirmLabel={<Trans>Delete attribute</Trans>}
        remove={(key) =>
          unwrap(
            deleteAttribute({
              path: { project, attribute: key },
              headers: deleting && ifMatch(deleting.version),
            }),
          )
        }
        list={attributesQuery(project).queryKey}
      >
        {(key) => (
          <p>
            <Trans>
              The attribute {key} is no longer declared, and its key can be declared again.
            </Trans>
          </p>
        )}
      </DeleteRowDialog>
    </>
  );
}
