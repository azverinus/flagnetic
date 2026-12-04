import {
  type Attribute,
  evaluate,
  type EvaluationContext,
  type EvaluationResult,
  type FlagConfigurationPut,
  type UnitType,
  type Violation,
} from "@flagnetic/api";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { CircleAlertIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";

import { ListValueInput, ScalarValueInput } from "@/components/condition-row";
import { KeyValue, KeyValueItem } from "@/components/ui/key-value";
import { Button } from "@/components/ui/button";
import {
  EnvironmentName,
  type EnvironmentServing,
  type PickedEnvironment,
} from "@/components/ui/environment-picker";
import { Lamp } from "@/components/ui/lamp";
import { Sheet } from "@/components/ui/sheet";
import { Table, type TableColumn } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { formatNumber } from "@/i18n/format";
import type { AttributeTypes } from "@/lib/conditions";
import { ApiError, unwrap } from "@/lib/errors";
import { cn } from "@/lib/cn";
import { configurationViolationMessage } from "@/lib/flag-detail";
import { stringifyLossless } from "@/lib/lossless-json";
import { problemMessage } from "@/lib/problem-messages";
import type { RuleDraft } from "@/lib/rule-editor";
import {
  buildContext,
  type ContextDraft,
  contextDraftOf,
  contextLabel,
  type MatchedRule,
  matchedRuleOf,
  recentContexts,
  rowKey,
  rememberContext,
} from "@/lib/tester";

export type TesterSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: string;
  flagKey: string;
  /** The environment open on Targeting, which Evaluate asks and the draft is of. */
  environment: { key: string; name: string };
  /** Every environment of the flag, in the project's order, for evaluating in all of them. */
  environments: readonly PickedEnvironment[];
  /** Whether the flag is on in each environment, as saved. */
  states: readonly EnvironmentServing[];
  /** The saved configuration's rules, as the editor would show them. */
  savedRules: readonly RuleDraft[];
  /** The unsaved draft as a save would send it, with its cards; absent without changes. */
  draft: { configuration: FlagConfigurationPut; rules: readonly RuleDraft[] } | undefined;
  /** What the editor finds wrong in the draft, which the server would refuse too. */
  draftIssues: readonly string[];
  /** Shows the editor's marks on the draft, which the tester's message points to. */
  onDraftIssues: () => void;
  unitTypes: readonly UnitType[];
  attributes: readonly Attribute[];
  types: AttributeTypes;
};

/** One environment's answer when the flag is evaluated in all of them. */
type EnvironmentOutcome = {
  environment: PickedEnvironment;
  result?: EvaluationResult;
  /** Why the environment could not be evaluated. */
  refusal?: string;
};

type Outcome = {
  /** The answer in the environment open on Targeting, when it was asked. */
  result: EvaluationResult | undefined;
  withDraft: boolean;
  rule: MatchedRule | undefined;
  /** Every environment's answer, when they were all asked. */
  all?: EnvironmentOutcome[];
};

/**
 * One evaluation as it was asked: the context, the draft sent if any,
 * the cards of the configuration evaluated, and the cards the editor
 * showed, all taken when the member asked, since either may change
 * while the answer is on its way.
 */
type Evaluating = {
  context: EvaluationContext;
  sent: { configuration: FlagConfigurationPut } | undefined;
  evaluated: readonly RuleDraft[];
  shown: readonly RuleDraft[];
  /** Whether every environment is asked, not only the one open. */
  all: boolean;
};

/** A request refused for a reason in the unsaved draft, which the tester says apart. */
class DraftRefused extends Error {
  constructor(readonly violations: Violation[]) {
    super();
  }
}

/** Rows to start from: the context evaluated last in the project, else one unit to fill in. */
function startingDraft(project: string, unitTypes: readonly UnitType[], types: AttributeTypes) {
  const recent = recentContexts(project)[0];
  return recent
    ? contextDraftOf(recent, types)
    : { units: [{ unitType: unitTypes[0]?.key ?? "", unitId: "", key: rowKey() }], attributes: [] };
}

/**
 * Evaluating the flag for a context as the server does, in a wide sheet
 * over the Targeting tab: in the environment open there, against the
 * saved configuration or the unsaved draft, which is never stored, or in
 * every environment at once, one evaluation each, the draft standing in
 * for the open environment's configuration only. It says what the flag
 * serves, why, which rule decided, and for a rollout the unit's bucket
 * and the salt. It reads nothing a viewer may not, so everyone who can
 * open the flag can explain what a user gets.
 */
