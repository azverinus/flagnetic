import {
  archiveExperiment,
  cloneExperiment,
  deleteExperiment,
  type Experiment,
  type ExperimentStop,
  type Flag,
  regenerateExperimentSalts,
  setExperimentDecisionNote,
  startExperiment,
  stopExperiment,
  updateExperiment,
} from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CircleAlertIcon, EllipsisIcon, TriangleAlertIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { toast } from "sonner";

import { Can } from "@/components/can";
import { type Proposal, ProposeDialog } from "@/components/propose-dialog";
import { QueryError } from "@/components/query-error";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ExperimentStatusBadge } from "@/components/experiment-status-badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime, formatDay } from "@/i18n/format";
import { useCan, useMissingPermissionReason } from "@/lib/access";
import { cn } from "@/lib/cn";
import { ApiError, unwrap } from "@/lib/errors";
import {
  cloneIssues,
  type ExperimentAction,
  experimentActions,
  experimentRefusalMessage,
  growIssue,
  type HoldingRule,
  holdingRules,
  noteIssue,
  startBlockers,
  type StopDraft,
  stopBodyOf,
  stopIssues,
} from "@/lib/experiment-transitions";
import { holdingEnvironments, parsePercent, percentText } from "@/lib/experiments";
import { ifMatch } from "@/lib/http";
import {
  auditQueryKey,
  environmentsQuery,
  experimentQuery,
  experimentsQueryKey,
  flagQuery,
  flagsQueryKey,
} from "@/lib/queries";

/** A write of one experiment under the version the page shows. */
type ExperimentWrite =
  | { action: "start" }
  | { action: "grow"; allocation: number }
  | { action: "stop"; body: ExperimentStop }
  | { action: "note"; note: string }
  | { action: "archive" }
  | { action: "salts" }
  | { action: "delete" };

/**
 * The change request that proposes a write refused because an
 * environment holding the experiment is protected, the same transition
 * with the same decision or allocation; the other writes are not guarded.
 */
function proposalOf(experiment: string, write: ExperimentWrite): Proposal | undefined {
  switch (write.action) {
    case "start":
      return { kind: "experiment", experiment, proposed: { action: "start" } };
    case "grow":
      return {
        kind: "experiment",
        experiment,
        proposed: { action: "set_traffic_allocation", traffic_allocation: write.allocation },
      };
    case "stop":
      return {
        kind: "experiment",
        experiment,
        proposed: { action: "stop", decision: write.body },
      };
    default:
      return undefined;
  }
}

/**
 * Sends one write of an experiment under the version the page shows and
 * hands the experiment it answers to the page. Starting, growing and
 * stopping change the rulesets of the environments holding it, and a stop
 * rewrites their configurations, so the flag is read again. A refusal for
 * a newer version reads that version, so that confirming again is based
 * on it.
 */
function useExperimentWrite(
  project: string,
  experiment: Experiment,
  onChanged: (saved: Experiment) => void,
) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { i18n, t } = useLingui();
  const key = experiment.key;
  const detailKey = experimentQuery(project, key).queryKey;

  return useMutation({
    mutationFn: async (write: ExperimentWrite) => {
      const options = {
        path: { project, experiment: key },
        headers: ifMatch(experiment.version),
      };
      switch (write.action) {
        case "start":
          return unwrap(startExperiment(options));
        case "grow":
          return unwrap(
            updateExperiment({ ...options, body: { traffic_allocation: write.allocation } }),
          );
        case "stop":
          return unwrap(stopExperiment({ ...options, body: write.body }));
        case "note":
          return unwrap(setExperimentDecisionNote({ ...options, body: { note: write.note } }));
        case "archive":
          return unwrap(archiveExperiment(options));
        case "salts":
          return unwrap(regenerateExperimentSalts(options));
        case "delete":
          await unwrap(deleteExperiment(options));
          return undefined;
      }
    },
    meta: { toast: false },
    onSuccess: async (saved, write) => {
      const deleted = write.action === "delete" || saved === undefined;
      void queryClient.invalidateQueries({
        queryKey: experimentsQueryKey(project),
        // The page still shows a deleted experiment until it navigates away;
        // reading it again would only meet a 404 and flash the not-found state.
        predicate: (query) =>
          !deleted || !detailKey.every((part, index) => query.queryKey[index] === part),
      });
      void queryClient.invalidateQueries({ queryKey: flagsQueryKey(project) });
      void queryClient.invalidateQueries({ queryKey: auditQueryKey });
      if (deleted) {
        toast.success(t`The experiment ${key} is deleted.`);
        await navigate({ to: "/projects/$project/experiments", params: { project } });
        queryClient.removeQueries({ queryKey: detailKey });
        return;
      }
      queryClient.setQueryData(detailKey, saved);
      onChanged(saved);
      toast.success(doneMessage(i18n, key, write.action));
    },
    onError: async (error) => {
      if (!(error instanceof ApiError) || error.code !== "version_mismatch") return;
      const current = await queryClient
        .fetchQuery({ ...experimentQuery(project, key), staleTime: 0 })
        .catch(() => undefined);
      if (current) onChanged(current);
    },
  });
}

