import type { ImportKindChanges, ImportResult, ImportUpdate } from "@flagnetic/api";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { CircleAlertIcon } from "lucide-react";
import { type ChangeEvent, type ReactNode, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { ChoiceCards } from "@/components/ui/choice-cards";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, type TableColumn } from "@/components/ui/table";
import { ApiError } from "@/lib/errors";
import { problemMessage, referenceNames, violationMessage } from "@/lib/problem-messages";
import {
  applyImport,
  type ChangeKind,
  changedKinds,
  deletionCount,
  documentMediaType,
  dryRunImport,
  type HeldDocument,
  type ImportMode,
  type ImportSession,
  isUnchanged,
  kindChanges,
  loadImportSession,
  type PatchLine,
  patchLines,
  protectedEnvironmentsTouched,
  saveImportSession,
  warningMessage,
} from "@/lib/project-import";
import { environmentsQuery, meQuery } from "@/lib/queries";

const kindNames: Record<ChangeKind, ReturnType<typeof msg>> = {
  environments: msg`Environments`,
  unit_types: msg`Unit types`,
  attributes: msg`Attributes`,
  segments: msg`Segments`,
  flags: msg`Flags`,
  experiments: msg`Experiments`,
};

/**
 * Imports a project document, merging it into the project or replacing
 * the project's configuration with it: choose the file and the mode, read
 * what a dry run says it would create, update and delete, then apply
 * exactly that. The apply is sent only if the project is still as the dry run
 * found it. The step and the document survive a reload, and a document
 * the browser could not keep returns the flow to the upload.
 */
export function ImportProject({ project }: { project: string }) {
  const { data: me } = useSuspenseQuery(meQuery);
  // A draft is the signed-in member's own: another member never finds it.
  const member = me.member?.id ?? "";
  const [session, setSession] = useState<ImportSession>(() => loadImportSession(member, project));
  // Names a document and mode chosen, so a dry run of an earlier choice is never taken for this one.
  const [generation, setGeneration] = useState(0);
  const [applied, setApplied] = useState<ImportResult | undefined>();
  const mode = session.mode ?? "merge";

  const move = (next: ImportSession) => {
    setSession(next);
    saveImportSession(member, project, next);
  };

  if (applied) {
    return <Applied result={applied} onAgain={() => setApplied(undefined)} />;
  }
  const modeChoice = (disabled: boolean) => (
    <ModeChoice
      mode={mode}
      disabled={disabled}
      onMode={(next) => {
        // A dry run answers for one mode, so choosing the other asks again.
        setGeneration((value) => value + 1);
        move({ ...session, mode: next });
      }}
    />
  );
  if (session.step === "review" && session.document) {
    return (
      <Review
        // A new choice starts the review afresh, with no refusal of the last apply left over.
        key={generation}
        project={project}
        document={session.document}
        mode={mode}
        modeChoice={modeChoice}
        generation={generation}
        onBack={() => move({ step: "upload", mode, document: session.document })}
        onApplied={(result) => {
          move({ step: "upload", mode });
          setApplied(result);
        }}
      />
    );
  }
  return (
    <Upload
      document={session.document}
      modeChoice={modeChoice}
      onChosen={(document) => {
        setGeneration((value) => value + 1);
        move({ step: "upload", mode, document });
      }}
      onContinue={() => move({ step: "review", mode, document: session.document })}
    />
  );
}

/** Merge or replace, each with what it does to what the document leaves out. */
function ModeChoice({
  mode,
  disabled,
  onMode,
}: {
  mode: ImportMode;
  disabled: boolean;
  onMode: (mode: ImportMode) => void;
}) {
  const { t } = useLingui();
  return (
    <ChoiceCards
      label={t`Mode`}
      columns={2}
      value={mode}
      onChange={(value) => onMode(value as ImportMode)}
      options={[
        {
          value: "merge",
          disabled,
          title: t`Merge`,
          description: t`Creates or updates what the document names and leaves everything else alone`,
        },
        {
          value: "replace",
          disabled,
          title: t`Replace`,
          description: t`Makes the configuration equal to the document, deleting what it does not name. Something still in use is not deleted`,
        },
      ]}
    />
  );
}

