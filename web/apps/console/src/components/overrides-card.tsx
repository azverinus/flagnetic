import type { Override, UnitType, Variation } from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useMemo, useState } from "react";

import { ScopedTitle } from "@/components/targeting-parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { DialogForm } from "@/components/ui/dialog-form";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, type TableColumn } from "@/components/ui/table";
import { interleave, overrideDraft, type OverrideDraft, unitKey } from "@/lib/configuration-draft";
import { overrideIssues } from "@/lib/flag-detail";
import { fingerprint } from "@/lib/structural-diff";

export type OverridesCardProps = {
  /** The overrides as drafted. */
  overrides: readonly OverrideDraft[];
  /** The overrides as saved, to tell an override not saved yet. */
  saved: readonly Override[];
  /** The saved overrides the draft removed, struck through in the places they held. */
  removed: ReadonlyArray<{ override: Override; at: number }>;
  onChange: (overrides: OverrideDraft[]) => void;
  /** Puts a removed override back where it was. */
  onRestore: (removed: { override: Override; at: number }) => void;
  variations: readonly Variation[];
  unitTypes: readonly UnitType[];
  /** A member's name by identifier, for who last wrote each saved override. */
  nameOf: (member: string) => string;
  /** What the server refused in an override, by its key. */
  errors: ReadonlyMap<string, string>;
  /** The environment the overrides apply to, named in the card's title. */
  environment: string;
  disabled?: boolean;
};

type Row = { override: OverrideDraft | Override; removed?: { override: Override; at: number } };

/**
 * The overrides of one environment, checked before any rule, as part of
 * the draft: an override added, changed or removed here is saved, or
 * proposed, with the rest of the configuration. A removed one stays
 * struck through, with Undo, until then.
 */
export function OverridesCard({
  overrides,
  saved,
  removed,
  onChange,
  onRestore,
  variations,
  unitTypes,
  nameOf,
  errors,
  environment,
  disabled = false,
}: OverridesCardProps) {
  const { t } = useLingui();
  const heading = useId();
  const [adding, setAdding] = useState(false);

  const savedAs = useMemo(
    () => new Map(saved.map((override) => [unitKey(override), pinned(override)])),
    [saved],
  );
  const rows: Row[] = interleave(
    overrides,
    removed.map((item) => ({ item, at: item.at })),
  ).map((entry) =>
    "removed" in entry
      ? { override: entry.item.override, removed: entry.item }
      : { override: entry.item },
  );

  const columns = useMemo<TableColumn<Row>[]>(() => {
    const struck = (row: Row, content: ReactNode) =>
      row.removed ? <span className="text-muted-foreground line-through">{content}</span> : content;
    return [
      {
        id: "unit_type",
        header: t`Unit type`,
        cell: ({ row }) => struck(row.original, row.original.override.unit_type),
      },
      {
        id: "unit_id",
        header: t`Unit ID`,
        cell: ({ row }) =>
          struck(row.original, <span className="font-mono">{row.original.override.unit_id}</span>),
      },
      {
        id: "variation",
        header: t`Variation`,
        cell: ({ row }) =>
          struck(
            row.original,
            <span className="font-mono">{row.original.override.variation}</span>,
          ),
      },
      {
        id: "note",
        header: t`Note`,
        cell: ({ row }) =>
          struck(
            row.original,
            row.original.override.note ?? <span className="text-muted-foreground">—</span>,
          ),
      },
      {
        id: "added_by",
        header: t`Added by`,
        cell: ({ row }) => {
          const { override } = row.original;
          if (row.original.removed) {
            return (
              <span className="text-muted-foreground">
                <Trans>Removed, not saved yet</Trans>
              </span>
            );
          }
          if (savedAs.get(unitKey(override)) !== pinned(override)) {
            return (
              <span className="text-muted-foreground">
                <Trans>Not saved yet</Trans>
              </span>
            );
          }
          return override.added_by ? (
            nameOf(override.added_by)
          ) : (
            <span className="text-muted-foreground">
              <Trans>A project token</Trans>
            </span>
          );
        },
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t`Actions`}</span>,
        cell: ({ row }) => {
          if (disabled) return null;
          const { override } = row.original;
          const unit = `${override.unit_type} ${override.unit_id}`;
          const gone = row.original.removed;
          return gone ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t`Undo removing the override of ${unit}`}
              onClick={() => onRestore(gone)}
            >
              <Trans>Undo</Trans>
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t`Remove the override of ${unit}`}
              onClick={() => onChange(overrides.filter((other) => other.key !== unitKey(override)))}
            >
              <XIcon aria-hidden />
            </Button>
          );
        },
      },
    ];
  }, [t, nameOf, savedAs, disabled, overrides, onChange, onRestore]);

  const refused = overrides.flatMap((override) => {
    const message = errors.get(override.key);
    return message ? [{ override, message }] : [];
  });

  return (
    <Card aria-labelledby={heading}>
      <CardHeader
        titleId={heading}
        title={<ScopedTitle title={<Trans>Overrides</Trans>} environment={environment} />}
        description={
          <Trans>
            A variation pinned for one unit, checked before any rule. Overrides are saved with the
            rest of the targeting.
          </Trans>
        }
        actions={
          disabled ? null : (
            <Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)}>
              <PlusIcon aria-hidden />
              <Trans>Add override</Trans>
            </Button>
          )
        }
      />
      <CardContent>
        <Table
          columns={columns}
          data={rows}
          caption={t`Overrides in this environment`}
          hideCaption
          getRowId={(row) => (row.removed ? "removed:" : "") + unitKey(row.override)}
          empty={t`No overrides in this environment.`}
        />
        {refused.length > 0 ? (
          <ul role="alert" className="flex flex-col gap-1 text-sm text-destructive">
            {refused.map(({ override, message }) => {
              const unit = `${override.unit_type} ${override.unit_id}`;
              return (
                <li key={override.key}>
                  <Trans>
                    The override of {unit}: {message}
                  </Trans>
                </li>
              );
            })}
          </ul>
        ) : null}
      </CardContent>
      <Dialog open={adding} onOpenChange={setAdding} title={t`Add override`}>
        {adding ? (
          <AddOverrideForm
            variations={variations}
            unitTypes={unitTypes}
            environment={environment}
            exists={(key) => overrides.some((override) => override.key === key)}
            onCancel={() => setAdding(false)}
            onAdd={(added) => {
              // An override the same as the saved one for its unit is that
              // saved override again, with who added it, rather than an
              // unsaved one written by nobody yet.
              const before = saved.find((override) => unitKey(override) === added.key);
              const next =
                before && pinned(before) === pinned(added) ? overrideDraft(before) : added;
              // A unit holds one override at most: a new one for the same
              // unit takes the old one's place, and one the draft removed
              // goes back to the place it held.
              const at = overrides.findIndex((override) => override.key === added.key);
              const gone = removed.find(({ override }) => unitKey(override) === added.key);
              const placed = [...overrides];
              if (at >= 0) placed[at] = next;
              else placed.splice(gone ? Math.min(gone.at, placed.length) : placed.length, 0, next);
              onChange(placed);
              setAdding(false);
            }}
          />
        ) : null}
      </Dialog>
    </Card>
  );
}

