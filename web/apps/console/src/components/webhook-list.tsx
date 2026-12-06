import type { Webhook } from "@flagnetic/api";
import { Card } from "@/components/ui/card";
import { Page } from "@/components/ui/page";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, PowerIcon, PowerOffIcon, Trash2Icon, WebhookIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { DeleteRowDialog, RowMenu, RowMenuItem, withRowActions } from "@/components/row-dialogs";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Table, type TableColumn } from "@/components/ui/table";
import { WebhookDisabledBanner } from "@/components/webhook-disabled-banner";
import { WebhookEditor } from "@/components/webhook-editor";
import { WebhookLink, useWebhookNavigation } from "@/components/webhook-link";
import { WebhookSecretDialog } from "@/components/webhook-secret-dialog";
import { WebhookStateBadge } from "@/components/webhook-status";
import {
  describeEvents,
  type WebhookScope,
  webhookApi,
  webhooksKey,
  webhooksQuery,
} from "@/lib/webhooks";

/**
 * A scope's webhook subscriptions: what each is sent and where, whether it
 * is enabled, creating one (its secret shown once), enabling, disabling
 * and deleting one from its row. A banner over the list names those the
 * platform disabled.
 */
export function WebhookList({ scope }: { scope: WebhookScope }) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const navigation = useWebhookNavigation(scope);
  const webhooks = useQuery(webhooksQuery(scope));
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ id: string; secret: string }>();
  const [deleting, setDeleting] = useState<string>();
  const { mutate: enable } = useMutation({
    mutationFn: (webhook: Webhook) => webhookApi(scope).enable(webhook.id),
    onSuccess: async (_, webhook) => {
      await queryClient.invalidateQueries({ queryKey: webhooksKey(scope) });
      const { name } = webhook;
      toast.success(t`${name} is enabled.`);
    },
  });
  const { mutate: disable } = useMutation({
    mutationFn: (webhook: Webhook) => webhookApi(scope).update(webhook, { enabled: false }),
    onSuccess: async (_, webhook) => {
      await queryClient.invalidateQueries({ queryKey: webhooksKey(scope) });
      const { name } = webhook;
      toast.success(t`${name} is disabled.`);
    },
  });

  const columns = useMemo<TableColumn<Webhook>[]>(() => {
    const base: TableColumn<Webhook>[] = [
      {
        id: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <span className="flex min-w-0 flex-col gap-0.5">
            <WebhookLink
              scope={scope}
              webhook={row.original.id}
              className="font-medium hover:underline"
            >
              {row.original.name}
            </WebhookLink>
            <code
              className="block max-w-80 truncate font-mono text-xs text-muted-foreground"
              title={row.original.url}
            >
              {row.original.url}
            </code>
          </span>
        ),
      },
      {
        id: "events",
        header: t`Events`,
        cell: ({ row }) => describeEvents(i18n, row.original.events),
      },
      {
        id: "success",
        header: t`Last success`,
        cell: ({ row }) => <Moment value={row.original.last_success_at} />,
      },
      {
        id: "failures",
        header: t`Failures in a row`,
        cell: ({ row }) => row.original.consecutive_failures,
      },
      {
        id: "status",
        header: t`Status`,
        cell: ({ row }) => <WebhookStateBadge webhook={row.original} />,
      },
    ];
    return withRowActions(base, true, (webhook) => {
      const { name } = webhook;
      return (
        <RowMenu name={name}>
          {webhook.enabled ? (
            <RowMenuItem
              label={t`Disable ${name}`}
              icon={PowerOffIcon}
              onSelect={() => disable(webhook)}
            >
              <Trans>Disable</Trans>
            </RowMenuItem>
          ) : (
            <RowMenuItem
              label={webhook.disabled_reason ? t`Re-enable ${name}` : t`Enable ${name}`}
              icon={PowerIcon}
              onSelect={() => enable(webhook)}
            >
              {webhook.disabled_reason ? <Trans>Re-enable</Trans> : <Trans>Enable</Trans>}
            </RowMenuItem>
          )}
          <RowMenuItem
            label={t`Delete ${name}`}
            icon={Trash2Icon}
            destructive
            onSelect={() => setDeleting(webhook.id)}
          >
            <Trans>Delete</Trans>
          </RowMenuItem>
        </RowMenu>
      );
    });
  }, [disable, enable, i18n, scope, t]);

  const nameOf = (id: string) => webhooks.data?.find((webhook) => webhook.id === id)?.name ?? "";
  const instance = scope === "instance";
  const newWebhook = (
    <Button onClick={() => setCreating(true)}>
      <PlusIcon aria-hidden />
      <Trans>New webhook</Trans>
    </Button>
  );

  return (
    <Page>
      <PageHeader
        title={instance ? t`Instance webhooks` : t`Webhooks`}
        description={
          instance ? (
            <Trans>
              An instance webhook is sent every audit entry that names no project, signed with its
              secret.
            </Trans>
          ) : (
            <Trans>Events posted to a URL of yours, signed with the subscription's secret.</Trans>
          )
        }
        actions={(webhooks.data?.length ?? 0) > 0 ? newWebhook : undefined}
      />
      <WebhookDisabledBanner scope={scope} />
      {webhooks.isError ? (
        <QueryError error={webhooks.error} onRetry={() => void webhooks.refetch()} />
      ) : webhooks.data?.length === 0 ? (
        <Card list>
          <EmptyState
            icon={<WebhookIcon />}
            title={<Trans>No webhook yet.</Trans>}
            description={
              <Trans>
                Create one to have events posted to a chat channel, an archive or a deployment tool.
              </Trans>
            }
            action={newWebhook}
          />
        </Card>
      ) : (
        <Card list>
          <Table
            caption={instance ? t`Instance webhooks` : t`Webhooks`}
            hideCaption
            columns={columns}
            data={webhooks.data ?? []}
            loading={webhooks.isPending}
            getRowId={(webhook) => webhook.id}
          />
        </Card>
      )}

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title={instance ? t`New instance webhook` : t`New webhook`}
        description={<Trans>The signing secret is shown once, after you create it.</Trans>}
        size="lg"
      >
        <WebhookEditor
          scope={scope}
          layout="dialog"
          onCancel={() => setCreating(false)}
          onSaved={(saved) => {
            setCreating(false);
            if ("secret" in saved) setCreated({ id: saved.id, secret: saved.secret });
          }}
        />
      </Dialog>
      <WebhookSecretDialog
        secret={created?.secret}
        rotated={false}
        onClose={() => {
          // The new subscription's screen is where its deliveries will show.
          if (created) navigation.open(created.id);
          setCreated(undefined);
        }}
      />
      <DeleteRowDialog
        rowKey={deleting}
        onDone={() => setDeleting(undefined)}
        title={(id) => {
          const name = nameOf(id);
          return t`Delete ${name}`;
        }}
        confirmLabel={<Trans>Delete webhook</Trans>}
        remove={(id) => webhookApi(scope).remove(id)}
        list={webhooksKey(scope)}
      >
        {() => (
          <p>
            <Trans>Nothing more is sent under it. This cannot be undone.</Trans>
          </p>
        )}
      </DeleteRowDialog>
    </Page>
  );
}