function Upload({
  document,
  modeChoice,
  onChosen,
  onContinue,
}: {
  document: HeldDocument | undefined;
  modeChoice: (disabled: boolean) => ReactNode;
  onChosen: (document: HeldDocument) => void;
  onContinue: () => void;
}) {
  const { t } = useLingui();
  const name = document?.name ?? "";
  const [unreadable, setUnreadable] = useState<string | undefined>();

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const mediaType = documentMediaType(file.name);
    if (mediaType === undefined) {
      setUnreadable(t`Choose a .json, .yaml or .yml file.`);
      return;
    }
    setUnreadable(undefined);
    onChosen({ name: file.name, mediaType, text: await file.text() });
  };

  return (
    <div className="flex flex-col gap-5">
      <Field
        label={t`Project document`}
        hint={t`A JSON or YAML file, such as an export of this or another project`}
        error={unreadable}
      >
        <Input type="file" accept=".json,.yaml,.yml" onChange={(event) => void choose(event)} />
      </Field>
      {document ? (
        <p className="text-sm">
          <Trans>
            Chosen: <code className="font-mono">{name}</code>
          </Trans>
        </p>
      ) : null}
      {modeChoice(false)}
      <div className="flex justify-end">
        <Button disabled={document === undefined} onClick={onContinue}>
          <Trans>Check what it would change</Trans>
        </Button>
      </div>
    </div>
  );
}

