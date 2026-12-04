import {
  type Attribute,
  type AuditEntry,
  type Environment,
  type Experiment,
  type Flag,
  type FlagConfiguration,
  type FlagListItem,
  getFlagConfiguration,
  putFlagConfiguration,
  regenerateRolloutSalt,
  type Segment,
  type UnitType,
  type Violation,
} from "@flagnetic/api";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleAlertIcon, OctagonXIcon, Undo2Icon } from "lucide-react";
import { type ReactNode, useId, useMemo, useState } from "react";
import { toast } from "sonner";

import { useNewerVersionNotice } from "@/lib/change-stream";
import { Can } from "@/components/can";
import { CompareEnvironments } from "@/components/compare-environments";
import { ConflictBanner } from "@/components/conflict-banner";
import { CopyTargetingDialog } from "@/components/copy-targeting-dialog";
import { EditingBar } from "@/components/editing-bar";
import { KillSwitchDialog } from "@/components/kill-switch-dialog";
import { OverridesCard } from "@/components/overrides-card";
import { PrerequisitesSection } from "@/components/prerequisites-section";
import { type Proposal, ProposeDialog } from "@/components/propose-dialog";
import { RuleEditor } from "@/components/rule-editor";
import { ConfigurationDiff } from "@/components/structural-diff-view";
import { ScopedTitle } from "@/components/targeting-parts";
import { TesterSheet } from "@/components/tester-sheet";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { PickedEnvironment } from "@/components/ui/environment-picker";
import { Field } from "@/components/ui/field";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { UnsavedChangesBar } from "@/components/ui/unsaved-changes-bar";
import { attributeOptions, type AttributeTypes } from "@/lib/conditions";
import {
  arrive,
  changeCount,
  configurationDraft,
  type ConfigurationDraft,
  configurationPutOf,
  copiedDraft,
  type EditorState,
  isDraftDirty,
  newPrerequisite,
  overrideDraft,
  placeRefusal,
  prerequisiteIssues,
  reapply,
  removedOverrides,
  removedPrerequisites,
  removedRules,
} from "@/lib/configuration-draft";
import { ApiError, unwrap } from "@/lib/errors";
import {
  configurationActions,
  configurationViolationMessage,
  entryOfVersion,
  onlyViewChanged,
} from "@/lib/flag-detail";
import { ifMatch } from "@/lib/http";
import { problemMessage } from "@/lib/problem-messages";
import { flagEntriesQuery } from "@/lib/queries";
import { type RuleDraft, ruleDrafts, ruleIssues, withRule } from "@/lib/rule-editor";
import { diffConfigurations, fingerprint } from "@/lib/structural-diff";
import { useConfigurationAnswer } from "@/lib/use-configuration-answer";

/** What the project declares that a configuration names. */
export type Declarations = {
  attributes: readonly Attribute[];
  unitTypes: readonly UnitType[];
  segments: readonly Segment[];
  /** The project's flags that are not archived. */
  flags: readonly FlagListItem[];
  /** The experiments comparing this flag's variations, archived ones included. */
  experiments: readonly Experiment[];
};

export type ConfigurationEditorProps = {
  project: string;
  flag: Flag;
  /** The configuration as the server last answered it. */
  configuration: FlagConfiguration;
  environment: Environment;
  /** The project's environments, in their order. */
  projectEnvironments: readonly Environment[];
  /** The environments the flag has a configuration in, in the project's order. */
  environments: readonly PickedEnvironment[];
  declarations: Declarations;
  /** A member's name by identifier, for who last wrote each override. */
  nameOf: (member: string) => string;
  /** Moves to another environment's targeting, through the address. */
  onSwitch: (key: string) => void;
  /** What the page says above the cards: change requests waiting, why it cannot be edited. */
  notices?: ReactNode;
  /** Why the configuration cannot be edited here, when it cannot. */
  readOnly?: string;
  /** Whether the flag is archived, which also keeps the kill switch away. */
  frozen?: boolean;
  /**
   * Whether the draft is proposed as a change request instead of saved,
   * as it is in a protected environment.
   */
  proposes?: boolean;
  /** The tester sheet, open or not. */
  tester: { open: boolean; onOpenChange: (open: boolean) => void };
};

