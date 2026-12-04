import type { Webhook } from "@flagnetic/api";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRoundIcon, PowerIcon, PowerOffIcon, SendIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";

import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Page } from "@/components/ui/page";
import { PageHeader, PageTitle } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { type TabLink, TabLinks } from "@/components/ui/tabs";
import { WebhookEditor } from "@/components/webhook-editor";
import { useWebhookNavigation } from "@/components/webhook-link";
import { WebhookSecretDialog } from "@/components/webhook-secret-dialog";
import { WebhookStateBadge } from "@/components/webhook-status";
import { ApiError } from "@/lib/errors";
import { useListMutation } from "@/lib/mutations";
import {
  deliveriesKey,
  isPlatformDisabled,
  type WebhookScope,
  webhookApi,
  webhookKey,
  webhookQuery,
  webhooksKey,
} from "@/lib/webhooks";

/**
 * One subscription as a page: its header, with sending a test, rotating
 * its secret, enabling, disabling and deleting it, then the tabs Settings
 * and Deliveries, each its own address under the subscription's. The
 * open tab is the route's `children`.
 */
export function WebhookLayout({
  scope,
  webhook: id,
  children,
}: {
  scope: WebhookScope;
  webhook: string;
  children: ReactNode;
}) {
  const webhook = useQuery(webhookQuery(scope, id));
  // A failed read of a subscription already held keeps it on screen, with
  // the edits in its form; only one that is gone, or never read, replaces it.
  if (webhook.isError) {
    // An identifier that is no UUID is refused as a bad request: it names
    // no subscription either.
    const missing =
      webhook.error instanceof ApiError &&
      (webhook.error.status === 404 || webhook.error.status === 400);
    if (missing) return <WebhookNotFound scope={scope} />;
    if (webhook.data === undefined) {
      return (
        <Page>
          <QueryError error={webhook.error} onRetry={() => void webhook.refetch()} />
        </Page>
      );
    }
  }
  if (webhook.data === undefined) {
    return (
      <Page aria-busy>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-24 w-full" />
      </Page>
    );
  }
  return (
    <WebhookFrame key={webhook.data.id} scope={scope} webhook={webhook.data}>
      {children}
    </WebhookFrame>
  );
}

function WebhookNotFound({ scope }: { scope: WebhookScope }) {
  const navigation = useWebhookNavigation(scope);
  return (
    <Page measure="form">
      <PageTitle>
        <Trans>Webhook not found</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>It does not exist here, or it was deleted.</Trans>
      </p>
      <Button className="self-start" variant="outline" onClick={navigation.list}>
        <Trans>Go to the webhooks</Trans>
      </Button>
    </Page>
  );
}