export function TesterSheet({ open, onOpenChange, ...props }: TesterSheetProps) {
  const { t } = useLingui();
  const name = props.environment.name;
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title={t`Evaluate for context`}
      closeLabel={t`Close the tester`}
      description={<Trans>In {name}, as the server evaluates the flag.</Trans>}
    >
      {open ? <Tester {...props} /> : null}
    </Sheet>
  );
}

function Tester({
  project,
  flagKey,
  environment,
  environments,
  states,
  savedRules,
  draft,
  draftIssues,
  onDraftIssues,
  unitTypes,
  attributes,
  types,
}: Omit<TesterSheetProps, "open" | "onOpenChange">) {
  const { i18n, t } = useLingui();
  const useDraftId = useId();
  const [rows, setRows] = useState<ContextDraft>(() => startingDraft(project, unitTypes, types));
  const [recent, setRecent] = useState(() => recentContexts(project));
  const [useDraft, setUseDraft] = useState(false);
  const [checked, setChecked] = useState(false);
  // Why the last evaluation was refused: the draft's mistakes, or the request's.
  const [refusal, setRefusal] = useState<{ draft: boolean; messages: string[] }>();
  const [outcome, setOutcome] = useState<Outcome>();
  const built = buildContext(i18n, rows, types);
  const issues = checked ? built.issues : new Map<string, string>();
  const name = environment.name;

  // One environment's answer; the draft goes only with the open one, and
  // a refusal of the draft is told apart from any other.
  const evaluateIn = async (key: string, context: EvaluationContext, sent: Evaluating["sent"]) => {
    const withDraft = sent !== undefined && key === environment.key;
    try {
      const evaluation = await unwrap(
        evaluate({
          path: { project, environment: key },
          body: {
            context,
            flags: [flagKey],
            ...(withDraft ? { draft: { flag: flagKey, configuration: sent.configuration } } : {}),
          },
        }),
      );
      return evaluation.flags[flagKey];
    } catch (error) {
      const ofDraft =
        withDraft && error instanceof ApiError
          ? error.violations.filter((violation) => violation.pointer.startsWith("/draft/"))
          : [];
      throw ofDraft.length > 0 ? new DraftRefused(ofDraft) : error;
    }
  };

  const refusalOf = (error: unknown) =>
    error instanceof ApiError ? problemMessage(i18n, error) : i18n._(msg`The request was refused.`);

  const run = useMutation({
    mutationFn: async ({ context, sent, all }: Evaluating) => {
      if (!all) return { open: await evaluateIn(environment.key, context, sent) };
      const answers = await Promise.allSettled(
        environments.map((each) => evaluateIn(each.key, context, sent)),
      );
      const index = environments.findIndex((each) => each.key === environment.key);
      const mine = answers[index];
      // The draft's own mistakes are the member's to fix first, as with one environment.
      if (mine?.status === "rejected" && mine.reason instanceof DraftRefused) throw mine.reason;
      return {
        open: mine?.status === "fulfilled" ? mine.value : undefined,
        all: environments.map((each, at): EnvironmentOutcome => {
          const answer = answers[at]!;
          return answer.status === "fulfilled"
            ? { environment: each, result: answer.value }
            : { environment: each, refusal: refusalOf(answer.reason) };
        }),
      };
    },
    meta: { toast: false },
    onSuccess: ({ open, all }, { context, sent, evaluated, shown }) => {
      if (!open && !all) return;
      // The rule is found among the cards evaluated, and numbered as the
      // editor showed it when asked, which a draft may have reordered.
      const matched = open ? matchedRuleOf(open.rule_id, evaluated) : undefined;
      const at = matched ? shown.findIndex((card) => card.key === matched.key) : -1;
      const rule = matched && at >= 0 ? { ...matched, position: at + 1 } : matched;
      setOutcome({ result: open, withDraft: sent !== undefined, rule, all });
      rememberContext(project, context);
      setRecent(recentContexts(project));
    },
    onError: (error) => {
      setOutcome(undefined);
      if (error instanceof DraftRefused) {
        setRefusal({
          draft: true,
          messages: error.violations.map((violation) =>
            configurationViolationMessage(i18n, violation),
          ),
        });
        return;
      }
      setRefusal({ draft: false, messages: [refusalOf(error)] });
    },
  });

  const ask = (all: boolean) => {
    setChecked(true);
    setRefusal(undefined);
    if (built.issues.size > 0) return;
    const withDraft = useDraft && draft !== undefined;
    if (withDraft && draftIssues.length > 0) {
      onDraftIssues();
      setOutcome(undefined);
      setRefusal({ draft: true, messages: [...draftIssues] });
      return;
    }
    run.mutate({
      context: built.context,
      sent: withDraft ? draft : undefined,
      evaluated: withDraft && draft ? draft.rules : savedRules,
      shown: draft?.rules ?? savedRules,
      all,
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    ask(false);
  };

  const setUnit = (index: number, patch: Partial<ContextDraft["units"][number]>) =>
    setRows((current) => ({
      ...current,
      units: current.units.map((row, at) => (at === index ? { ...row, ...patch } : row)),
    }));
  const setAttribute = (index: number, patch: Partial<ContextDraft["attributes"][number]>) =>
    setRows((current) => ({
      ...current,
      attributes: current.attributes.map((row, at) => (at === index ? { ...row, ...patch } : row)),
    }));
  const sortedAttributes = [...attributes].sort((a, b) => (a.key < b.key ? -1 : 1));

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">
            <Trans>Units</Trans>
          </legend>
          {rows.units.map((row, index) => {
            const n = index + 1;
            const issue = issues.get(`unit-${index}`);
            return (
              <div key={row.key ?? index} className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <Select
                    aria-label={t`Unit type (unit ${n})`}
                    value={row.unitType}
                    onValueChange={(unitType) => setUnit(index, { unitType })}
                    className="w-36 shrink-0"
                  >
                    {unitTypes.map((type) => (
                      <SelectItem key={type.key} value={type.key}>
                        {type.key}
                      </SelectItem>
                    ))}
                  </Select>
                  <Input
                    aria-label={t`Unit ID (unit ${n})`}
                    autoComplete="off"
                    value={row.unitId}
                    aria-invalid={issue ? true : undefined}
                    onChange={(event) => setUnit(index, { unitId: event.target.value })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t`Remove unit ${n}`}
                    onClick={() =>
                      setRows((current) => ({
                        ...current,
                        units: current.units.filter((_, at) => at !== index),
                      }))
                    }
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
                {issue ? <FieldIssue>{issue}</FieldIssue> : null}
              </div>
            );
          })}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            disabled={unitTypes.length === 0}
            onClick={() =>
              setRows((current) => ({
                ...current,
                units: [
                  ...current.units,
                  { unitType: unitTypes[0]?.key ?? "", unitId: "", key: rowKey() },
                ],
              }))
            }
          >
            <PlusIcon aria-hidden />
            <Trans>Add unit</Trans>
          </Button>
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">
            <Trans>Attributes</Trans>
          </legend>
          {rows.attributes.map((row, index) => {
            const n = index + 1;
            const issue = issues.get(`attribute-${index}`);
            const type = types.get(row.attribute) ?? "string";
            return (
              <div key={row.key ?? index} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label={t`Attribute ${n}`}
                    value={row.attribute}
                    placeholder={t`Choose an attribute`}
                    onValueChange={(attribute) =>
                      setAttribute(index, { attribute, text: "", list: [] })
                    }
                    className="w-36 shrink-0"
                  >
                    {sortedAttributes.map((attribute) => (
                      <SelectItem key={attribute.key} value={attribute.key}>
                        {attribute.key}
                      </SelectItem>
                    ))}
                  </Select>
                  <div className="min-w-0 flex-1">
                    {type === "list" ? (
                      <ListValueInput
                        label={t`Value (attribute ${n})`}
                        type={type}
                        value={row.list}
                        onChange={(list) => setAttribute(index, { list })}
                        disabled={row.attribute === ""}
                        invalid={issue !== undefined}
                      />
                    ) : (
                      <ScalarValueInput
                        label={t`Value (attribute ${n})`}
                        type={type}
                        value={row.text}
                        onChange={(text) => setAttribute(index, { text })}
                        disabled={row.attribute === ""}
                        invalid={issue !== undefined}
                      />
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t`Remove attribute ${n}`}
                    onClick={() =>
                      setRows((current) => ({
                        ...current,
                        attributes: current.attributes.filter((_, at) => at !== index),
                      }))
                    }
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
                {issue ? <FieldIssue>{issue}</FieldIssue> : null}
              </div>
            );
          })}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={() =>
              setRows((current) => ({
                ...current,
                attributes: [
                  ...current.attributes,
                  { attribute: "", text: "", list: [], key: rowKey() },
                ],
              }))
            }
          >
            <PlusIcon aria-hidden />
            <Trans>Add attribute</Trans>
          </Button>
        </fieldset>
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Switch
              id={useDraftId}
              checked={useDraft && draft !== undefined}
              disabled={draft === undefined}
              onCheckedChange={setUseDraft}
            />
            <Label htmlFor={useDraftId}>
              <Trans>Use unsaved draft</Trans>
            </Label>
          </div>
          {draft === undefined ? (
            <p className="text-xs text-muted-foreground">
              <Trans>The configuration has no unsaved changes.</Trans>
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={run.isPending}>
            <Trans>Evaluate</Trans>
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={run.isPending}
            onClick={() => ask(true)}
          >
            <Trans>Evaluate in all environments</Trans>
          </Button>
        </div>
      </form>
      {refusal ? (
        <div role="alert" className="flex items-start gap-2 text-sm">
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          {refusal.draft ? (
            <div className="flex flex-col gap-1">
              <p>
                <Trans>The unsaved draft cannot be evaluated as it is:</Trans>
              </p>
              <ul className="flex list-disc flex-col gap-1 pl-4">
                {refusal.messages.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p>{refusal.messages.join(" ")}</p>
          )}
        </div>
      ) : null}
      {outcome?.all ? (
        <AllEnvironments outcomes={outcome.all} open={environment.key} states={states} />
      ) : null}
      {outcome?.result ? (
        <TesterResult
          outcome={{ ...outcome, result: outcome.result }}
          environment={outcome.all ? name : undefined}
        />
      ) : null}
      {recent.length > 0 ? (
        <section aria-label={t`Recent contexts`} className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">
            <Trans>Recent contexts</Trans>
          </h3>
          <ul className="flex flex-col gap-1">
            {recent.map((context, index) => (
              <li key={index}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto max-w-full justify-start py-1 text-left font-mono text-xs break-all whitespace-normal"
                  onClick={() => {
                    setRows(contextDraftOf(context, types));
                    setChecked(false);
                  }}
                >
                  {contextLabel(context) || t`Empty context`}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function FieldIssue({ children }: { children: ReactNode }) {
  return <p className="text-xs text-destructive">{children}</p>;
}

/** A result's reason as a member reads it, with what it means. */
function useReason(reason: string): { label: string; meaning: string } {
  const { t } = useLingui();
  switch (reason) {
    case "off":
      return { label: t`Off`, meaning: t`The flag is off here: the off variation is served.` };
    case "override":
      return { label: t`Override`, meaning: t`An override serves the unit its variation.` };
    case "rule":
      return {
        label: t`Matched rule`,
        meaning: t`The first rule whose conditions all hold served.`,
      };
    case "rollout":
      return {
        label: t`Rollout`,
        meaning: t`A rule's rollout served: the unit's bucket is below its percentage.`,
      };
    case "fallthrough":
      return {
        label: t`Fallthrough`,
        meaning: t`No rule matched: the fallthrough variation is served.`,
      };
    case "prerequisite_failed":
      return {
        label: t`Prerequisite failed`,
        meaning: t`A required flag does not serve the variation required: the off variation is served.`,
      };
    default:
      return { label: t`Error`, meaning: t`The flag could not be evaluated.` };
  }
}

/** Every environment's answer as a table, the open environment's marked. */
function AllEnvironments({
  outcomes,
  open,
  states,
}: {
  outcomes: readonly EnvironmentOutcome[];
  open: string;
  states: readonly EnvironmentServing[];
}) {
  const { t } = useLingui();
  const on = new Map(states.map((state) => [state.environment, state.on]));
  const columns: TableColumn<EnvironmentOutcome>[] = [
    {
      id: "environment",
      header: t`Environment`,
      cell: ({ row }) => {
        const { environment } = row.original;
        const serving = on.get(environment.key);
        return (
          <span
            className={cn("flex items-center gap-1.5", environment.key === open && "font-medium")}
          >
            {serving === undefined ? null : <Lamp on={serving} />}
            <EnvironmentName environment={environment} />
            {environment.key === open ? (
              <span className="text-muted-foreground">
                <Trans>(open)</Trans>
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      id: "variation",
      header: t`Variation`,
      cell: ({ row }) => {
        const { result, refusal } = row.original;
        if (refusal !== undefined) return <span className="text-destructive">{refusal}</span>;
        return result?.variation !== undefined ? (
          <code className="font-mono text-xs">{result.variation}</code>
        ) : (
          <span className="text-muted-foreground">—</span>
        );
      },
    },
    {
      id: "reason",
      header: t`Evaluation reason`,
      cell: ({ row }) =>
        row.original.result ? <ReasonLabel reason={row.original.result.reason} /> : null,
    },
  ];
  return (
    <section aria-label={t`Results in every environment`} className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">
        <Trans>Result in every environment</Trans>
      </h3>
      <Table
        columns={columns}
        data={[...outcomes]}
        caption={t`Results in every environment`}
        hideCaption
        getRowId={(row) => row.environment.key}
      />
    </section>
  );
}

function ReasonLabel({ reason }: { reason: string }) {
  return <>{useReason(reason).label}</>;
}

function TesterResult({
  outcome,
  environment,
}: {
  outcome: Outcome & { result: EvaluationResult };
  environment?: string;
}) {
  const { i18n, t } = useLingui();
  const { result, withDraft, rule } = outcome;
  const reason = useReason(result.reason);
  const total = formatNumber(i18n, 10_000);
  const bucket = result.bucket === undefined ? undefined : formatNumber(i18n, result.bucket);
  const position = rule?.position;

  return (
    <section
      aria-label={t`Evaluation result`}
      className="flex flex-col gap-3 rounded-md border p-3 text-sm"
    >
      {environment ? (
        <h3 className="font-medium">
          <Trans>In {environment}</Trans>
        </h3>
      ) : null}
      <p className="text-muted-foreground">
        {withDraft ? (
          <Trans>Evaluated with the unsaved draft.</Trans>
        ) : (
          <Trans>Evaluated with the saved configuration.</Trans>
        )}
      </p>
      {result.override_influenced ? (
        <p className="rounded-md border border-primary/40 bg-primary/5 p-2">
          <span className="font-medium">
            <Trans>Override.</Trans>
          </span>{" "}
          {result.reason === "override" ? (
            <Trans>An override serves this unit ID; rules are not consulted.</Trans>
          ) : (
            <Trans>An override of a required flag decided this result.</Trans>
          )}
        </p>
      ) : null}
      <KeyValue named>
        <KeyValueItem term={<Trans>Value</Trans>}>
          {result.value === undefined ? (
            <span className="text-muted-foreground">
              <Trans>No value</Trans>
            </span>
          ) : (
            <code className="font-mono text-xs">{stringifyLossless(result.value)}</code>
          )}
        </KeyValueItem>
        {result.variation !== undefined ? (
          <KeyValueItem term={<Trans>Variation</Trans>}>
            <code className="font-mono text-xs">{result.variation}</code>
          </KeyValueItem>
        ) : null}
        <KeyValueItem term={<Trans>Evaluation reason</Trans>}>
          <span className="flex flex-col">
            <span className="font-medium">{reason.label}</span>
            <span className="text-muted-foreground">{reason.meaning}</span>
          </span>
        </KeyValueItem>
        {result.rule_id !== undefined ? (
          <KeyValueItem term={<Trans>Rule</Trans>}>
            {position === undefined ? (
              <code className="font-mono text-xs">{result.rule_id}</code>
            ) : rule?.unsaved ? (
              <Trans>Rule {position}, new in the draft</Trans>
            ) : (
              <Trans>Rule {position}</Trans>
            )}
          </KeyValueItem>
        ) : null}
        {bucket !== undefined ? (
          <KeyValueItem term={<Trans>Bucket</Trans>}>
            <Trans>
              {bucket} of {total}
            </Trans>
          </KeyValueItem>
        ) : null}
        {result.salt ? (
          <KeyValueItem term={<Trans>Salt</Trans>}>
            <code className="font-mono text-xs break-all">{result.salt}</code>
          </KeyValueItem>
        ) : null}
        {result.prerequisite ? (
          <KeyValueItem term={<Trans>Prerequisite</Trans>}>
            <code className="font-mono text-xs">{result.prerequisite}</code>
          </KeyValueItem>
        ) : null}
        {result.error_code ? (
          <KeyValueItem term={<Trans>Error</Trans>}>
            <code className="font-mono text-xs">{result.error_code}</code>
          </KeyValueItem>
        ) : null}
      </KeyValue>
    </section>
  );
}
