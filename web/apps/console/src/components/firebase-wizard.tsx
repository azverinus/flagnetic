import type { FirebaseImportResult } from "@flagnetic/api";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRightIcon, CheckIcon } from "lucide-react";
import { type ChangeEvent, type ReactNode, useId, useMemo, useState } from "react";

import { ImportChangeTable, ImportRefusal, ImportWarnings } from "@/components/import-project";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, type TableColumn } from "@/components/ui/table";
import { cn } from "@/lib/cn";
import { describeCondition, describeServe } from "@/lib/conditions";
import { ApiError } from "@/lib/errors";
import {
  applyFirebase,
  conditionMappings,
  type FirebaseSession,
  type FirebaseStep,
  type FirebaseTarget,
  type ConditionMapping,
  dryRunFirebase,
  firebaseSteps,
  loadFirebaseSession,
  type ParameterRow,
  parameterRows,
  parseTemplate,
  pruneTemplate,
  saveFirebaseSession,
  setIncluded,
  type Template,
} from "@/lib/firebase-import";
import { flagTypeName } from "@/lib/flags";
import { formatNumber } from "@/i18n/format";
import { protectedEnvironmentsTouched } from "@/lib/project-import";
import { environmentsQuery, meQuery, unitTypesQuery } from "@/lib/queries";

const stepNames: Record<FirebaseStep, ReturnType<typeof msg>> = {
  upload: msg`Upload`,
  parameters: msg`Parameters`,
  target: msg`Environment`,
  preview: msg`Preview`,
};

/** The unit type percent rollouts bucket on unless the member chooses another. */
const defaultUnitType = "anonymous";

/**
 * Imports a Firebase Remote Config template step by step: upload it,
 * choose the parameters that become flags while reading how each condition
 * maps, choose the environment and the unit type for percent rollouts,
 * read a dry run, apply it, and land on the flags it created or updated.
 * The step, the template and the choices survive a reload; a template
 * the browser could not keep returns the flow to the upload.
 */
