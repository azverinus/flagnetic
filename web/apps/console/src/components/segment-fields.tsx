import { Trans, useLingui } from "@lingui/react/macro";
import { PlusIcon } from "lucide-react";

import { ConditionRow } from "@/components/condition-row";
import { SegmentSentence } from "@/components/segment-sentence";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SwitchField } from "@/components/ui/switch-field";
import { Textarea } from "@/components/ui/textarea";
import { type AttributeOption, newAttributeCondition } from "@/lib/conditions";
import { formatNumber } from "@/i18n/format";
import { maxConditions } from "@/lib/rule-editor";
import type { SegmentDraft } from "@/lib/segments";

export type SegmentFieldsProps = {
  draft: SegmentDraft;
  onChange: (next: SegmentDraft) => void;
  /** What is wrong, by a field's name or a condition's key. */
  errors: ReadonlyMap<string, string>;
  disabled?: boolean;
};

/**
 * A segment's details, its conditions aside: the name, the key, which
 * never changes and is shown read-only, the description and the private
 * switch.
 */
export function SegmentDetailsFields({
  segmentKey,
  draft,
  onChange,
  errors,
  disabled = false,
}: SegmentFieldsProps & { segmentKey: string }) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={<Trans>Name</Trans>} error={errors.get("name")}>
          <Input
            autoComplete="off"
            disabled={disabled}
            value={draft.name}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
          />
        </Field>
        <Field
          label={<Trans>Key</Trans>}
          hint={<Trans>How rules name the segment; it never changes</Trans>}
        >
          <Input readOnly className="font-mono" value={segmentKey} />
        </Field>
      </div>
      <Field label={<Trans>Description</Trans>} error={errors.get("description")}>
        <Textarea
          rows={3}
          disabled={disabled}
          value={draft.description}
          onChange={(event) => onChange({ ...draft, description: event.target.value })}
        />
      </Field>
      <div className="flex flex-col gap-1.5">
        <SwitchField
          label={<Trans>Private</Trans>}
          hint={
            <Trans>
              Its conditions never leave the server: only server-side evaluation uses it, and a
              client SDK key never receives it.
            </Trans>
          }
          checked={draft.private}
          disabled={disabled}
          onCheckedChange={(checked) => onChange({ ...draft, private: checked })}
        />
        {errors.get("private") ? (
          <p role="alert" className="text-sm text-destructive">
            {errors.get("private")}
          </p>
        ) : null}
      </div>
    </>
  );
}

/** No segment and no flag: a segment's conditions name attributes only. */
const noSegments: never[] = [];
const noFlags = new Map<string, readonly string[]>();

/**
 * A segment's conditions, which must all hold: the sentence they read as,
 * then each edited in the same row as a rule's conditions.
 */
export function SegmentConditionsFields({
  draft,
  onChange,
  attributes,
  errors,
  disabled = false,
}: SegmentFieldsProps & {
  /** The attributes and unit types a condition can name. */
  attributes: readonly AttributeOption[];
}) {
  const { i18n, t } = useLingui();
  const full = draft.conditions.length >= maxConditions;
  const maxConditionsText = formatNumber(i18n, maxConditions);

  return (
    <div className="flex flex-col gap-3">
      <SegmentSentence conditions={draft.conditions} />
      {draft.conditions.length > 0 ? (
        <ol aria-label={t`Conditions`} className="flex flex-col gap-2">
          {draft.conditions.map((condition, index) => (
            <ConditionRow
              key={condition.key}
              position={index + 1}
              condition={condition}
              onChange={(next) =>
                onChange({
                  ...draft,
                  conditions: draft.conditions.map((other) =>
                    other.key === condition.key ? next : other,
                  ),
                })
              }
              onRemove={() =>
                onChange({
                  ...draft,
                  conditions: draft.conditions.filter((other) => other.key !== condition.key),
                })
              }
              attributes={attributes}
              segments={noSegments}
              flags={noFlags}
              error={errors.get(condition.key)}
              disabled={disabled}
            />
          ))}
        </ol>
      ) : null}
      {disabled ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={full || attributes.length === 0}
            onClick={() => {
              const first = attributes[0]!;
              onChange({
                ...draft,
                conditions: [...draft.conditions, newAttributeCondition(first.key, first.type)],
              });
            }}
          >
            <PlusIcon aria-hidden />
            <Trans>Add condition</Trans>
          </Button>
          {full ? (
            <p className="text-sm text-muted-foreground">
              <Trans>A segment has at most {maxConditionsText} conditions.</Trans>
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
