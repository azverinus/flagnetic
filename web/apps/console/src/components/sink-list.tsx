import type { Sink } from "@flagnetic/api";
import { Card } from "@/components/ui/card";
import { Page } from "@/components/ui/page";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { DatabaseZapIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useMemo, useState } from "react";

import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { DeleteRowDialog, RowMenu, RowMenuItem, withRowActions } from "@/components/row-dialogs";
import { SinkAttentionBanner } from "@/components/sink-banner";
import { SinkEditor } from "@/components/sink-editor";
import { SinkSecretDialog } from "@/components/sink-secret-dialog";
import { SinkAtRisk, SinkHealthBadge } from "@/components/sink-status";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { opensRow } from "@/components/ui/row-open";
import { Table, type TableColumn } from "@/components/ui/table";
import { formatLag } from "@/i18n/format";
import { kindName, lastDelivery, sinkApi, sinksKey, sinksQuery } from "@/lib/sinks";

/**
 * A project's sinks: where each delivers, whether it is enabled and how
 * it is doing, when it last delivered and how far behind it is, under a
 * banner naming those that need attention. Creating one is a dialog over
 * the list, open while `creating` is, that lands on the new sink's page
 * (a webhook sink's secret shown once first); a sink is deleted from its
 * row.
 */
export function SinkList({
  project,
  creating,
  onCreatingChange,
}: {
  project: string;
  creating: boolean;
  onCreatingChange: (creating: boolean) => void;
}) {
  const { i18n, t } = useLingui();
  const navigate = useNavigate();
  const sinks = useQuery(sinksQuery(project));
  const [deleting, setDeleting] = useState<Sink>();
  const [created, setCreated] = useState<{ id: string; secret: string }>();
  // The dialog's address gives way to the new sink's, so Back returns to
  // the list as it was before the dialog opened.
  const open = (sink: string) =>
    void navigate({
      to: "/projects/$project/sinks/$sink",
      params: { project, sink },
      replace: true,
    });

  const columns = useMemo<TableColumn<Sink>[]>(() => {
    const base: TableColumn<Sink>[] = [
      {
        id: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <Link
            {...opensRow}
            to="/projects/$project/sinks/$sink"
            params={{ project, sink: row.original.id }}
            className="font-medium hover:underline"
          >
            {row.original.name}
          </Link>
        ),
      },
      { id: "kind", header: t`Kind`, cell: ({ row }) => kindName(i18n, row.original.kind) },
      {
        id: "enabled",
        header: t`Enabled`,
        cell: ({ row }) => (row.original.enabled ? t`Yes` : t`No`),
      },
      {
        id: "health",
        header: t`Health`,
        cell: ({ row }) => <SinkHealthBadge sink={row.original} />,
      },
      {
        id: "delivery",
        header: t`Last delivery`,
        cell: ({ row }) => <Moment value={lastDelivery(row.original)} />,
      },
      {
        id: "lag",
        header: t`Lag`,
        cell: ({ row }) =>
          row.original.lag_seconds === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            formatLag(i18n, row.original.lag_seconds)
          ),
      },
      { id: "risk", header: t`At risk`, cell: ({ row }) => <SinkAtRisk sink={row.original} /> },
    ];
    return withRowActions(base, true, (sink) => {
      const { name } = sink;
      return (
        <RowMenu name={name}>
          <RowMenuItem
            label={t`Delete ${name}`}
            icon={Trash2Icon}
            destructive
            onSelect={() => setDeleting(sink)}
          >
            <Trans>Delete</Trans>
          </RowMenuItem>
        </RowMenu>
      );
    });
  }, [i18n, project, t]);

  const newSink = (
    <Button onClick={() => onCreatingChange(true)}>
      <PlusIcon aria-hidden />
      <Trans>New sink</Trans>
    </Button>
  );

  return (
    <Page>
      <PageHeader
        title={t`Sinks`}
        description={
          <Trans>Exposures, aliases and evaluation summaries delivered to a store of yours.</Trans>
        }
        actions={(sinks.data?.length ?? 0) > 0 ? newSink : undefined}
      />
      <SinkAttentionBanner project={project} />
      {sinks.isError ? (
        <QueryError error={sinks.error} onRetry={() => void sinks.refetch()} />
      ) : sinks.data?.length === 0 ? (
        <Card list>
          <EmptyState
            icon={<DatabaseZapIcon />}
            title={<Trans>No sink yet.</Trans>}
            description={
              <Trans>
                Create one to have exposures, aliases and evaluation summaries delivered to
                ClickHouse, object storage or a webhook.
              </Trans>
            }
            action={newSink}
          />
        </Card>
      ) : (
        <Card list>
          <Table
            caption={t`Sinks`}
            hideCaption
            columns={columns}
            data={sinks.data ?? []}
            loading={sinks.isPending}
            getRowId={(sink) => sink.id}
          />
        </Card>
      )}
      <Dialog
        open={creating}
        onOpenChange={onCreatingChange}
        title={t`New sink`}
        description={
          <Trans>
            A new sink is disabled and delivers nothing until it is enabled. Saving is never held
            back by its target.
          </Trans>
        }
        size="2xl"
      >
        <SinkEditor
          project={project}
          onCancel={() => onCreatingChange(false)}
          onSaved={(saved) => {
            if ("secret" in saved && saved.secret) {
              // The dialog closes once the secret is stored; the page opens then.
              setCreated({ id: saved.id, secret: saved.secret });
              onCreatingChange(false);
            } else {
              open(saved.id);
            }
          }}
        />
      </Dialog>
      <SinkSecretDialog
        secret={created?.secret}
        rotated={false}
        onClose={() => {
          if (created) open(created.id);
          setCreated(undefined);
        }}
      />
      <DeleteRowDialog
        rowKey={deleting?.id}
        onDone={() => setDeleting(undefined)}
        title={() => {
          const name = deleting?.name ?? "";
          return t`Delete ${name}`;
        }}
        confirmLabel={<Trans>Delete sink</Trans>}
        remove={() => (deleting ? sinkApi(project).remove(deleting) : Promise.resolve())}
        list={sinksKey(project)}
      >
        {() => (
          <p>
            <Trans>
              Nothing more is delivered to it, and its place in the event stream is forgotten. This
              cannot be undone.
            </Trans>
          </p>
        )}
      </DeleteRowDialog>
    </Page>
  );
}