function doneMessage(
  i18n: I18n,
  key: string,
  action: Exclude<ExperimentWrite["action"], "delete">,
): string {
  switch (action) {
    case "start":
      return i18n._(msg`The experiment ${key} is running.`);
    case "grow":
      return i18n._(msg`The traffic allocation of ${key} grew.`);
    case "stop":
      return i18n._(msg`The experiment ${key} is stopped.`);
    case "note":
      return i18n._(msg`The decision note is saved.`);
    case "archive":
      return i18n._(msg`The experiment ${key} is archived.`);
    case "salts":
      return i18n._(msg`New salts are drawn for ${key}.`);
  }
}

/** A refusal of an experiment's write, explained in the dialog that sent it. */
function ExperimentRefusal({ refusal }: { refusal: unknown }) {
  const { i18n } = useLingui();
  if (!(refusal instanceof ApiError)) return null;
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
    >
      <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      {experimentRefusalMessage(i18n, refusal)}
    </p>
  );
}

/** Names environments by their keys, with the names the project gives them once read. */
function useEnvironmentNames(project: string): (key: string) => string {
  const environments = useQuery(environmentsQuery(project));
  return (key) => environments.data?.find((environment) => environment.key === key)?.name ?? key;
}

export type ExperimentTransitionsProps = {
  project: string;
  /** The experiment as the page shows it; every write names its version. */
  experiment: Experiment;
  /** The unit types the project declares, which a start needs. */
  unitTypes: readonly { key: string }[];
  /**
   * Whether the form holds unsaved edits: transitions wait until they are
   * saved or discarded, since a transition answers a new version the
   * edits were not made on.
   */
  editing: boolean;
  /** Takes the experiment a transition answered, or the newer one it met. */
  onChanged: (saved: Experiment) => void;
  /**
   * The transition whose dialog is open, for a page whose other places
   * open the same dialogs, such as a Grow button by the traffic allocation
   * or the danger zone's rows; the header keeps it to itself otherwise.
   */
  asking?: ExperimentAction | undefined;
  onAskingChange?: (action: ExperimentAction | undefined) => void;
};

/**
 * The header's transitions of an experiment, those its status allows,
 * the primary one last, each confirming what it changes in which environments: start, grow the
 * allocation, stop with a decision, archive, clone, delete a draft.
 */