/** A save met a newer version: the version the draft was based on, the newer one, and who saved it. */
type Conflict = {
  from: FlagConfiguration;
  fresh: FlagConfiguration;
  entry: AuditEntry | undefined;
};

/** A refusal of a save, by where the editor shows each of its violations. */
type Refusal = { at: Map<string, string>; rest: string[] };

/**
 * A flag's targeting in one environment as a draft, under a bar pinned
 * at the top that names the environment edited, and laid out in the order
 * evaluation reads it: whether it is on, the off and fallthrough
 * variations, the prerequisites, the overrides and the rules. The whole
 * configuration is the draft, so one Save, or one proposal in a protected
 * environment, carries every change. The draft remembers the version it
 * is based on; Save replaces the configuration under that version, and a
 * save that meets a newer one shows who saved it and what they changed,
 * and reapplies the draft onto it or discards it. A save refused because
 * the environment became protected offers the proposal instead. Leaving
 * with unsaved changes asks first, offering to save or propose and go on.
 */
export function ConfigurationEditor({
  project,
  flag,
  configuration,
  environment,
  projectEnvironments,
  environments,
  declarations,
  nameOf,
  onSwitch,
  notices,
  readOnly,
  frozen = false,
  proposes = false,
  tester,
}: ConfigurationEditorProps) {
  const { i18n, t } = useLingui();
  const queryClient = useQueryClient();
  const servingHeading = useId();
  const onId = useId();
  const name = environment.name;
  const key = flag.key;

  const types: AttributeTypes = useMemo(
    () =>
      new Map([
        ...declarations.unitTypes.map((type) => [type.key, "string"] as const),
        ...declarations.attributes.map((attribute) => [attribute.key, attribute.type] as const),
      ]),
    [declarations.attributes, declarations.unitTypes],
  );
  const attributes = useMemo(
    () => attributeOptions(declarations.attributes, declarations.unitTypes),
    [declarations.attributes, declarations.unitTypes],
  );
  const otherFlags = useMemo(
    () =>
      new Map(
        declarations.flags
          .filter((other) => other.key !== flag.key && other.archived_at === null)
          .map((other) => [other.key, other.variations.map((variation) => variation.key)]),
      ),
    [declarations.flags, flag.key],
  );

  const [state, setState] = useState<EditorState>(() => ({
    base: configuration,
    draft: configurationDraft(configuration, types),
  }));
  // A configuration the server answered since, read again or written on
  // its own (on and off, an override), reaches the draft once, as
  // `arrive` says, while the page renders.
  const [seen, setSeen] = useState(configuration);
  if (seen !== configuration) {
    setSeen(configuration);
    setState(arrive(state, configuration, types));
  }
  const [checked, setChecked] = useState(false);
  const [refusal, setRefusal] = useState<Refusal>();
  const [conflict, setConflict] = useState<Conflict>();
  const [salting, setSalting] = useState<RuleDraft>();
  const [proposing, setProposing] = useState<Proposal>();
  // A proposal asked for by leaving the page: it goes on to where the
  // member was going once proposed, rather than opening the change request.
  const [leaving, setLeaving] = useState<{ done: (proposed: boolean) => void }>();
  const [killing, setKilling] = useState(false);
  const [copying, setCopying] = useState(false);
  const [comparing, setComparing] = useState(false);
  // The environment the draft's targeting was copied from, until it is saved or dropped.
  const [copied, setCopied] = useState<string>();
  const savedRules = useMemo(() => ruleDrafts(configuration.rules, types), [configuration, types]);

  const { draft } = state;
  const dirty = readOnly === undefined && isDraftDirty(state, types);
  const count = dirty ? changeCount(state, types) : 0;
  const changes = t`${plural(count, { one: "# change", other: "# changes" })}`;
  const setDraft = (change: (draft: ConfigurationDraft) => ConfigurationDraft) =>
    setState((current) => ({ ...current, draft: change(current.draft) }));

  const context = {
    types,
    segments: new Set(declarations.segments.map((segment) => segment.key)),
    flags: otherFlags,
    self: flag.key,
    variations: flag.variations.map((variation) => variation.key),
    unitTypes: new Set(declarations.unitTypes.map((type) => type.key)),
    saved: new Set(
      state.base.rules.flatMap((rule) =>
        rule.conditions.map((condition) => fingerprint(condition)),
      ),
    ),
  };
  const issues = new Map([
    ...ruleIssues(i18n, draft.rules, context),
    ...prerequisiteIssues(i18n, draft.prerequisites, context),
  ]);
  const errors = new Map<string, string>([
    ...(refusal?.at ?? new Map<string, string>()),
    ...(checked ? issues : new Map<string, string>()),
  ]);

  const answered = useConfigurationAnswer(project, flag.key);
  const placeViolations = (violations: readonly Violation[], sent: ConfigurationDraft) => {
    const placed = placeRefusal(violations, sent);
    setRefusal({
      at: new Map(
        [...placed.at].map(([key, violation]) => [
          key,
          configurationViolationMessage(i18n, violation),
        ]),
      ),
      rest: placed.rest.map((violation) => configurationViolationMessage(i18n, violation)),
    });
  };
  const proposalOf = (sent: EditorState): Proposal => ({
    kind: "flag_configuration",
    flag: flag.key,
    environment: configuration.environment,
    proposed: configurationPutOf(sent, types),
  });

  /**
   * Reads the newer version a write met, and who saved it, for the banner;
   * a failure to read it is explained where a refusal of Save is. Before
   * a proposal, which meets no version on its own, it reads whether there
   * is a newer one, and goes on with onCurrent when there is none.
   */
  const meetConflict = async (from: FlagConfiguration, onCurrent?: () => void) => {
    let fresh: FlagConfiguration;
    try {
      fresh = await unwrap(
        getFlagConfiguration({
          path: { project, flag: flag.key, environment: configuration.environment },
        }),
      );
    } catch (error) {
      const message =
        error instanceof ApiError
          ? problemMessage(i18n, error)
          : i18n._(msg`The request was refused.`);
      setRefusal({ at: new Map(), rest: [message] });
      return;
    }
    if (onCurrent && fresh.version === from.version) {
      onCurrent();
      return;
    }
    const entries = await queryClient
      .fetchQuery({
        ...flagEntriesQuery(project, flag.id, { environment: environment.id, limit: 20 }),
        staleTime: 0,
      })
      .catch(() => [] as AuditEntry[]);
    setConflict({ from, fresh, entry: entryOfVersion(entries, fresh.version) });
    answered(fresh);
  };

  const settle = (next: EditorState) => {
    setState(next);
    setChecked(false);
    setRefusal(undefined);
    setCopied(undefined);
  };

  const save = useMutation({
    mutationFn: ({ sent }: { sent: EditorState }) =>
      unwrap(
        putFlagConfiguration({
          path: { project, flag: flag.key, environment: configuration.environment },
          body: configurationPutOf(sent, types),
          headers: ifMatch(sent.base.version),
        }),
      ),
    meta: { toast: false },
    onSuccess: (saved) => {
      settle({ base: saved, draft: configurationDraft(saved, types) });
      answered(saved);
      toast.success(t`The configuration in ${name} is saved.`);
    },
    onError: async (error, { sent }) => {
      if (!(error instanceof ApiError)) return;
      if (error.code === "version_mismatch") {
        await meetConflict(sent.base);
        return;
      }
      // The environment was protected since the page was read: the same
      // draft can go for review instead.
      if (error.code === "change_request_required") {
        setRefusal({ at: new Map(), rest: [problemMessage(i18n, error)] });
        setProposing(proposalOf(sent));
        return;
      }
      if (error.violations.length > 0) {
        placeViolations(error.violations, sent.draft);
        return;
      }
      setRefusal({ at: new Map(), rest: [problemMessage(i18n, error)] });
    },
  });

  // Someone else saved this configuration while the draft has unsaved
  // edits: the banner shows at once, not at the refusal of Save. A change
  // to nothing the draft owns (on and off, an override) becomes its base
  // quietly, as `arrive` says, and a read that fails shows nothing: Save
  // meets the refusal itself.
  useNewerVersionNotice(
    { kind: "flag", key: flag.key, environment: configuration.environment },
    { dirty, version: state.base.version, saving: save.isPending },
    async (stillNewer) => {
      if (conflict) return;
      const from = state.base;
      let fresh: FlagConfiguration;
      try {
        fresh = await unwrap(
          getFlagConfiguration({
            path: { project, flag: flag.key, environment: configuration.environment },
          }),
        );
      } catch {
        return;
      }
      if (!stillNewer(fresh.version)) return;
      if (arrive(state, fresh, types).base === fresh) {
        answered(fresh);
        return;
      }
      const entries = await queryClient
        .fetchQuery({
          ...flagEntriesQuery(project, flag.id, { environment: environment.id, limit: 20 }),
          staleTime: 0,
        })
        .catch(() => [] as AuditEntry[]);
      if (!stillNewer(fresh.version)) return;
      setConflict({ from, fresh, entry: entryOfVersion(entries, fresh.version) });
      answered(fresh);
    },
  );

  const submit = () => {
    setChecked(true);
    setRefusal(undefined);
    if (issues.size > 0) return;
    setConflict(undefined);
    // A change request names no version, so a draft is proposed only
    // while it is based on the configuration as it is now: otherwise the
    // proposal would quietly undo what someone saved meanwhile.
    if (proposes) void meetConflict(state.base, () => setProposing(proposalOf(state)));
    else save.mutate({ sent: state });
  };

  /**
   * Saves or proposes on the way out of the page, answering whether it
   * did: a draft with mistakes, a refusal or a proposal not made keeps
   * the member on the page, where the reason shows.
   */
  const saveAndLeave = async (): Promise<boolean> => {
    setChecked(true);
    setRefusal(undefined);
    if (issues.size > 0) return false;
    setConflict(undefined);
    if (!proposes) {
      return save.mutateAsync({ sent: state }).then(
        () => true,
        () => false,
      );
    }
    let asked = false;
    const proposed = new Promise<boolean>((resolve) => {
      void meetConflict(state.base, () => {
        asked = true;
        setLeaving({ done: resolve });
        setProposing(proposalOf(state));
      }).then(() => {
        // A newer version met first shows its banner instead of the dialog.
        if (!asked) resolve(false);
      });
    });
    return proposed;
  };

  const discard = () => {
    settle({ base: configuration, draft: configurationDraft(configuration, types) });
    setConflict(undefined);
  };

  const copyFrom = (from: string, replace: { overrides: boolean }) => {
    const source = flag.environments.find((other) => other.environment === from);
    if (!source) return;
    setState((current) => ({
      ...current,
      draft: copiedDraft(current.draft, source, types, replace),
    }));
    setCopied(environments.find((other) => other.key === from)?.name ?? from);
  };

  const regenerate = useMutation({
    mutationFn: (rule: RuleDraft) =>
      unwrap(
        regenerateRolloutSalt({
          path: {
            project,
            flag: flag.key,
            environment: configuration.environment,
            rule: rule.id!,
          },
          headers: ifMatch(state.base.version),
        }),
      ),
    meta: { toast: false },
    onSuccess: (next, rule) => {
      const salt = next.rules.find((saved) => saved.id === rule.id)?.serve.salt;
      setState((current) => ({
        base: next,
        draft: {
          ...current.draft,
          rules: withRule(current.draft.rules, rule.key, (card) => ({
            ...card,
            serve: { ...card.serve, ...(salt ? { salt } : {}) },
          })),
        },
      }));
      setSalting(undefined);
      answered(next);
      toast.success(t`The rollout has a new salt.`);
    },
    onError: async (error) => {
      if (error instanceof ApiError && error.code === "version_mismatch") {
        setSalting(undefined);
        await meetConflict(state.base);
      }
    },
  });

  const variationSelect = (
    field: "offVariation" | "fallthrough",
    pointer: "off_variation" | "fallthrough",
  ) => (
    <Select
      value={draft[field]}
      disabled={readOnly !== undefined}
      onValueChange={(value) => setDraft((current) => ({ ...current, [field]: value }))}
      className="sm:w-64"
      aria-invalid={errors.has(pointer) ? true : undefined}
    >
      {flag.variations.map((variation) => (
        <SelectItem key={variation.key} value={variation.key}>
          {variation.key}
        </SelectItem>
      ))}
    </Select>
  );

  const salted = new Set(
    state.base.rules.flatMap((rule) =>
      rule.serve.kind === "rollout" && rule.serve.salt ? [rule.id] : [],
    ),
  );

  const states = flag.environments.map(({ environment: each, on }) => ({
    environment: each,
    on,
  }));
  const params = { project, flag: flag.key };

  return (
    <div className="flex flex-col gap-5">
      <EditingBar
        environment={environment}
        on={state.base.on}
        environments={environments}
        states={states}
        onSwitch={onSwitch}
        count={count}
        editing={
          readOnly === undefined
            ? { proposes, pending: save.isPending, onSave: submit, onDiscard: discard }
            : undefined
        }
        onCopy={
          readOnly === undefined && environments.length > 1 ? () => setCopying(true) : undefined
        }
        onCompare={environments.length > 1 ? () => setComparing(true) : undefined}
        revert={
          <Link
            to="/projects/$project/flags/$flag/history"
            params={params}
            search={{ action: configurationActions, environment: [environment.id] }}
          >
            <Undo2Icon aria-hidden />
            <Trans>Revert…</Trans>
          </Link>
        }
      />
      <p className="text-sm text-muted-foreground">
        <Trans>
          Targeting below applies to <span className="font-medium text-foreground">{name}</span>{" "}
          only.
        </Trans>{" "}
        {proposes ? (
          <>
            <Trans>
              It is a protected environment, so changes go through a change request.
            </Trans>{" "}
          </>
        ) : null}
        <Trans>
          Name, variations and owner are shared by every environment; edit them in{" "}
          <Link
            to="/projects/$project/flags/$flag/settings"
            params={params}
            className="underline underline-offset-4 hover:text-foreground"
          >
            Settings
          </Link>
          .
        </Trans>
        {copied !== undefined && dirty ? (
          <>
            {" "}
            <Trans>
              Targeting copied from <span className="font-medium text-foreground">{copied}</span>,
              not saved yet; its rollouts get new salts when saved. To keep their salts, use Copy
              configuration from… in the flag&apos;s menu.
            </Trans>
          </>
        ) : null}
      </p>
      {notices}
      {conflict ? (
        <ConflictBanner
          subject="configuration"
          entry={conflict.entry}
          diff={<ConfigurationDiff changes={diffConfigurations(conflict.from, conflict.fresh)} />}
          actions={
            <>
              <Button
                type="button"
                onClick={() => {
                  setState(reapply(state, conflict.fresh, types));
                  setConflict(undefined);
                }}
              >
                <Trans>Reload and reapply my draft</Trans>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  settle({
                    base: conflict.fresh,
                    draft: configurationDraft(conflict.fresh, types),
                  });
                  setConflict(undefined);
                }}
              >
                <Trans>Discard my draft</Trans>
              </Button>
            </>
          }
        />
      ) : null}
      {/* One column, in evaluation order from the top. */}
      <div className="flex flex-col gap-5 [&>*]:min-w-0">
        <Card aria-labelledby={servingHeading}>
          <CardHeader
            titleId={servingHeading}
            title={<ScopedTitle title={<Trans>Serving</Trans>} environment={name} />}
            description={
              <Trans>What {name} serves before any rule is checked, and when none matches</Trans>
            }
            actions={
              state.base.on && !frozen ? (
                <Can permission="flag_configuration.kill" whenMissing="disable">
                  <Button variant="destructive" size="sm" onClick={() => setKilling(true)}>
                    <OctagonXIcon aria-hidden />
                    <Trans>Kill switch</Trans>
                  </Button>
                </Can>
              ) : null
            }
          />
          <CardContent>
            <div className="flex items-start gap-3">
              <Switch
                id={onId}
                checked={draft.on}
                disabled={readOnly !== undefined}
                // One name whatever the state, which the switch announces itself.
                aria-label={t`${key} on in ${name}`}
                onCheckedChange={(on) => setDraft((current) => ({ ...current, on }))}
              />
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium">
                  {draft.on ? <Trans>On in {name}</Trans> : <Trans>Off in {name}</Trans>}
                </span>
                <span className="text-sm text-muted-foreground">
                  {draft.on ? (
                    <Trans>
                      Contexts are served by the overrides, rules and fallthrough below.
                    </Trans>
                  ) : (
                    <Trans>Every context receives the off variation.</Trans>
                  )}
                </span>
              </div>
            </div>
            <Field
              label={<Trans>Off variation</Trans>}
              hint={<Trans>Served while the flag is off, and when a prerequisite fails</Trans>}
              error={errors.get("off_variation")}
            >
              {variationSelect("offVariation", "off_variation")}
            </Field>
            <Field
              label={<Trans>Fallthrough variation</Trans>}
              hint={<Trans>Served while the flag is on and no rule matches</Trans>}
              error={errors.get("fallthrough")}
            >
              {variationSelect("fallthrough", "fallthrough")}
            </Field>
          </CardContent>
        </Card>
        <PrerequisitesSection
          prerequisites={draft.prerequisites}
          onChange={(prerequisites) => setDraft((current) => ({ ...current, prerequisites }))}
          flags={otherFlags}
          errors={errors}
          removed={removedPrerequisites(state)}
          onRestore={({ prerequisite, at }) =>
            setDraft((current) => {
              const prerequisites = [...current.prerequisites];
              prerequisites.splice(Math.min(at, prerequisites.length), 0, {
                ...newPrerequisite(),
                ...prerequisite,
              });
              return { ...current, prerequisites };
            })
          }
          environment={name}
          disabled={readOnly !== undefined}
        />
        <OverridesCard
          overrides={draft.overrides}
          saved={state.base.overrides}
          removed={removedOverrides(state)}
          onChange={(overrides) => setDraft((current) => ({ ...current, overrides }))}
          onRestore={({ override, at }) =>
            setDraft((current) => {
              const overrides = [...current.overrides];
              overrides.splice(Math.min(at, overrides.length), 0, overrideDraft(override));
              return { ...current, overrides };
            })
          }
          variations={flag.variations}
          unitTypes={declarations.unitTypes}
          nameOf={nameOf}
          errors={errors}
          environment={name}
          disabled={readOnly !== undefined}
        />
        <RuleEditor
          rules={draft.rules}
          onChange={(rules) => setDraft((current) => ({ ...current, rules }))}
          variations={flag.variations}
          unitTypes={declarations.unitTypes}
          attributes={attributes}
          segments={declarations.segments}
          flags={otherFlags}
          project={project}
          experiments={declarations.experiments}
          errors={errors}
          saltedRules={salted}
          onRegenerateSalt={readOnly === undefined ? setSalting : undefined}
          regenerateBlocked={
            proposes
              ? t`A protected environment never takes a new salt: it would move units to other variations without a review.`
              : undefined
          }
          removed={removedRules(state, types)}
          onRestore={({ rule, at }) =>
            setDraft((current) => {
              const rules = [...current.rules];
              rules.splice(Math.min(at, rules.length), 0, rule);
              return { ...current, rules };
            })
          }
          environment={name}
          disabled={readOnly !== undefined}
        />
      </div>
      {checked && issues.size > 0 ? (
        <p role="alert" className="flex items-start gap-2 text-sm">
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          {proposes ? (
            <Trans>Fix what is marked above before proposing.</Trans>
          ) : (
            <Trans>Fix what is marked above before saving.</Trans>
          )}
        </p>
      ) : null}
      {refusal && refusal.rest.length > 0 ? (
        <div role="alert" className="flex items-start gap-2 text-sm">
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <ul className="flex flex-col gap-1">
            {refusal.rest.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <UnsavedChangesBar
        dirty={dirty}
        count={count}
        onDiscard={discard}
        onSave={submit}
        saveLabel={proposes ? <Trans>Propose</Trans> : undefined}
        pending={save.isPending}
        keeps={onlyViewChanged}
        leave={{
          onSave: saveAndLeave,
          saveLabel: proposes ? (
            <Trans>Propose and continue</Trans>
          ) : (
            <Trans>Save and continue</Trans>
          ),
          title: t`Unsaved changes in ${name}`,
          description: proposes ? (
            <Trans>
              Not proposed yet: {changes} to the targeting of {key} in {name}.
            </Trans>
          ) : (
            <Trans>
              Not saved yet: {changes} to the targeting of {key} in {name}.
            </Trans>
          ),
        }}
      />
      <ProposeDialog
        project={project}
        proposal={proposing}
        opens={leaving === undefined}
        onOpenChange={(open) => {
          if (open) return;
          setProposing(undefined);
          leaving?.done(false);
          setLeaving(undefined);
        }}
        onRefusedProposal={(violations) => placeViolations(violations, draft)}
        onProposed={() => {
          setProposing(undefined);
          settle({ base: configuration, draft: configurationDraft(configuration, types) });
          leaving?.done(true);
          setLeaving(undefined);
        }}
      >
        <Banner
          role="status"
          title={
            <Trans>
              {changes} to the targeting of {key} in {name}. You cannot approve your own change
              request.
            </Trans>
          }
        />
      </ProposeDialog>
      <TesterSheet
        open={tester.open}
        onOpenChange={tester.onOpenChange}
        project={project}
        flagKey={flag.key}
        environment={{ key: configuration.environment, name }}
        environments={environments}
        states={states}
        savedRules={savedRules}
        draft={
          dirty
            ? { configuration: configurationPutOf(state, types), rules: draft.rules }
            : undefined
        }
        draftIssues={[...issues.values()]}
        onDraftIssues={() => setChecked(true)}
        unitTypes={declarations.unitTypes}
        attributes={declarations.attributes}
        types={types}
      />
      <KillSwitchDialog
        project={project}
        flag={flag}
        environment={environment}
        open={killing}
        onOpenChange={setKilling}
      />
      <CopyTargetingDialog
        open={copying}
        onOpenChange={setCopying}
        into={environment}
        environments={environments}
        states={states}
        onCopy={copyFrom}
      />
      <CompareEnvironments
        project={project}
        flag={flag}
        environments={projectEnvironments}
        open={comparing}
        onOpenChange={setComparing}
        initial={environment.key}
      />
      <ConfirmDialog
        open={salting !== undefined}
        onOpenChange={(open) => !open && setSalting(undefined)}
        title={t`Regenerate the salt?`}
        confirmLabel={<Trans>Regenerate salt</Trans>}
        destructive
        pending={regenerate.isPending}
        refusal={regenerate.error}
        onConfirm={() => salting && regenerate.mutate(salting)}
      >
        <p>
          <Trans>
            Every unit is bucketed afresh: units now in the rollout may fall out of it and others
            come in. The new salt is saved at once, apart from the rest of the draft.
          </Trans>
        </p>
      </ConfirmDialog>
    </div>
  );
}