function WebhookFrame({
  scope,
  webhook,
  children,
}: {
  scope: WebhookScope;
  webhook: Webhook;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const navigation = useWebhookNavigation(scope);
  const api = webhookApi(scope);
  const [rotating, setRotating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [secret, setSecret] = useState<string>();

  /** Puts the subscription a write answered in place of the one read. */
  const remember = (saved: Webhook) => {
    queryClient.setQueryData(webhookQuery(scope, webhook.id).queryKey, saved);
    void queryClient.invalidateQueries({ queryKey: webhooksKey(scope), exact: true });
  };
  const name = webhook.name;
  const enable = useMutation({
    mutationFn: () => api.enable(webhook.id),
    onSuccess: (saved) => {
      remember(saved);
      toast.success(t`The webhook is enabled.`);
    },
  });
  const disable = useMutation({
    mutationFn: () => api.update(webhook, { enabled: false }),
    onSuccess: (saved) => {
      remember(saved);
      toast.success(t`${name} is disabled.`);
    },
  });
  const test = useMutation({
    mutationFn: () => api.test(webhook.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: deliveriesKey(scope, webhook.id) });
      navigation.deliveries(webhook.id);
    },
  });
  const rotate = useListMutation(
    () => api.rotateSecret(webhook.id),
    webhookKey(scope, webhook.id),
    ({ secret: issued, ...rotated }) => {
      setRotating(false);
      setSecret(issued);
      // The secret lives in the dialog alone: not in the cache, and the
      // finished mutation is reset as soon as it is delivered.
      remember(rotated);
    },
    // The answer carries the new secret.
    { reveals: true },
  );
  const remove = useMutation({
    mutationFn: () => api.remove(webhook.id),
    meta: { toast: false },
    onSuccess: async () => {
      // Only the list is read again: reading the deleted subscription or its
      // log would answer 404 and show "not found" before the list opens.
      await queryClient.invalidateQueries({ queryKey: webhooksKey(scope), exact: true });
      navigation.list();
    },
  });

  const disabledByPlatform = isPlatformDisabled(webhook);
  const failures = webhook.consecutive_failures;
  const id = webhook.id;
  // The tabs, in the project's settings or the instance area.
  const tabs: TabLink[] =
    scope === "instance"
      ? [
          { to: "/admin/webhooks/$webhook/settings", params: { webhook: id }, label: t`Settings` },
          {
            to: "/admin/webhooks/$webhook/deliveries",
            params: { webhook: id },
            label: t`Deliveries`,
          },
        ]
      : [
          {
            to: "/projects/$project/webhooks/$webhook/settings",
            params: { project: scope.project, webhook: id },
            label: t`Settings`,
          },
          {
            to: "/projects/$project/webhooks/$webhook/deliveries",
            params: { project: scope.project, webhook: id },
            label: t`Deliveries`,
          },
        ];
  return (
    <Page>
      <PageHeader
        title={webhook.name}
        badge={<WebhookStateBadge webhook={webhook} />}
        meta={[
          <code key="url" className="font-mono text-[12.5px] break-all text-foreground-secondary">
            {webhook.url}
          </code>,
          webhook.last_success_at ? (
            <span key="success">
              <Trans>
                Last success <Moment value={webhook.last_success_at} relative />
              </Trans>
            </span>
          ) : (
            t`No success yet`
          ),
          t`${plural(failures, { one: "# failure in a row", other: "# failures in a row" })}`,
          webhook.previous_secret_expires_at ? (
            <span key="previous">
              <Trans>
                Previous secret signs until <Moment value={webhook.previous_secret_expires_at} />
              </Trans>
            </span>
          ) : (
            t`No previous secret`
          ),
        ]}
        actions={
          <>
            {webhook.enabled ? null : (
              <Button variant="outline" disabled={enable.isPending} onClick={() => enable.mutate()}>
                <PowerIcon aria-hidden />
                <Trans>Enable</Trans>
              </Button>
            )}
            <Button variant="outline" onClick={() => setRotating(true)}>
              <KeyRoundIcon aria-hidden />
              <Trans>Rotate secret</Trans>
            </Button>
            <Button
              variant="outline"
              disabled={!webhook.enabled || test.isPending}
              title={webhook.enabled ? undefined : t`A disabled webhook is sent nothing.`}
              onClick={() => test.mutate()}
            >
              <SendIcon aria-hidden />
              <Trans>Send test</Trans>
            </Button>
          </>
        }
        more={
          <>
            {webhook.enabled ? (
              <DropdownMenuItem disabled={disable.isPending} onSelect={() => disable.mutate()}>
                <PowerOffIcon aria-hidden />
                <Trans>Disable</Trans>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() => setDeleting(true)}
            >
              <Trash2Icon aria-hidden />
              <Trans>Delete</Trans>
            </DropdownMenuItem>
          </>
        }
      />
      {disabledByPlatform ? (
        <Banner tone="error" role="status" title={t`Disabled by the platform`}>
          <p>
            <Trans>
              The platform disabled this webhook after its receiver kept failing, and dropped the
              deliveries that were waiting. Enable it once the receiver is back; a dropped delivery
              can then be redelivered from the log.
            </Trans>
          </p>
        </Banner>
      ) : null}
      <TabLinks label={t`Webhook`} links={tabs} />
      {children}
      <ConfirmDialog
        open={rotating}
        onOpenChange={(open) => {
          if (!open) {
            rotate.reset();
            setRotating(false);
          }
        }}
        title={t`Rotate the secret of ${name}`}
        confirmLabel={<Trans>Rotate secret</Trans>}
        pending={rotate.isPending}
        refusal={rotate.error}
        onConfirm={() => rotate.mutate()}
      >
        <p>
          <Trans>
            A new secret signs from now on. The one it replaces keeps signing beside it for a day,
            so the receiver can switch to the new secret without refusing an event.
          </Trans>
        </p>
      </ConfirmDialog>
      <WebhookSecretDialog secret={secret} rotated onClose={() => setSecret(undefined)} />
      <ConfirmDialog
        open={deleting}
        onOpenChange={(open) => {
          if (!open) {
            remove.reset();
            setDeleting(false);
          }
        }}
        title={t`Delete ${name}`}
        confirmLabel={<Trans>Delete webhook</Trans>}
        destructive
        pending={remove.isPending}
        refusal={remove.error}
        onConfirm={() => remove.mutate(undefined)}
      >
        <p>
          <Trans>Nothing more is sent under it. This cannot be undone.</Trans>
        </p>
      </ConfirmDialog>
    </Page>
  );
}

/**
 * The Settings tab of a subscription: its form, in one card. The layout
 * above has read the subscription already; the tab reads it from there.
 */
export function WebhookSettings({ scope, webhook: id }: { scope: WebhookScope; webhook: string }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  // The layout's read keeps it fresh; a tab opening is no reason to read it again.
  const webhook = useQuery({ ...webhookQuery(scope, id), refetchOnMount: false }).data;
  if (webhook === undefined) return null;
  return (
    <Card>
      <CardHeader
        title={<Trans>Subscription</Trans>}
        description={<Trans>What is sent, where to and from which environments.</Trans>}
      />
      <CardContent className="pt-3">
        {/* A newer version reaches the form through its own conflict check. */}
        <WebhookEditor
          key={webhook.id}
          scope={scope}
          webhook={webhook}
          layout="page"
          onSaved={(saved) => {
            queryClient.setQueryData(webhookQuery(scope, webhook.id).queryKey, saved);
            void queryClient.invalidateQueries({ queryKey: webhooksKey(scope), exact: true });
            const { name: savedName } = saved;
            toast.success(t`${savedName} is saved.`);
          }}
        />
      </CardContent>
    </Card>
  );
}