export function ExperimentTransitions({
  project,
  experiment,
  unitTypes,
  editing,
  onChanged,
  ...controlled
}: ExperimentTransitionsProps) {
  const { t } = useLingui();
  const [own, setOwn] = useState<ExperimentAction>();
  const asking = controlled.onAskingChange ? controlled.asking : own;
  const setAsking = controlled.onAskingChange ?? setOwn;
  const write = useExperimentWrite(project, experiment, onChanged);
  const flag = useQuery(flagQuery(project, experiment.flag));
  const environments = useQuery(environmentsQuery(project));
  const environmentName = useEnvironmentNames(project);
  const actions = experimentActions(experiment.status);
  const key = experiment.key;

  const ask = (action: ExperimentAction) => {
    write.reset();
    setAsking(action);
  };
  const dialog = (action: ExperimentAction) => ({
    open: asking === action,
    onOpenChange: (open: boolean) => !open && setAsking(undefined),
  });
  const close = () => setAsking(undefined);
  const [proposing, setProposing] = useState<Proposal>();
  const send = (next: ExperimentWrite) =>
    write.mutate(next, {
      onSuccess: close,
      // A protected environment holding the experiment refuses the
      // transition; the member proposes it as it was filled in instead.
      onError: (error) => {
        const proposal =
          error instanceof ApiError && error.code === "change_request_required"
            ? proposalOf(key, next)
            : undefined;
        if (proposal === undefined) return;
        write.reset();
        close();
        setProposing(proposal);
      },
    });
  const holding = flag.data ? holdingEnvironments(flag.data, key) : undefined;
  const holders = holding?.map(environmentName);
  // The protected environments a stop rewrites a rule in: the stop is
  // proposed for review there rather than written.
  const guarded = (holding ?? []).filter(
    (environment) =>
      environments.data?.find((candidate) => candidate.key === environment)?.protected,
  );
  const flagFailure: FlagFailure | undefined = flag.isError
    ? { error: flag.error, retry: () => void flag.refetch() }
    : undefined;

  // Whether the caller may write the experiment, and delete a draft.
  const mayEdit = useCan("experiment.edit");
  const editReason = useMissingPermissionReason("experiment.edit");
  const mayDelete = useCan("experiment.delete");
  const deleteReason = useMissingPermissionReason("experiment.delete");

  // The header's one filled button is the next step of the lifecycle: a
  // draft starts, a running experiment stops, a stopped one is archived.
  // The other transitions wait in the "more" menu.
  const next: ExperimentAction | undefined =
    experiment.status === "draft"
      ? "start"
      : experiment.status === "running"
        ? "stop"
        : experiment.status === "stopped"
          ? "archive"
          : undefined;
  const primaryLabels = {
    start: <Trans>Start</Trans>,
    stop: <Trans>Stop</Trans>,
    archive: <Trans>Archive</Trans>,
  } as const;
  const primary =
    next !== undefined && actions.has(next) ? (
      <Can key={next} permission="experiment.edit" whenMissing="disable">
        <Button disabled={editing} onClick={() => ask(next)}>
          {primaryLabels[next as keyof typeof primaryLabels]}
        </Button>
      </Can>
    ) : null;

  const item = (name: ExperimentAction, label: ReactNode, destructive = false) => {
    if (!actions.has(name) || name === next) return null;
    const may = name === "delete" ? mayDelete : mayEdit;
    const reason = name === "delete" ? deleteReason : editReason;
    const blocked = !may || (editing && name !== "clone");
    return (
      // A refused item is marked disabled rather than made disabled: a
      // disabled menu item is skipped by the keyboard and takes no pointer,
      // so its reason could be neither reached nor hovered.
      <DropdownMenuItem
        key={name}
        aria-disabled={blocked ? true : undefined}
        title={may ? undefined : reason}
        className={cn(
          destructive && "text-destructive focus:text-destructive",
          blocked && "opacity-50",
        )}
        onSelect={(event) => {
          if (blocked) {
            event.preventDefault();
            return;
          }
          ask(name);
        }}
      >
        {label}
      </DropdownMenuItem>
    );
  };
  const items = [
    item("grow", <Trans>Grow traffic allocation</Trans>),
    item("clone", <Trans>Clone</Trans>),
    item("archive", <Trans>Archive</Trans>),
    item("delete", <Trans>Delete</Trans>, true),
  ].filter((entry) => entry !== null);

  return (
    <>
      {primary}
      {items.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label={t`More actions`}>
              <EllipsisIcon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">{items}</DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      <Dialog {...dialog("start")} title={t`Start ${key}`}>
        {asking === "start" ? (
          <StartConfirmation
            experiment={experiment}
            flag={flag.data}
            unitTypes={unitTypes}
            holders={holders}
            flagFailure={flagFailure}
            pending={write.isPending}
            refusal={write.error}
            onCancel={close}
            onStart={() => send({ action: "start" })}
          />
        ) : null}
      </Dialog>
      <Dialog {...dialog("grow")} title={t`Grow the traffic allocation of ${key}`}>
        {asking === "grow" ? (
          <GrowForm
            experiment={experiment}
            holders={holders}
            flagFailure={flagFailure}
            pending={write.isPending}
            refusal={write.error}
            onCancel={close}
            onGrow={(allocation) => send({ action: "grow", allocation })}
          />
        ) : null}
      </Dialog>
      <StopDialog
        {...dialog("stop")}
        experiment={experiment}
        flag={flag.data}
        flagFailure={flagFailure}
        environmentName={environmentName}
        guarded={guarded.map(environmentName)}
        pending={write.isPending}
        refusal={write.error}
        onStop={(body) => send({ action: "stop", body })}
      />
      <ConfirmDialog
        {...dialog("archive")}
        title={t`Archive ${key}`}
        confirmLabel={<Trans>Archive experiment</Trans>}
        pending={write.isPending}
        refusal={write.error}
        refusalMessage={experimentRefusalMessage}
        onConfirm={() => send({ action: "archive" })}
      >
        <p>
          {experiment.status === "draft" ? (
            <Trans>
              The draft never starts and nothing about it changes any more; no ruleset changes. It
              is listed in the Archived view, and can still be cloned.
            </Trans>
          ) : (
            <Trans>
              Nothing about the experiment changes any more, its decision note included; no ruleset
              changes. It is listed in the Archived view, and can still be cloned.
            </Trans>
          )}
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        {...dialog("delete")}
        title={t`Delete ${key}`}
        confirmLabel={<Trans>Delete experiment</Trans>}
        destructive
        pending={write.isPending}
        refusal={write.error}
        refusalMessage={experimentRefusalMessage}
        onConfirm={() => send({ action: "delete" })}
      >
        <p>
          <Trans>The draft is deleted. This cannot be taken back; its audit entries stay.</Trans>
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        {...dialog("salts")}
        title={t`Regenerate the salts of ${key}?`}
        confirmLabel={<Trans>Regenerate salts</Trans>}
        destructive
        pending={write.isPending}
        refusal={write.error}
        refusalMessage={experimentRefusalMessage}
        onConfirm={() => send({ action: "salts" })}
      >
        <p>
          <Trans>
            A new inclusion salt and a new variation salt are drawn, so every unit is bucketed
            afresh once the experiment starts. Analyses that recompute buckets from the old salts
            stop matching. Only a draft has its salts regenerated.
          </Trans>
        </p>
      </ConfirmDialog>
      <CloneDialog {...dialog("clone")} project={project} experiment={experiment} />
      <ProposeDialog
        project={project}
        proposal={proposing}
        onOpenChange={(open) => !open && setProposing(undefined)}
        // The transition is not written, so nothing is left to discard.
        onProposed={() => setProposing(undefined)}
      >
        <p className="text-sm text-muted-foreground">
          <Trans>
            An environment holding {key} is protected, so it cannot be changed directly. Propose the
            same change for review instead.
          </Trans>
        </p>
        <ul aria-label={t`Environments changed`} className="list-disc pl-5 text-sm">
          {(holders ?? []).map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </ProposeDialog>
    </>
  );
}

/**
 * A failed read of the experiment's flag: which environments hold the
 * experiment and which rules serve it are unknown until it is read again.
 */
type FlagFailure = { error: unknown; retry: () => void };

/** The environments a write changes the rulesets of, or a warning that it changes none. */
function HolderList({
  holders,
  flagFailure,
  some,
  none,
}: {
  holders: readonly string[] | undefined;
  flagFailure: FlagFailure | undefined;
  some: ReactNode;
  none: ReactNode;
}) {
  const { t } = useLingui();
  if (holders === undefined && flagFailure) {
    return <QueryError error={flagFailure.error} onRetry={flagFailure.retry} />;
  }
  if (holders === undefined) {
    return (
      <p>
        <Trans>Reading which environments hold it…</Trans>
      </p>
    );
  }
  if (holders.length === 0) {
    return (
      <p className="flex items-start gap-2">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        {none}
      </p>
    );
  }
  return (
    <>
      <p>{some}</p>
      <ul aria-label={t`Environments changed`} className="list-disc pl-5 text-foreground">
        {holders.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </>
  );
}

function StartConfirmation({
  experiment,
  flag,
  unitTypes,
  holders,
  flagFailure,
  pending,
  refusal,
  onCancel,
  onStart,
}: {
  experiment: Experiment;
  flag: Flag | undefined;
  unitTypes: readonly { key: string }[];
  holders: readonly string[] | undefined;
  flagFailure: FlagFailure | undefined;
  pending: boolean;
  refusal: unknown;
  onCancel: () => void;
  onStart: () => void;
}) {
  const { i18n, t } = useLingui();
  const blockers = flag ? startBlockers(i18n, experiment, { flag, unitTypes }) : [];
  return (
    <>
      <div className="flex flex-col gap-2 text-sm text-muted-foreground">
        {blockers.length > 0 ? (
          <>
            <p className="text-foreground">
              <Trans>It cannot start until these are fixed:</Trans>
            </p>
            <ul aria-label={t`Missing to start`} className="list-disc pl-5 text-foreground">
              {blockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          </>
        ) : null}
        <HolderList
          holders={holders}
          flagFailure={flagFailure}
          some={
            <Trans>
              Starting puts it into the ruleset of each of these environments at once, and its flag,
              unit type and weights stay as they are while it runs:
            </Trans>
          }
          none={
            <Trans>
              No rule serves it yet: it starts, but no SDK receives it until a rule of its flag
              serves it in an environment.
            </Trans>
          }
        />
      </div>
      <ExperimentRefusal refusal={refusal} />
      <DialogActions>
        <Button variant="outline" onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Button disabled={pending || flag === undefined || blockers.length > 0} onClick={onStart}>
          <Trans>Start experiment</Trans>
        </Button>
      </DialogActions>
    </>
  );
}

function GrowForm({
  experiment,
  holders,
  flagFailure,
  pending,
  refusal,
  onCancel,
  onGrow,
}: {
  experiment: Experiment;
  holders: readonly string[] | undefined;
  flagFailure: FlagFailure | undefined;
  pending: boolean;
  refusal: unknown;
  onCancel: () => void;
  onGrow: (allocation: number) => void;
}) {
  const { i18n } = useLingui();
  const [text, setText] = useState("");
  const [checked, setChecked] = useState(false);
  const issue = growIssue(i18n, text, experiment.traffic_allocation);
  const current = percentText(i18n, experiment.traffic_allocation);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    const points = parsePercent(text);
    if (issue === undefined && points !== undefined) onGrow(points);
  };

  return (
    <DialogForm
      dirty={text.trim() !== ""}
      onSubmit={submit}
      onCancel={onCancel}
      submitLabel={<Trans>Grow traffic allocation</Trans>}
      pending={pending}
    >
      <Field
        label={<Trans>New traffic allocation (%)</Trans>}
        hint={
          <Trans>Now {current} %; it only grows: every unit included so far stays included</Trans>
        }
        error={checked ? issue : undefined}
        className="w-64"
      >
        <Input inputMode="decimal" value={text} onChange={(event) => setText(event.target.value)} />
      </Field>
      <div className="flex flex-col gap-2 text-sm text-muted-foreground">
        <HolderList
          holders={holders}
          flagFailure={flagFailure}
          some={<Trans>The ruleset of each of these environments changes at once:</Trans>}
          none={<Trans>No rule serves it: no ruleset changes.</Trans>}
        />
      </div>
      <ExperimentRefusal refusal={refusal} />
    </DialogForm>
  );
}

export type StopDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  experiment: Experiment;
  /** The experiment's flag with its configurations, once read: its rules are what a stop rewrites. */
  flag: Flag | undefined;
  /** Set when the flag could not be read, so the rules a stop rewrites are unknown. */
  flagFailure?: FlagFailure;
  environmentName: (key: string) => string;
  /** The names of the protected environments holding it, where the stop is proposed for review. */
  guarded?: readonly string[];
  pending: boolean;
  refusal: unknown;
  onStop: (body: ExperimentStop) => void;
};

/**
 * Stopping a running experiment with a decision: a winner, whose
 * variation each rule serving the experiment serves from then on, its id
 * and conditions kept, or the removal of those rules. Each rule it
 * rewrites is listed with what becomes of it.
 */
export function StopDialog({ open, onOpenChange, experiment, ...rest }: StopDialogProps) {
  const { t } = useLingui();
  const key = experiment.key;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Stop ${key}`}>
      {open ? (
        <StopForm experiment={experiment} onCancel={() => onOpenChange(false)} {...rest} />
      ) : null}
    </Dialog>
  );
}

function StopForm({
  experiment,
  flag,
  flagFailure,
  environmentName,
  guarded = [],
  pending,
  refusal,
  onStop,
  onCancel,
}: Omit<StopDialogProps, "open" | "onOpenChange"> & { onCancel: () => void }) {
  const { i18n, t } = useLingui();
  const name = useId();
  const [draft, setDraft] = useState<StopDraft>({ outcome: "winner", winner: "", note: "" });
  const [checked, setChecked] = useState(false);
  const issues = stopIssues(i18n, draft);
  const variationName = (variation: string) => {
    const known = flag?.variations.find(({ key }) => key === variation)?.name;
    return known && known !== variation ? `${known} (${variation})` : variation;
  };
  const rules = flag ? holdingRules(flag, experiment.key) : undefined;
  const guardedNames = guarded.join(", ");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (Object.keys(issues).length === 0) onStop(stopBodyOf(draft));
  };

  return (
    <DialogForm
      dirty={draft.outcome !== "winner" || draft.winner !== "" || draft.note.trim() !== ""}
      onSubmit={submit}
      onCancel={onCancel}
      submitLabel={<Trans>Stop experiment</Trans>}
      pending={pending}
    >
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-2 text-sm font-medium">
          <Trans>Decision</Trans>
        </legend>
        {(
          [
            ["winner", t`Ship a winner: its rules serve the winning variation`],
            ["removed", t`Remove: its rules are deleted, the flag's other rules decide`],
          ] as const
        ).map(([outcome, label]) => (
          <label key={outcome} className="flex items-center gap-2">
            <input
              type="radio"
              name={name}
              value={outcome}
              checked={draft.outcome === outcome}
              onChange={() => setDraft({ ...draft, outcome })}
              className="size-4 accent-primary"
            />
            {label}
          </label>
        ))}
      </fieldset>
      {draft.outcome === "winner" ? (
        <Field
          label={<Trans>Winning variation</Trans>}
          error={checked ? issues.winner : undefined}
          className="w-72"
        >
          <Select
            value={draft.winner}
            onValueChange={(winner) => setDraft({ ...draft, winner })}
            placeholder={<Trans>Choose a variation</Trans>}
          >
            {experiment.variations.map(({ variation }) => (
              <SelectItem key={variation} value={variation}>
                {variationName(variation)}
              </SelectItem>
            ))}
          </Select>
        </Field>
      ) : null}
      <Field
        label={<Trans>Note</Trans>}
        hint={
          <Trans>Why, for whoever reads the decision later; optional, editable while stopped</Trans>
        }
        error={checked ? issues.note : undefined}
      >
        <Textarea
          rows={3}
          value={draft.note}
          onChange={(event) => setDraft({ ...draft, note: event.target.value })}
        />
      </Field>
      <div className="flex flex-col gap-2 text-sm text-muted-foreground">
        {rules === undefined && flagFailure ? (
          <QueryError error={flagFailure.error} onRetry={flagFailure.retry} />
        ) : rules === undefined ? (
          <p>
            <Trans>Reading which rules serve it…</Trans>
          </p>
        ) : rules.length === 0 ? (
          <p>
            <Trans>No rule serves it: no configuration or ruleset changes.</Trans>
          </p>
        ) : (
          <>
            <p>
              <Trans>
                Each of these rules is rewritten, and its environment's ruleset changes:
              </Trans>
            </p>
            <ul aria-label={t`Rules rewritten`} className="list-disc pl-5 text-foreground">
              {rules.map((rule) => (
                <li key={`${rule.environment}/${rule.id}`}>
                  <RuleRewrite
                    rule={rule}
                    environment={environmentName(rule.environment)}
                    winner={
                      draft.outcome === "winner" && draft.winner !== ""
                        ? variationName(draft.winner)
                        : undefined
                    }
                    removed={draft.outcome === "removed"}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {guarded.length > 0 ? (
        <Banner tone="warning" title={t`Protected: ${guardedNames}`}>
          <Trans>
            Stopping is proposed as a change request, and takes effect once it is approved and
            applied.
          </Trans>
        </Banner>
      ) : null}
      <ExperimentRefusal refusal={refusal} />
    </DialogForm>
  );
}

function RuleRewrite({
  rule,
  environment,
  winner,
  removed,
}: {
  rule: HoldingRule;
  environment: string;
  winner: string | undefined;
  removed: boolean;
}) {
  const position = rule.position;
  const description = rule.description;
  const which = description ? (
    <Trans>
      {environment}, rule {position} “{description}”
    </Trans>
  ) : (
    <Trans>
      {environment}, rule {position}
    </Trans>
  );
  return (
    <>
      {which}:{" "}
      {removed ? (
        <Trans>deleted</Trans>
      ) : winner ? (
        <Trans>serves {winner}, its conditions kept</Trans>
      ) : (
        <Trans>serves the winner, its conditions kept</Trans>
      )}
    </>
  );
}

function CloneDialog({
  open,
  onOpenChange,
  project,
  experiment,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: string;
  experiment: Experiment;
}) {
  const { t } = useLingui();
  const key = experiment.key;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Clone ${key}`}>
      {open ? (
        <CloneForm project={project} experiment={experiment} onDone={() => onOpenChange(false)} />
      ) : null}
    </Dialog>
  );
}

function CloneForm({
  project,
  experiment,
  onDone,
}: {
  project: string;
  experiment: Experiment;
  onDone: () => void;
}) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [draft, setDraft] = useState({ key: "", name: "" });
  const [checked, setChecked] = useState(false);
  const issues = cloneIssues(i18n, draft, experiment.key);
  const sourceName = experiment.name;

  const clone = useMutation({
    mutationFn: () =>
      unwrap(
        cloneExperiment({
          path: { project, experiment: experiment.key },
          body: {
            key: draft.key.trim(),
            ...(draft.name.trim() === "" ? {} : { name: draft.name.trim() }),
          },
        }),
      ),
    meta: { toast: false },
    onSuccess: async (created) => {
      const key = created.key;
      queryClient.setQueryData(experimentQuery(project, key).queryKey, created);
      void queryClient.invalidateQueries({ queryKey: experimentsQueryKey(project) });
      void queryClient.invalidateQueries({ queryKey: auditQueryKey });
      toast.success(t`The draft ${key} is created.`);
      onDone();
      await navigate({
        to: "/projects/$project/experiments/$experiment/overview",
        params: { project, experiment: key },
      });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (Object.keys(issues).length === 0) clone.mutate();
  };

  return (
    <DialogForm
      dirty={draft.key.trim() !== "" || draft.name.trim() !== ""}
      onSubmit={submit}
      onCancel={onDone}
      submitLabel={<Trans>Clone experiment</Trans>}
      pending={clone.isPending}
      refusal={
        clone.error instanceof ApiError && clone.error.violations.length > 0
          ? undefined
          : clone.error
      }
    >
      <p className="text-sm text-muted-foreground">
        <Trans>
          A new draft with everything but its salts, decision and owner: new salts, so no unit keeps
          the assignment it had; you own it. Its rules are not copied.
        </Trans>
      </p>
      <Field
        label={<Trans>Key</Trans>}
        error={checked ? issues.key : undefined}
        refusal={clone.error}
        pointer="/key"
      >
        <Input
          autoComplete="off"
          value={draft.key}
          onChange={(event) => setDraft({ ...draft, key: event.target.value })}
        />
      </Field>
      <Field
        label={<Trans>Name</Trans>}
        hint={<Trans>Left empty, it keeps “{sourceName}”</Trans>}
        error={checked ? issues.name : undefined}
        refusal={clone.error}
        pointer="/name"
      >
        <Input
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </Field>
    </DialogForm>
  );
}

export type ExperimentStatusCardProps = {
  project: string;
  experiment: Experiment;
  editing: boolean;
  onChanged: (saved: Experiment) => void;
  /** Who started it, as the audit log names them, once read. */
  startedBy?: string;
  /** Whether it runs past its expected end. */
  overdue?: boolean;
};

/**
 * Where an experiment is in its life and what it tests: its hypothesis,
 * when and by whom it started, its expected end, its unit type and flag,
 * and once stopped the decision with its note, editable while it stays
 * stopped. Its salts are on the Settings tab.
 */
export function ExperimentStatusCard({
  project,
  experiment,
  editing,
  onChanged,
  startedBy,
  overdue = false,
}: ExperimentStatusCardProps) {
  const { i18n, t } = useLingui();
  const [noting, setNoting] = useState(false);
  const write = useExperimentWrite(project, experiment, onChanged);
  const at = (value: string | null) => (value ? formatDateTime(i18n, value) : undefined);
  const decision = experiment.decision;
  const winner = decision?.winner_variation;
  const started = at(experiment.started_at);
  const flag = experiment.flag;

  return (
    <Card aria-labelledby="experiment-status">
      <CardHeader
        titleId="experiment-status"
        title={<Trans>Status</Trans>}
        actions={<ExperimentStatusBadge status={experiment.status} />}
      />
      <CardContent>
        {experiment.started_at === null ? (
          <p className="text-sm text-muted-foreground">
            <Trans>It has not started: nothing about it is served yet.</Trans>
          </p>
        ) : null}
        <KeyValue>
          <KeyValueItem term={<Trans>Hypothesis</Trans>}>
            {experiment.hypothesis ? (
              <span className="whitespace-pre-wrap">{experiment.hypothesis}</span>
            ) : (
              <span className="text-muted-foreground">
                <Trans>None yet</Trans>
              </span>
            )}
          </KeyValueItem>
          {started ? (
            <KeyValueItem term={<Trans>Started</Trans>}>
              {startedBy ? (
                <Trans>
                  {started} by {startedBy}
                </Trans>
              ) : (
                started
              )}
            </KeyValueItem>
          ) : null}
          {experiment.expected_end_at ? (
            <KeyValueItem term={<Trans>Expected end</Trans>}>
              <span className="flex flex-wrap items-center gap-2">
                {formatDay(i18n, experiment.expected_end_at)}
                {overdue ? (
                  <Badge variant="muted">
                    <Trans>Overdue</Trans>
                  </Badge>
                ) : null}
              </span>
            </KeyValueItem>
          ) : null}
          {experiment.stopped_at ? (
            <KeyValueItem term={<Trans>Stopped</Trans>}>{at(experiment.stopped_at)}</KeyValueItem>
          ) : null}
          {experiment.archived_at ? (
            <KeyValueItem term={<Trans>Archived</Trans>}>{at(experiment.archived_at)}</KeyValueItem>
          ) : null}
          <KeyValueItem term={<Trans>Unit type</Trans>}>{experiment.unit_type}</KeyValueItem>
          <KeyValueItem term={<Trans>Flag</Trans>}>
            <Link
              to="/projects/$project/flags/$flag"
              params={{ project, flag }}
              className="font-mono text-[12.5px] hover:underline"
            >
              {flag}
            </Link>
          </KeyValueItem>
          {decision ? (
            <KeyValueItem term={<Trans>Decision</Trans>}>
              <span className="flex flex-col items-start gap-1">
                <span>
                  {decision.outcome === "winner" && winner ? (
                    <Trans>Shipped {winner}: its rules serve it.</Trans>
                  ) : (
                    <Trans>Removed: its rules were deleted.</Trans>
                  )}
                </span>
                {decision.note ? (
                  <span className="whitespace-pre-wrap">{decision.note}</span>
                ) : (
                  <span className="text-muted-foreground">
                    <Trans>No note.</Trans>
                  </span>
                )}
                {experiment.status === "stopped" ? (
                  <Can permission="experiment.edit" whenMissing="disable">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={editing}
                      onClick={() => {
                        write.reset();
                        setNoting(true);
                      }}
                    >
                      <Trans>Edit note</Trans>
                    </Button>
                  </Can>
                ) : null}
              </span>
            </KeyValueItem>
          ) : null}
        </KeyValue>
      </CardContent>
      <Dialog open={noting} onOpenChange={setNoting} title={t`Decision note`}>
        {noting ? (
          <NoteForm
            note={decision?.note ?? ""}
            pending={write.isPending}
            refusal={write.error}
            onCancel={() => setNoting(false)}
            onSave={(note) =>
              write.mutate({ action: "note", note }, { onSuccess: () => setNoting(false) })
            }
          />
        ) : null}
      </Dialog>
    </Card>
  );
}

function NoteForm({
  note,
  pending,
  refusal,
  onCancel,
  onSave,
}: {
  note: string;
  pending: boolean;
  refusal: unknown;
  onCancel: () => void;
  onSave: (note: string) => void;
}) {
  const { i18n } = useLingui();
  const [text, setText] = useState(note);
  const issue = noteIssue(i18n, text);
  return (
    <DialogForm
      dirty={text.trim() !== note.trim()}
      onSubmit={(event) => {
        event.preventDefault();
        if (issue === undefined) onSave(text.trim());
      }}
      onCancel={onCancel}
      submitLabel={<Trans>Save note</Trans>}
      pending={pending}
    >
      <Field label={<Trans>Note</Trans>} hint={<Trans>Empty clears it</Trans>} error={issue}>
        <Textarea rows={4} value={text} onChange={(event) => setText(event.target.value)} />
      </Field>
      <ExperimentRefusal refusal={refusal} />
    </DialogForm>
  );
}