/** What a member writes of an override, for telling whether it changed. */
function pinned(override: Pick<Override, "variation" | "note">): string {
  return fingerprint({ variation: override.variation, note: override.note ?? null });
}

function AddOverrideForm({
  variations,
  unitTypes,
  environment,
  exists,
  onCancel,
  onAdd,
}: {
  variations: readonly Variation[];
  unitTypes: readonly UnitType[];
  environment: string;
  exists: (key: string) => boolean;
  onCancel: () => void;
  onAdd: (override: OverrideDraft) => void;
}) {
  const { i18n } = useLingui();
  const [unitType, setUnitType] = useState(unitTypes[0]?.key ?? "");
  const [unitId, setUnitId] = useState("");
  const [variation, setVariation] = useState(variations[0]?.key ?? "");
  const [note, setNote] = useState("");
  const [checked, setChecked] = useState(false);
  const issues = overrideIssues(i18n, unitId, note);
  const replaces = unitId !== "" && exists(unitKey({ unit_type: unitType, unit_id: unitId }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (issues.unitId || issues.note) return;
    onAdd(
      overrideDraft({
        unit_type: unitType,
        unit_id: unitId,
        variation,
        note: note.trim() === "" ? null : note.trim(),
      }),
    );
  };

  return (
    <DialogForm
      dirty={unitId !== "" || note.trim() !== ""}
      onSubmit={submit}
      onCancel={onCancel}
      submitLabel={<Trans>Add override</Trans>}
    >
      <p className="text-sm text-muted-foreground">
        <Trans>
          The override joins the draft of {environment}: it takes effect once the targeting is
          saved.
        </Trans>
      </p>
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field label={<Trans>Unit type</Trans>}>
          <Select value={unitType} onValueChange={setUnitType}>
            {unitTypes.map((type) => (
              <SelectItem key={type.key} value={type.key}>
                {type.key}
              </SelectItem>
            ))}
          </Select>
        </Field>
        <Field
          label={<Trans>Unit ID</Trans>}
          error={checked ? issues.unitId : undefined}
          hint={
            replaces ? <Trans>The unit has an override: this one takes its place</Trans> : undefined
          }
        >
          <Input
            autoComplete="off"
            className="font-mono"
            value={unitId}
            onChange={(event) => setUnitId(event.target.value)}
          />
        </Field>
      </div>
      <Field label={<Trans>Variation</Trans>} className="sm:w-64">
        <Select value={variation} onValueChange={setVariation}>
          {variations.map((option) => (
            <SelectItem key={option.key} value={option.key}>
              {option.key}
            </SelectItem>
          ))}
        </Select>
      </Field>
      <Field
        label={<Trans>Note (optional)</Trans>}
        hint={
          <Trans>
            Why the unit has this override, such as the test it is for; never sent to SDKs
          </Trans>
        }
        error={checked ? issues.note : undefined}
      >
        <Input autoComplete="off" value={note} onChange={(event) => setNote(event.target.value)} />
      </Field>
    </DialogForm>
  );
}