export function FirebaseWizard({ project }: { project: string }) {
  const { data: me } = useSuspenseQuery(meQuery);
  // A draft is the signed-in member's own: another member never finds it.
  const member = me.member?.id ?? "";
  const [session, setSession] = useState<FirebaseSession>(() =>
    loadFirebaseSession(member, project),
  );
  // Names a template chosen, so a dry run of an earlier file is never taken for this one.
  const [generation, setGeneration] = useState(0);
  const [applied, setApplied] = useState<{
    result: FirebaseImportResult;
    environment: string;
  }>();
  const environments = useQuery(environmentsQuery(project));
  const unitTypes = useQuery(unitTypesQuery(project));

  const move = (next: FirebaseSession) => {
    setSession(next);
    saveFirebaseSession(member, project, next);
  };

  const read = session.text === undefined ? undefined : parseTemplate(session.text);
  const template = read !== undefined && "template" in read ? read.template : undefined;
  const excluded = session.excluded ?? [];
  const target: FirebaseTarget | undefined = (() => {
    // A stored choice is kept only while the project still has it: an environment or unit
    // type deleted since would otherwise be sent to the server and shown as no option.
    const environmentKeys = (environments.data ?? []).map((environment) => environment.key);
    const environment =
      session.environment !== undefined && environmentKeys.includes(session.environment)
        ? session.environment
        : environmentKeys[0];
    const unitTypeKeys = (unitTypes.data ?? []).map((unitType) => unitType.key);
    const unitType =
      session.unitType !== undefined && unitTypeKeys.includes(session.unitType)
        ? session.unitType
        : unitTypeKeys.includes(defaultUnitType)
          ? defaultUnitType
          : unitTypeKeys[0];
    return environment === undefined || unitType === undefined
      ? undefined
      : { environment, unitType };
  })();

  if (applied) {
    return (
      <Summary
        project={project}
        result={applied.result}
        environment={applied.environment}
        onAgain={() => {
          setApplied(undefined);
          setGeneration((value) => value + 1);
        }}
      />
    );
  }

  const current = template === undefined ? "upload" : session.step;
  return (
    <div className="flex flex-col gap-5">
      <Stepper current={current} />
      {current === "upload" || template === undefined ? (
        <Upload
          fileName={session.fileName}
          onChosen={(fileName, text) => {
            setGeneration((value) => value + 1);
            move({ step: "upload", fileName, text });
          }}
          onContinue={() => move({ ...session, step: "parameters" })}
          canContinue={template !== undefined}
        />
      ) : environments.isError || unitTypes.isError ? (
        <ImportRefusal error={environments.error ?? unitTypes.error} />
      ) : environments.isPending || unitTypes.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          <Trans>Loading the project's environments and unit types…</Trans>
        </p>
      ) : target === undefined ? (
        <Banner
          tone="error"
          role="alert"
          title={
            <Trans>
              The project needs an environment and a unit type before a template can be imported.
            </Trans>
          }
        />
      ) : current === "parameters" ? (
        <Parameters
          project={project}
          template={template}
          target={target}
          excluded={excluded}
          generation={generation}
          onToggle={(key, included) =>
            move({ ...session, excluded: setIncluded(excluded, key, included) })
          }
          onBack={() => move({ ...session, step: "upload" })}
          onContinue={() => move({ ...session, step: "target" })}
        />
      ) : current === "target" ? (
        <Target
          project={project}
          target={target}
          onChange={(next) =>
            move({ ...session, environment: next.environment, unitType: next.unitType })
          }
          onBack={() => move({ ...session, step: "parameters" })}
          onContinue={() =>
            move({
              ...session,
              step: "preview",
              environment: target.environment,
              unitType: target.unitType,
            })
          }
        />
      ) : (
        <Preview
          project={project}
          template={pruneTemplate(template, excluded)}
          target={target}
          generation={generation}
          fileName={session.fileName ?? ""}
          onBack={() => move({ ...session, step: "target" })}
          onApplied={(result) => {
            setApplied({ result, environment: target.environment });
            move({ step: "upload" });
          }}
        />
      )}
    </div>
  );
}

/**
 * Where the walk stands: each step numbered, the ones behind ticked and
 * the current one marked, in a row the width of the page.
 */