function Review({
  project,
  document,
  mode,
  modeChoice,
  generation,
  onBack,
  onApplied,
}: {
  project: string;
  document: HeldDocument;
  mode: ImportMode;
  modeChoice: (disabled: boolean) => ReactNode;
  generation: number;
  onBack: () => void;
  onApplied: (result: ImportResult) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const name = document.name;
  const dryRun = useQuery({
    queryKey: ["import-dry-run", project, mode, generation],
    queryFn: () => dryRunImport(project, mode, document),
    // A dry run answers for the moment it ran: it is repeated only when asked for.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const environments = useQuery(environmentsQuery(project));
  const apply = useMutation({
    mutationFn: (etag: string) => applyImport(project, mode, document, etag),
    // The refusals are explained under the dry run, where the member decides what to do.
    meta: { toast: false },
    onSuccess: async (result) => {
      // The dry run is left alone: it would run again against the project it just changed.
      await queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] !== "import-dry-run",
      });
      onApplied(result);
    },
  });

  const again = () => {
    apply.reset();
    void dryRun.refetch();
  };
  const checking = dryRun.isPending || dryRun.isFetching || environments.isPending;

  let body: ReactNode;
  let applyButton: ReactNode = null;
  // The environments name the protected ones the import writes to, so Apply
  // waits for them rather than being offered before that notice can show.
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
    const unchanged = isUnchanged(result);
    // Merge never deletes, so only a replace has deletions to warn about.
    const deletions = mode === "replace" ? deletionCount(result) : 0;
    const moved = apply.error instanceof ApiError && apply.error.status === 412;
    body = (
      <>
        {deletions > 0 ? <Deletions count={deletions} /> : null}
        <section aria-labelledby="import-changes" className="flex flex-col gap-2">
          <h3 id="import-changes" className="text-sm font-medium">
            <Trans>What it would change</Trans>
          </h3>
          {unchanged ? (
            <p className="text-sm">
              <Trans>Unchanged. The project already matches this document.</Trans>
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
      <Button
        variant={deletions > 0 ? "destructive" : "default"}
        disabled={unchanged || moved || apply.isPending}
        onClick={() => apply.mutate(etag)}
      >
        <Trans>Apply</Trans>
      </Button>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">
          <Trans>Project document</Trans>
        </span>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2">
          <p className="min-w-0 text-sm break-all">
            <Trans>
              Document: <code className="font-mono">{name}</code>
            </Trans>
          </p>
          <Button variant="outline" size="sm" onClick={onBack} disabled={apply.isPending}>
            <Trans>Choose another file</Trans>
          </Button>
        </div>
      </div>
      {/* An apply under way answers for the mode it was asked in; another mode would start a dry run under it. */}
      {modeChoice(apply.isPending)}
      {body}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={again} disabled={checking || apply.isPending}>
          <Trans>Check again</Trans>
        </Button>
        {applyButton}
      </div>
    </div>
  );
}

/** A refusal with the place in the document of each fault the server found. */
export function ImportRefusal({ error }: { error: unknown }) {
  const { i18n } = useLingui();
  const refusal = error instanceof ApiError ? error : new ApiError(0, {});
  const requestId = refusal.requestId;
  const references = referenceNames(i18n, refusal);
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm"
    >
      <p className="flex items-start gap-2">
        <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        <span>{problemMessage(i18n, refusal)}</span>
      </p>
      {references.length > 0 ? (
        <ul aria-label={i18n._(msg`Still in use by`)} className="flex flex-col gap-1 pl-6">
          {references.map((reference, index) => (
            <li key={index}>{reference}</li>
          ))}
        </ul>
      ) : null}
      {refusal.violations.length > 0 ? (
        <ul aria-label={i18n._(msg`Faults in the document`)} className="flex flex-col gap-1 pl-6">
          {refusal.violations.map((violation, index) => (
            <li key={index}>
              <code className="font-mono text-xs">{violation.pointer || "/"}</code>{" "}
              {violationMessage(i18n, violation)}
            </li>
          ))}
        </ul>
      ) : null}
      {requestId ? (
        <p className="text-muted-foreground">
          <Trans>Request ID: {requestId}</Trans>
        </p>
      ) : null}
    </div>
  );
}

/** What a replace deletes, said before the list so it is not read past. */
function Deletions({ count }: { count: number }) {
  return (
    <Banner
      tone="error"
      role="alert"
      title={
        <Plural
          value={count}
          one="This import deletes # entity from the project. Deletions cannot be undone."
          other="This import deletes # entities from the project. Deletions cannot be undone."
        />
      }
    />
  );
}

type KindRow = { kind: ChangeKind; changes: ImportKindChanges };

/**
 * What an import creates, updates and deletes, one row for each kind a
 * project document holds: how many of each, then every key with each
 * update's patch. A kind the import leaves alone says so.
 */
export function ImportChangeTable({ result, caption }: { result: ImportResult; caption: string }) {
  const { i18n, t } = useLingui();
  const columns = useMemo<TableColumn<KindRow>[]>(
    () => [
      {
        id: "kind",
        header: t`Kind`,
        cell: ({ row }) => (
          <span className="font-medium whitespace-nowrap">
            {i18n._(kindNames[row.original.kind])}
          </span>
        ),
      },
      {
        id: "created",
        header: t`Created`,
        cell: ({ row }) => row.original.changes.created.length,
      },
      {
        id: "updated",
        header: t`Updated`,
        cell: ({ row }) => row.original.changes.updated.length,
      },
      {
        id: "deleted",
        header: t`Deleted`,
        cell: ({ row }) => {
          const count = row.original.changes.deleted.length;
          return count > 0 ? <span className="font-medium text-destructive">{count}</span> : count;
        },
      },
      {
        id: "detail",
        header: t`Detail`,
        cell: ({ row }) => <KindDetail changes={row.original.changes} />,
      },
    ],
    [i18n, t],
  );
  return (
    <Table
      caption={caption}
      hideCaption
      columns={columns}
      data={kindChanges(result)}
      getRowId={(row) => row.kind}
    />
  );
}

function KindDetail({ changes }: { changes: ImportKindChanges }) {
  const { t } = useLingui();
  if (changes.created.length + changes.updated.length + changes.deleted.length === 0) {
    return <span className="text-muted-foreground">{t`Unchanged`}</span>;
  }
  return (
    <ul className="flex min-w-48 flex-col gap-2 py-1 text-sm">
      {changes.created.map((key) => (
        <li key={`created-${key}`} className="flex items-center gap-2">
          <Badge>{t`Created`}</Badge>
          <code className="font-mono break-all">{key}</code>
        </li>
      ))}
      {changes.updated.map((update) => (
        <UpdatedEntry key={`updated-${update.key}`} update={update} />
      ))}
      {changes.deleted.map((key) => (
        <li key={`deleted-${key}`} className="flex items-center gap-2 font-medium text-destructive">
          <Badge variant="destructive">{t`Deleted`}</Badge>
          <code className="font-mono break-all">{key}</code>
        </li>
      ))}
    </ul>
  );
}

export function ImportChanges({ result }: { result: ImportResult }) {
  const { i18n } = useLingui();
  const kinds = changedKinds(result);
  if (kinds.length === 0) {
    return (
      <p className="text-sm font-medium">
        <Trans>Unchanged. The project already matches this document.</Trans>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {kinds.map(({ kind, changes }) => (
        <KindChanges key={kind} name={i18n._(kindNames[kind])} changes={changes} />
      ))}
    </div>
  );
}

function KindChanges({ name, changes }: { name: string; changes: ImportKindChanges }) {
  const { t } = useLingui();
  return (
    <section aria-label={name} className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{name}</h3>
      <ul className="flex flex-col gap-2 text-sm">
        {changes.created.map((key) => (
          <li key={`created-${key}`} className="flex items-center gap-2">
            <Badge>{t`Created`}</Badge>
            <code className="font-mono">{key}</code>
          </li>
        ))}
        {changes.updated.map((update) => (
          <UpdatedEntry key={`updated-${update.key}`} update={update} />
        ))}
        {changes.deleted.map((key) => (
          <li
            key={`deleted-${key}`}
            className="flex items-center gap-2 font-medium text-destructive"
          >
            <Badge variant="destructive">{t`Deleted`}</Badge>
            <code className="font-mono">{key}</code>
          </li>
        ))}
      </ul>
    </section>
  );
}

function UpdatedEntry({ update }: { update: ImportUpdate }) {
  const { t } = useLingui();
  const key = update.key;
  return (
    <li className="flex flex-col gap-1">
      <span className="flex items-center gap-2">
        <Badge variant="muted">{t`Updated`}</Badge>
        <code className="font-mono">{key}</code>
      </span>
      <ul
        aria-label={t`Changes to ${key}`}
        className="ml-4 flex flex-col gap-0.5 border-l pl-3 text-xs"
      >
        {patchLines(update).map((line, index) => (
          <li key={index} className="break-all">
            <PatchSentence line={line} />
          </li>
        ))}
      </ul>
    </li>
  );
}

function PatchSentence({ line }: { line: PatchLine }) {
  const path = <code className="font-mono">{line.path}</code>;
  const value = <code className="font-mono">{line.value}</code>;
  switch (line.op) {
    case "add":
      return (
        <Trans>
          Added {path}: {value}
        </Trans>
      );
    case "remove":
      return <Trans>Removed {path}</Trans>;
    case "replace":
      return (
        <Trans>
          Set {path} to {value}
        </Trans>
      );
    case "move": {
      const from = <code className="font-mono">{line.from}</code>;
      return (
        <Trans>
          Moved {from} to {path}
        </Trans>
      );
    }
    default: {
      const from = <code className="font-mono">{line.from}</code>;
      return (
        <Trans>
          Copied {from} to {path}
        </Trans>
      );
    }
  }
}

export function ImportWarnings({ result }: { result: ImportResult }) {
  const { i18n, t } = useLingui();
  const count = result.warnings.length;
  if (count === 0) return null;
  return (
    <section aria-label={t`Warnings`} className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">
        <Plural value={count} one="# warning" other="# warnings" />
      </h3>
      <ul className="flex flex-col gap-1.5 text-sm">
        {result.warnings.map((warning, index) => (
          <li key={index} className="flex flex-col gap-0.5">
            <span>{warningMessage(i18n, warning)}</span>
            <span className="text-xs text-muted-foreground">
              <code className="font-mono">{warning.code}</code>{" "}
              <code className="font-mono">{warning.pointer || "/"}</code>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Applied({ result, onAgain }: { result: ImportResult; onAgain: () => void }) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="text-sm font-medium">
        <Trans>Imported.</Trans>
      </p>
      <ImportChangeTable result={result} caption={t`What the import changed`} />
      <ImportWarnings result={result} />
      <div>
        <Button variant="outline" onClick={onAgain}>
          <Trans>Import another document</Trans>
        </Button>
      </div>
    </div>
  );
}
