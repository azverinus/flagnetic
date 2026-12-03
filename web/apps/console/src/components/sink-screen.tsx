import type { Sink } from "@flagnetic/api";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { Page } from "@/components/ui/page";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { KeyRoundIcon, PlayIcon, PowerOffIcon, SendIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";

import { Moment } from "@/components/moment";
import { QueryError } from "@/components/query-error";
import { EnableSinkDialog, SampleSinkDialog } from "@/components/sink-actions";
import { SinkEditor } from "@/components/sink-editor";
import { SinkAlerts } from "@/components/sink-recovery";
import { SinkSecretDialog } from "@/components/sink-secret-dialog";
import { SinkStreams } from "@/components/sink-streams";
import { SinkAtRisk, SinkHealthBadge } from "@/components/sink-status";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { PageHeader, PageTitle } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { TabLinks } from "@/components/ui/tabs";
import { formatLag } from "@/i18n/format";
import { ApiError } from "@/lib/errors";
import { useListMutation } from "@/lib/mutations";
import {
  exportedEnvironments,
  exportedKinds,
  failureText,
  kindName,
  lastDelivery,
  latestFailure,
  sinkApi,
  sinkKey,
  sinkQuery,
  sinksKey,
} from "@/lib/sinks";

/**
 * One sink as a page: its header, with enabling, disabling, sending a
 * sample, rotating a webhook sink's secret and deleting it, what it needs
 * from the maintainer, then the tabs Settings, Dead letters, Replay and
 * Gaps, each its own address under the sink's. The open tab is the
 * route's `children`.
 */
export function SinkLayout({
  project,
  sink: id,
  children,
}: {
  project: string;
  sink: string;
  children: ReactNode;
}) {
  const sink = useQuery(sinkQuery(project, id));
  // A failed read of a sink already held keeps it on screen, with the
  // edits in its form; only one that is gone, or never read, replaces it.
  if (sink.isError) {
    // An identifier that is no UUID is refused as a bad request: it names no sink either.
    const missing =
      sink.error instanceof ApiError && (sink.error.status === 404 || sink.error.status === 400);
    if (missing) return <SinkNotFound project={project} />;
    if (sink.data === undefined) {
      return (
        <Page>
          <QueryError error={sink.error} onRetry={() => void sink.refetch()} />
        </Page>
      );
    }
  }
  if (sink.data === undefined) {
    return (
      <Page aria-busy>
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-24 w-full" />
      </Page>
    );
  }
  return (
    <SinkFrame key={sink.data.id} project={project} sink={sink.data}>
      {children}
    </SinkFrame>
  );
}

function SinkNotFound({ project }: { project: string }) {
  const navigate = useNavigate();
  return (
    <Page measure="form">
      <PageTitle>
        <Trans>Sink not found</Trans>
      </PageTitle>
      <p className="text-sm text-muted-foreground">
        <Trans>It does not exist here, or it was deleted.</Trans>
      </p>
      <Button
        className="self-start"
        variant="outline"
        onClick={() => void navigate({ to: "/projects/$project/sinks", params: { project } })}
      >
        <Trans>Go to the sinks</Trans>
      </Button>
    </Page>
  );
}

/** Puts a sink a write answered in place of the one read, and has the list read again. */
export function useRememberSink(project: string) {
  const queryClient = useQueryClient();
  return (saved: Sink) => {
    queryClient.setQueryData(sinkQuery(project, saved.id).queryKey, saved);
    void queryClient.invalidateQueries({ queryKey: sinksKey(project), exact: true });
  };
}

function SinkFrame({
  project,
  sink,
  children,
}: {
  project: string;
  sink: Sink;
  children: ReactNode;
}) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const api = sinkApi(project);
  const [rotating, setRotating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [sampling, setSampling] = useState(false);
  const [secret, setSecret] = useState<string>();

  const remember = useRememberSink(project);
  const rotate = useListMutation(
    () => api.rotateSecret(sink.id),
    sinkKey(project, sink.id),
    ({ secret: issued, ...rotated }) => {
      setRotating(false);
      setSecret(issued);
      // The secret lives in the dialog alone: not in the cache, and the
      // finished mutation is reset as soon as it is delivered.
      remember(rotated as Sink);
    },
    // The answer carries the new secret.
    { reveals: true },
  );
  const remove = useMutation({
    mutationFn: () => api.remove(sink),
    meta: { toast: false },
    onSuccess: async () => {
      // Only the list is read again: reading the deleted sink would answer 404.
      await queryClient.invalidateQueries({ queryKey: sinksKey(project), exact: true });
      void navigate({ to: "/projects/$project/sinks", params: { project } });
    },
  });
  const disable = useMutation({
    mutationFn: () => api.disable(sink),
    meta: { toast: false },
    onSuccess: async (saved) => {
      remember(saved);
      setDisabling(false);
    },
  });
  const name = sink.name;
  const delivered = lastDelivery(sink);
  const params = { project, sink: sink.id };
  return (
    <Page>
      <PageHeader
        title={sink.name}
        badge={<SinkHealthBadge sink={sink} />}
        meta={[
          kindName(i18n, sink.kind),
          exportedKinds(i18n, sink),
          exportedEnvironments(i18n, sink),
          delivered ? (
            <span key="delivered">
              <Trans>
                Last delivery <Moment value={delivered} relative />
              </Trans>
            </span>
          ) : (
            t`Nothing delivered yet`
          ),
        ]}
        actions={
          <>
            <Button variant="outline" onClick={() => setSampling(true)}>
              <SendIcon aria-hidden />
              <Trans>Send sample</Trans>
            </Button>
            {sink.enabled ? (
              <Button variant="outline" onClick={() => setDisabling(true)}>
                <PowerOffIcon aria-hidden />
                <Trans>Disable</Trans>
              </Button>
            ) : (
              <Button onClick={() => setEnabling(true)}>
                <PlayIcon aria-hidden />
                <Trans>Enable</Trans>
              </Button>
            )}
          </>
        }
        more={
          <>
            {sink.kind === "webhook" ? (
              <DropdownMenuItem onSelect={() => setRotating(true)}>
                <KeyRoundIcon aria-hidden />
                <Trans>Rotate secret</Trans>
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
      <SinkAlerts project={project} sink={sink} onResumed={remember} />
      <TabLinks
        label={t`Sink`}
        links={[
          { to: "/projects/$project/sinks/$sink/settings", params, label: t`Settings` },
          {
            to: "/projects/$project/sinks/$sink/dead-letters",
            params,
            label: t`Dead letters`,
            count: sink.dead_letters > 0 ? sink.dead_letters : undefined,
          },
          { to: "/projects/$project/sinks/$sink/replay", params, label: t`Replay` },
          {
            to: "/projects/$project/sinks/$sink/gaps",
            params,
            label: t`Gaps`,
            count: sink.gaps > 0 ? sink.gaps : undefined,
          },
        ]}
      />
      {children}
      <EnableSinkDialog
        project={project}
        sink={sink}
        open={enabling}
        onOpenChange={setEnabling}
        onEnabled={(enabled) => {
          remember(enabled);
          setEnabling(false);
          toast.success(t`${name} is enabled.`);
        }}
      />
      <SampleSinkDialog project={project} sink={sink} open={sampling} onOpenChange={setSampling} />
      <ConfirmDialog
        open={disabling}
        onOpenChange={(open) => {
          if (!open) {
            disable.reset();
            setDisabling(false);
          }
        }}
        title={t`Disable ${name}`}
        confirmLabel={<Trans>Disable sink</Trans>}
        pending={disable.isPending}
        refusal={disable.error}
        onConfirm={() => disable.mutate()}
      >
        <p>
          <Trans>
            The delivery in progress finishes and nothing new starts. The sink keeps its place in
            the event stream, so enabling it again continues where it stopped.
          </Trans>
        </p>
      </ConfirmDialog>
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
            so the receiver can switch to the new secret without refusing a batch.
          </Trans>
        </p>
      </ConfirmDialog>
      <SinkSecretDialog secret={secret} rotated onClose={() => setSecret(undefined)} />
      <ConfirmDialog
        open={deleting}
        onOpenChange={(open) => {
          if (!open) {
            remove.reset();
            setDeleting(false);
          }
        }}
        title={t`Delete ${name}`}
        confirmLabel={<Trans>Delete sink</Trans>}
        destructive
        pending={remove.isPending}
        refusal={remove.error}
        onConfirm={() => remove.mutate()}
      >
        <p>
          <Trans>
            Nothing more is delivered to it, and its place in the event stream is forgotten. This
            cannot be undone.
          </Trans>
        </p>
      </ConfirmDialog>
    </Page>
  );
}

/**
 * The Settings tab of a sink: how it is doing, with each stream's last
 * delivery and failure, then its connection and what it exports. The
 * layout above has read the sink already; the tab reads it from there.
 */
export function SinkSettings({ project, sink: id }: { project: string; sink: string }) {
  const { t } = useLingui();
  const remember = useRememberSink(project);
  // The layout's read keeps it fresh; a tab opening is no reason to read it again.
  const sink = useQuery({ ...sinkQuery(project, id), refetchOnMount: false }).data;
  if (sink === undefined) return null;
  return (
    <div className="flex flex-col gap-5">
      <SinkHealth sink={sink} />
      {/* A newer version reaches the form through its own conflict check. */}
      <SinkEditor
        key={sink.id}
        project={project}
        sink={sink}
        onSaved={(saved) => {
          remember(saved as Sink);
          const { name: savedName } = saved;
          toast.success(t`${savedName} is saved.`);
        }}
      />
    </div>
  );
}

/** A sink's health, whether it is enabled, its lag and risk, its streams and the last check's findings. */
function SinkHealth({ sink }: { sink: Sink }) {
  const { i18n, t } = useLingui();
  const failure = latestFailure(sink);
  const lastFailure = failure ? failureText(i18n, failure.failure) : "";
  return (
    <Card>
      <CardHeader title={<Trans>Health</Trans>} />
      <CardContent className="flex flex-col gap-5 pt-3">
        <KeyValue layout="columns">
          <KeyValueItem term={<Trans>Health</Trans>}>
            <span className="flex flex-wrap items-center gap-2">
              <SinkHealthBadge sink={sink} />
              {failure && sink.health !== "healthy" ? (
                <span className="text-muted-foreground">{lastFailure}</span>
              ) : null}
            </span>
          </KeyValueItem>
          <KeyValueItem term={<Trans>Enabled</Trans>}>{sink.enabled ? t`Yes` : t`No`}</KeyValueItem>
          <KeyValueItem term={<Trans>Lag</Trans>}>
            {sink.lag_seconds === null ? (
              <span className="text-muted-foreground">—</span>
            ) : (
              formatLag(i18n, sink.lag_seconds)
            )}
          </KeyValueItem>
          <KeyValueItem term={<Trans>At risk</Trans>}>
            <SinkAtRisk sink={sink} />
          </KeyValueItem>
        </KeyValue>
        {sink.warnings.length > 0 ? (
          <section className="flex flex-col gap-1">
            <h3 className="text-sm font-medium">
              <Trans>What the last check found</Trans>
            </h3>
            <ul className="list-disc pl-5 text-sm text-muted-foreground">
              {sink.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </section>
        ) : null}
        <SinkStreams sink={sink} />
      </CardContent>
    </Card>
  );
}