function Stepper({ current }: { current: FirebaseStep }) {
  const { i18n } = useLingui();
  const at = firebaseSteps.indexOf(current);
  return (
    <ol aria-label={i18n._(msg`Steps`)} className="flex flex-wrap items-center gap-2 text-sm">
      {firebaseSteps.map((step, index) => {
        const reached = index <= at;
        return (
          <li
            key={step}
            aria-current={step === current ? "step" : undefined}
            className="flex items-center gap-2"
          >
            {index > 0 ? <span aria-hidden className="h-px w-6 bg-border sm:w-8" /> : null}
            <span
              aria-hidden
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full border text-xs",
                reached && "border-primary bg-primary text-primary-foreground",
              )}
            >
              {index < at ? <CheckIcon className="size-3" /> : index + 1}
            </span>
            <span className={step === current ? "font-medium" : "text-muted-foreground"}>
              <span className="sr-only">{index + 1}. </span>
              {i18n._(stepNames[step])}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * One step's card: its title and what it does, its content, and its
 * buttons at the end, the one going on rightmost. A card that is a step's
 * landmark is a region named by its title.
 */
function StepCard({
  title,
  titleId,
  description,
  region = true,
  footer,
  children,
}: {
  title: ReactNode;
  /** The title's id, for a control the title names. */
  titleId?: string;
  description?: ReactNode;
  region?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const fallbackId = useId();
  const id = titleId ?? fallbackId;
  return (
    <Card aria-labelledby={region ? id : undefined}>
      <CardHeader title={title} titleId={id} description={description} />
      <CardContent className="pt-4">
        {children}
        {footer ? <div className="flex flex-wrap justify-end gap-2">{footer}</div> : null}
      </CardContent>
    </Card>
  );
}

function Upload({
  fileName,
  canContinue,
  onChosen,
  onContinue,
}: {
  fileName: string | undefined;
  canContinue: boolean;
  onChosen: (fileName: string, text: string) => void;
  onContinue: () => void;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const errorId = useId();
  const [unreadable, setUnreadable] = useState<string | undefined>();

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    let text: string;
    try {
      text = await file.text();
    } catch {
      setUnreadable(t`The browser could not read the file.`);
      return;
    }
    const read = parseTemplate(text);
    if ("error" in read) {
      setUnreadable(
        read.error === "not_json"
          ? t`The file is not JSON. Firebase writes the template as JSON.`
          : t`The file is not a Remote Config template: it has no parameters.`,
      );
      return;
    }
    setUnreadable(undefined);
    onChosen(file.name, text);
  };

  return (
    <StepCard
      // The card's title names the file input, so the step is not titled twice.
      region={false}
      title={t`Remote Config template`}
      titleId={titleId}
      description={t`The template as "firebase remoteconfig:get" or the Remote Config REST API returns it, a JSON file`}
      footer={
        <Button disabled={!canContinue || unreadable !== undefined} onClick={onContinue}>
          <Trans>Continue</Trans>
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        <Input
          type="file"
          accept=".json,application/json"
          aria-labelledby={titleId}
          aria-invalid={unreadable !== undefined || undefined}
          aria-describedby={unreadable !== undefined ? errorId : undefined}
          onChange={(event) => void choose(event)}
        />
        {unreadable !== undefined ? (
          <p id={errorId} className="text-sm text-destructive">
            {unreadable}
          </p>
        ) : null}
      </div>
      {fileName !== undefined && unreadable === undefined ? (
        <p className="text-sm">
          <Trans>
            Chosen: <code className="font-mono">{fileName}</code>
          </Trans>
        </p>
      ) : null}
    </StepCard>
  );
}

function Parameters({
  project,
  template,
  target,
  excluded,
  generation,
  onToggle,
  onBack,
  onContinue,
}: {
  project: string;
  template: Template;
  target: FirebaseTarget;
  excluded: readonly string[];
  generation: number;
  onToggle: (key: string, included: boolean) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { i18n, t } = useLingui();
  // The whole template is read, so unticking a parameter never hides how a condition maps.
  // A refusal does not hold the member here: leaving out the parameter at fault is how it is
  // fixed, and the preview's dry run reads only the parameters still included.
  const mapping = useQuery({
    queryKey: [
      "firebase-dry-run",
      project,
      "mapping",
      generation,
      target.environment,
      target.unitType,
    ],
    queryFn: () => dryRunFirebase(project, template, target),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const rows = parameterRows(template, mapping.data?.result.flags, excluded);
  const included = rows.filter((row) => row.included).length;
  const columns = useMemo<TableColumn<ParameterRow>[]>(
    () => [
      {
        id: "include",
        header: t`Include`,
        cell: ({ row }) => {
          const key = row.original.key;
          return (
            <input
              type="checkbox"
              aria-label={t`Include ${key}`}
              checked={row.original.included}
              onChange={(event) => onToggle(key, event.target.checked)}
              className="size-4 accent-primary"
            />
          );
        },
      },
      {
        id: "key",
        header: t`Flag key`,
        cell: ({ row }) => <code className="font-mono text-xs">{row.original.key}</code>,
      },
      {
        id: "type",
        header: t`Type`,
        cell: ({ row }) => flagTypeName(i18n, row.original.type),
      },
      {
        id: "tags",
        header: t`Tags`,
        cell: ({ row }) =>
          row.original.tags.length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span className="flex flex-wrap gap-1">
              {row.original.tags.map((tag) => (
                <Badge key={tag} variant="muted">
                  {tag}
                </Badge>
              ))}
            </span>
          ),
      },
      {
        id: "conditions",
        header: t`Conditions`,
        cell: ({ row }) =>
          row.original.conditions.length === 0 ? (
            <span className="text-muted-foreground">{t`None`}</span>
          ) : (
            <span className="font-mono text-xs text-muted-foreground">
              {row.original.conditions.join(", ")}
            </span>
          ),
      },
    ],
    [i18n, onToggle, t],
  );

  return (
    <>
      <StepCard
        title={t`Parameters as flags`}
        description={t`Each parameter you include becomes the flag with its key, typed by its value type, with its group as a tag. A parameter you leave out is not imported.`}
      >
        <Table
          caption={t`The parameters of the template`}
          hideCaption
          columns={columns}
          data={rows}
          getRowId={(row) => row.key}
        />
      </StepCard>
      <StepCard
        title={t`Conditions`}
        description={t`Each Firebase condition becomes one rule per alternative, in the template's order. A condition the server cannot reproduce is skipped, and said so.`}
        footer={
          <>
            <Button variant="outline" onClick={onBack}>
              <Trans>Back</Trans>
            </Button>
            <Button
              disabled={included === 0 || mapping.isPending || mapping.isFetching}
              onClick={onContinue}
            >
              <Plural
                value={included}
                one="Continue with # parameter"
                other="Continue with # parameters"
              />
            </Button>
          </>
        }
      >
        {mapping.isPending || mapping.isFetching ? (
          <p role="status" className="text-sm text-muted-foreground">
            <Trans>Reading how the conditions map…</Trans>
          </p>
        ) : mapping.isError ? (
          <ImportRefusal error={mapping.error} />
        ) : (
          <ConditionList template={template} result={mapping.data.result} />
        )}
      </StepCard>
    </>
  );
}

function ConditionList({ template, result }: { template: Template; result: FirebaseImportResult }) {
  const { t } = useLingui();
  const mappings = conditionMappings(template, result);
  const columns = useMemo<TableColumn<ConditionMapping>[]>(
    () => [
      {
        id: "condition",
        header: t`Condition`,
        cell: ({ row }) => (
          <span className="flex min-w-40 flex-col gap-1">
            <code className="font-mono text-xs font-medium">{row.original.name}</code>
            <code className="font-mono text-xs break-all text-muted-foreground">
              {row.original.expression}
            </code>
          </span>
        ),
      },
      {
        id: "becomes",
        header: t`Becomes`,
        cell: ({ row }) => <MappedRules mapping={row.original} />,
      },
      {
        id: "used",
        header: t`Used by`,
        cell: ({ row }) =>
          row.original.parameters.length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span className="font-mono text-xs text-muted-foreground">
              {row.original.parameters.join(", ")}
            </span>
          ),
      },
    ],
    [t],
  );
  if (mappings.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>The template has no conditions.</Trans>
      </p>
    );
  }
  const skipped = mappings.filter((mapping) => mapping.skippedFor.length > 0);
  return (
    <div className="flex flex-col gap-4">
      {skipped.length > 0 ? (
        <Banner tone="warning" title={t`Conditions that are skipped`}>
          <ul className="flex flex-col gap-1">
            {skipped.map((mapping) => {
              const parameters = mapping.skippedFor.join(", ");
              const name = mapping.name;
              return (
                <li key={mapping.name}>
                  <Trans>
                    <code className="font-mono">{name}</code> is skipped for {parameters}.
                  </Trans>
                </li>
              );
            })}
          </ul>
        </Banner>
      ) : null}
      <Table
        caption={t`Condition mapping`}
        hideCaption
        columns={columns}
        data={mappings}
        getRowId={(mapping) => mapping.name}
      />
    </div>
  );
}

/** The rules one condition became, or why it became none. */
function MappedRules({ mapping }: { mapping: ConditionMapping }) {
  const { i18n } = useLingui();
  if (mapping.rules.length === 0) {
    return (
      <span className="text-muted-foreground">
        {mapping.parameters.length === 0 ? (
          <Trans>No parameter uses it.</Trans>
        ) : (
          <Trans>It becomes no rule.</Trans>
        )}
      </span>
    );
  }
  return (
    <ul className="flex flex-col gap-1">
      {mapping.rules.map((rule, index) => {
        const rollout = rule.rollout;
        const percent = formatNumber(i18n, (rollout?.percentage ?? 0) / 100);
        const unitType = rollout?.unitType ?? "";
        const parts = [
          ...rule.conditions.map((condition) => describeCondition(i18n, condition)),
          ...(rollout === undefined ? [] : [i18n._(msg`${percent}% of ${unitType} units`)]),
        ];
        return (
          <li key={index} className="flex items-start gap-2">
            <ArrowRightIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>{parts.join(i18n._(msg` and `)) || i18n._(msg`every context`)}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Target({
  project,
  target,
  onChange,
  onBack,
  onContinue,
}: {
  project: string;
  target: FirebaseTarget;
  onChange: (target: FirebaseTarget) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { t } = useLingui();
  const environments = useQuery(environmentsQuery(project));
  const unitTypes = useQuery(unitTypesQuery(project));
  return (
    <StepCard
      title={t`Where the flags are on`}
      footer={
        <>
          <Button variant="outline" onClick={onBack}>
            <Trans>Back</Trans>
          </Button>
          <Button onClick={onContinue}>
            <Trans>Preview the import</Trans>
          </Button>
        </>
      }
    >
      <div className="grid gap-5 md:grid-cols-2">
        <Field
          label={t`Environment`}
          hint={t`The flags are on here, serving what the template says; every other environment gets them off, serving the default`}
        >
          <Select
            value={target.environment}
            onValueChange={(environment) => onChange({ ...target, environment })}
          >
            {(environments.data ?? []).map((environment) => (
              <SelectItem key={environment.key} value={environment.key}>
                {environment.name}
                {environment.protected ? ` (${t`protected`})` : ""}
              </SelectItem>
            ))}
          </Select>
        </Field>
        <Field
          label={t`Unit type for percent rollouts`}
          hint={t`Firebase's percent conditions become rollouts that bucket this unit type`}
        >
          <Select
            value={target.unitType}
            onValueChange={(unitType) => onChange({ ...target, unitType })}
          >
            {(unitTypes.data ?? []).map((unitType) => (
              <SelectItem key={unitType.key} value={unitType.key}>
                {unitType.key}
              </SelectItem>
            ))}
          </Select>
        </Field>
      </div>
    </StepCard>
  );
}

function Preview({
  project,
  template,
  target,
  generation,
  fileName,
  onBack,
  onApplied,
}: {
  project: string;
  template: Template;
  target: FirebaseTarget;
  generation: number;
  fileName: string;
  onBack: () => void;
  onApplied: (result: FirebaseImportResult) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const dryRun = useQuery({
    queryKey: [
      "import-dry-run",
      project,
      "firebase",
      generation,
      target.environment,
      target.unitType,
      Object.keys(template.parameters ?? {}).join(),
      Object.values(template.parameterGroups ?? {})
        .flatMap((group) => Object.keys(group.parameters ?? {}))
        .join(),
    ],
    queryFn: () => dryRunFirebase(project, template, target),
    // A dry run answers for the moment it ran: it is repeated only when asked for.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const environments = useQuery(environmentsQuery(project));
  const apply = useMutation({
    mutationFn: (etag: string) => applyFirebase(project, template, target, etag),
    // The refusals are explained under the dry run, where the member decides what to do.
    meta: { toast: false },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] !== "import-dry-run",
      });
      onApplied(result);
    },
  });
  const environment =
    environments.data?.find((env) => env.key === target.environment)?.name ?? target.environment;
  const checking = dryRun.isPending || dryRun.isFetching || environments.isPending;

  let body: ReactNode;
  let applyButton: ReactNode = null;
  if (checking) {
    body = (
      <p role="status" className="text-sm text-muted-foreground">
        <Trans>Checking what the import would change…</Trans>
      </p>
    );
  } else if (dryRun.isError) {
    body = <ImportRefusal error={dryRun.error} />;
  } else {
    const { result, etag } = dryRun.data;
    const touched = protectedEnvironmentsTouched(result, environments.data ?? []);
    const names = new Map((environments.data ?? []).map((env) => [env.key, env.name]));
    const touchedNames = touched.map((key) => names.get(key) ?? key).join(", ");
    const unchanged = result.flags.length === 0 || isNothing(result);
    const moved = apply.error instanceof ApiError && apply.error.status === 412;
    body = (
      <>
        <FlagsTable result={result} environment={environment} />
        <Attributes result={result} preview />
        <section aria-labelledby="firebase-changes" className="flex flex-col gap-2">
          <h3 id="firebase-changes" className="text-sm font-medium">
            <Trans>What it would change</Trans>
          </h3>
          {unchanged ? (
            <p className="text-sm">
              <Trans>Unchanged. The project already matches this template.</Trans>
            </p>
          ) : (
            <ImportChangeTable result={result} caption={t`What the import would change`} />
          )}
        </section>
        {touched.length > 0 ? (
          <Banner tone="warning" title={t`This import writes to protected environments directly`}>
            <p>
              <Trans>Without a change request: {touchedNames}</Trans>
            </p>
          </Banner>
        ) : null}
        <ImportWarnings result={result} />
        {moved ? (
          <Banner
            tone="error"
            role="alert"
            title={t`The project changed after this check, so nothing was imported.`}
          >
            <p>
              <Trans>Check again to see what the import would change now.</Trans>
            </p>
          </Banner>
        ) : apply.isError ? (
          <ImportRefusal error={apply.error} />
        ) : null}
      </>
    );
    applyButton = (
      <Button disabled={unchanged || moved || apply.isPending} onClick={() => apply.mutate(etag)}>
        <Trans>Apply</Trans>
      </Button>
    );
  }

  return (
    <StepCard
      title={t`Flags and rules`}
      description={
        <Trans>
          What applying makes of <code className="font-mono">{fileName}</code> in {environment}.
          Nothing is written until you apply.
        </Trans>
      }
      footer={
        <>
          <Button variant="outline" onClick={onBack} disabled={apply.isPending}>
            <Trans>Back</Trans>
          </Button>
          <Button
            variant="outline"
            disabled={checking || apply.isPending}
            onClick={() => {
              apply.reset();
              void dryRun.refetch();
            }}
          >
            <Trans>Check again</Trans>
          </Button>
          {applyButton}
        </>
      }
    >
      {body}
    </StepCard>
  );
}

/** Whether the import would change nothing, which leaves nothing to apply. */
function isNothing(result: FirebaseImportResult): boolean {
  return Object.values(result.changes).every(
    (kind) => kind.created.length + kind.updated.length + kind.deleted.length === 0,
  );
}

type ProposedFlag = FirebaseImportResult["flags"][number];

/** The flags of the template as the project would store them, with each one's rules in the environment. */
function FlagsTable({
  result,
  environment,
}: {
  result: FirebaseImportResult;
  environment: string;
}) {
  const { i18n, t } = useLingui();
  const created = useMemo(() => new Set(result.changes.flags.created), [result]);
  // The template names every parameter, so a flag the project already holds as
  // the template has it is listed too, and must not read as updated.
  const updated = useMemo(
    () => new Set(result.changes.flags.updated.map((update) => update.key)),
    [result],
  );
  const columns = useMemo<TableColumn<ProposedFlag>[]>(
    () => [
      {
        id: "flag",
        header: t`Flag`,
        cell: ({ row }) => (
          <span className="flex flex-col gap-0.5">
            <code className="font-mono text-xs">{row.original.key}</code>
            <span className="text-xs text-muted-foreground">
              {flagTypeName(i18n, row.original.type as Parameters<typeof flagTypeName>[1])}
            </span>
          </span>
        ),
      },
      {
        id: "change",
        header: t`Change`,
        cell: ({ row }) => (
          <Badge variant="muted">
            {created.has(row.original.key)
              ? t`Created`
              : updated.has(row.original.key)
                ? t`Updated`
                : t`Unchanged`}
          </Badge>
        ),
      },
      {
        id: "rules",
        header: t`Rules in ${environment}`,
        cell: ({ row }) => {
          const flag = row.original;
          const fallthrough = flag.fallthrough;
          return flag.rules.length === 0 ? (
            <span className="text-muted-foreground">
              <Trans>No rules; everyone gets {fallthrough}.</Trans>
            </span>
          ) : (
            <div className="flex min-w-56 flex-col gap-1">
              <ol className="flex list-decimal flex-col gap-1 pl-5">
                {flag.rules.map((rule, index) => (
                  <li key={rule.id ?? index}>
                    {rule.conditions.length === 0
                      ? i18n._(msg`Every context`)
                      : rule.conditions
                          .map((condition) => describeCondition(i18n, condition))
                          .join(i18n._(msg` and `))}
                    {": "}
                    {describeServe(i18n, rule.serve)}
                  </li>
                ))}
              </ol>
              <span className="text-muted-foreground">
                <Trans>Then everyone gets {fallthrough}.</Trans>
              </span>
            </div>
          );
        },
      },
    ],
    [created, updated, environment, i18n, t],
  );
  if (result.flags.length === 0) return null;
  return (
    <Table
      caption={t`The flags the import makes`}
      hideCaption
      columns={columns}
      data={result.flags}
      getRowId={(flag) => flag.key}
    />
  );
}

function Attributes({ result, preview }: { result: FirebaseImportResult; preview?: boolean }) {
  const { t } = useLingui();
  if (result.attributes.length === 0) return null;
  return (
    <section
      aria-label={preview ? t`Attributes to declare` : t`Declared attributes`}
      className="flex flex-col gap-2"
    >
      <h3 className="text-sm font-medium">
        {preview ? <Trans>Attributes to declare</Trans> : <Trans>Declared attributes</Trans>}
      </h3>
      <ul className="flex flex-wrap gap-2 text-sm">
        {result.attributes.map((attribute) => (
          <li key={attribute.key} className="rounded-md border px-2 py-1">
            <code className="font-mono text-xs">{attribute.key}</code>{" "}
            <span className="text-muted-foreground">{attribute.type}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What the import did, with a link to every flag it created or updated. */
function Summary({
  project,
  result,
  environment,
  onAgain,
}: {
  project: string;
  result: FirebaseImportResult;
  environment: string;
  onAgain: () => void;
}) {
  const { t } = useLingui();
  const environments = useQuery(environmentsQuery(project));
  const name = environments.data?.find((env) => env.key === environment)?.name ?? environment;
  const created = new Set(result.changes.flags.created);
  const touched = new Set([
    ...result.changes.flags.created,
    ...result.changes.flags.updated.map((update) => update.key),
  ]);
  return (
    <StepCard
      title={t`Imported flags`}
      footer={
        <Button variant="outline" onClick={onAgain}>
          <Trans>Import another template</Trans>
        </Button>
      }
    >
      <p role="status" className="text-sm font-medium">
        <Trans>Imported into {name}.</Trans>
      </p>
      <ul aria-label={t`Flags`} className="flex flex-col gap-1 text-sm">
        {result.flags
          .filter((flag) => touched.has(flag.key))
          .map((flag) => (
            <li key={flag.key} className="flex items-center gap-2">
              <Link
                to="/projects/$project/flags/$flag/targeting"
                params={{ project, flag: flag.key }}
                search={{ environment }}
                className="font-mono underline underline-offset-4"
              >
                {flag.key}
              </Link>
              <Badge variant="muted">{created.has(flag.key) ? t`Created` : t`Updated`}</Badge>
            </li>
          ))}
      </ul>
      {touched.size === 0 ? (
        <p className="text-sm text-muted-foreground">
          <Trans>The project already matched the template, so no flag changed.</Trans>
        </p>
      ) : null}
      <Attributes result={result} />
      <ImportWarnings result={result} />
    </StepCard>
  );
}
