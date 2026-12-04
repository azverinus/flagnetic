import type {
  AuditEntry,
  Condition,
  Environment,
  Reference,
  RuleReference,
  Segment,
  SegmentCreate,
  SegmentPatch,
  Violation,
} from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import {
  type AttributeTypes,
  type ConditionDraft,
  conditionDraft,
  conditionIssue,
  conditionOf,
} from "./conditions";
import { configurationViolationMessage } from "./flag-detail";
import { descriptionSchema, nameSchema } from "./forms";
import { violationMessage } from "./problem-messages";
import { fingerprint } from "./structural-diff";

/**
 * A segment as its editor edits it: the fields a member changes, its key
 * aside, which never changes once the segment is created.
 */
export type SegmentDraft = {
  name: string;
  description: string;
  private: boolean;
  conditions: ConditionDraft[];
};

export function segmentDraft(segment: Segment, types: AttributeTypes): SegmentDraft {
  return {
    name: segment.name,
    description: segment.description,
    private: segment.private,
    conditions: segment.conditions.map((condition) => conditionDraft(condition, types)),
  };
}

/**
 * What a save of the draft sends: only the fields changed from the
 * segment it was filled from, so that keeping one's edits over a newer
 * version changes there only what the member changed. Conditions are a
 * list the server replaces whole, so they are sent whole when any of
 * them changed.
 */
export function segmentPatchOf(
  base: Segment,
  draft: SegmentDraft,
  types: AttributeTypes,
): SegmentPatch {
  const patch: SegmentPatch = {};
  const name = draft.name.trim();
  const description = draft.description.trim();
  if (name !== base.name) patch.name = name;
  if (description !== base.description) patch.description = description;
  if (draft.private !== base.private) patch.private = draft.private;
  const conditions = draft.conditions.map((condition) => conditionOf(condition, types));
  if (fingerprint(conditions) !== fingerprint(base.conditions)) patch.conditions = conditions;
  return patch;
}

/**
 * What the draft's conditions still need before the server would take
 * them, by the conditions' keys. A condition the segment already has is
 * not checked again: the server took it, and a version such as "2.0" it
 * accepted must not block another edit.
 */
export function segmentIssues(
  i18n: I18n,
  base: Segment | undefined,
  draft: SegmentDraft,
  types: AttributeTypes,
): Map<string, string> {
  const saved = new Set(base?.conditions.map(fingerprint));
  // A segment's conditions name attributes only: no segment, no flag.
  const context = { types, segments: new Set<string>(), flags: new Map(), self: "" };
  const issues = new Map<string, string>();
  for (const condition of draft.conditions) {
    if (saved.has(fingerprint(conditionOf(condition, types)))) continue;
    const issue = conditionIssue(i18n, condition, context);
    if (issue) issues.set(condition.key, issue);
  }
  return issues;
}

/**
 * What the draft's name and description still need, by the field's name,
 * in the words of the server's own refusal of them.
 */
export function segmentFieldIssues(i18n: I18n, draft: SegmentDraft): Map<string, string> {
  const issues = new Map<string, string>();
  const name = nameSchema(i18n).safeParse(draft.name);
  if (!name.success) issues.set("name", name.error.issues[0]!.message);
  const description = descriptionSchema(i18n).safeParse(draft.description);
  if (!description.success) issues.set("description", description.error.issues[0]!.message);
  return issues;
}

/** The fields of a segment a refusal can point at by name. */
const segmentField = /^\/(key|name|description|private)$/;

/**
 * A refusal's violations by where the editor shows them: a field by its
 * name, a condition by its key. Pointers count places in the draft as it
 * was sent; the rest is shown above the actions.
 */
export function placeSegmentRefusal(
  violations: readonly Violation[],
  sent: SegmentDraft,
): { at: Map<string, Violation>; rest: Violation[] } {
  const at = new Map<string, Violation>();
  const rest: Violation[] = [];
  for (const violation of violations) {
    const key =
      segmentField.exec(violation.pointer)?.[1] ??
      sent.conditions[Number(/^\/conditions\/(\d+)(\/|$)/.exec(violation.pointer)?.[1] ?? NaN)]
        ?.key;
    if (key === undefined) rest.push(violation);
    else if (!at.has(key)) at.set(key, violation);
  }
  return { at, rest };
}

/**
 * The sentence for a violation of a segment write: a segment's key reads
 * as every other entity's, its conditions as a rule's do.
 */
export function segmentViolationMessage(i18n: I18n, violation: Violation): string {
  return violation.pointer === "/key"
    ? violationMessage(i18n, violation)
    : configurationViolationMessage(i18n, violation);
}

/** What the create dialog asks of a new segment; its conditions are edited on its page. */
export type NewSegmentFields = {
  key: string;
  name: string;
  description: string;
  private: boolean;
};

/**
 * The segment the create dialog sends: its fields trimmed, a blank
 * description left out, and the conditions of the segment it copies, if
 * any.
 */
export function newSegmentOf(
  fields: NewSegmentFields,
  conditions: readonly Condition[] = [],
): SegmentCreate {
  const description = fields.description.trim();
  return {
    key: fields.key.trim(),
    name: fields.name.trim(),
    ...(description ? { description } : {}),
    private: fields.private,
    conditions: [...conditions],
  };
}

/** The longest key and name the server takes. */
const maxKeyLength = 64;
const maxNameLength = 200;
const copySuffix = "_copy";

/**
 * What the create dialog starts from when a segment is cloned: its
 * fields, the key and name marked as a copy and cut to what the server
 * takes, and its conditions, which the copy carries as they are.
 */
export function segmentCloneOf(
  i18n: I18n,
  segment: Segment,
): { fields: NewSegmentFields; conditions: Condition[] } {
  const name = segment.name;
  const copyName = [...i18n._(msg`${name} (copy)`)].slice(0, maxNameLength).join("");
  return {
    fields: {
      key: segment.key.slice(0, maxKeyLength - copySuffix.length) + copySuffix,
      name: copyName,
      description: segment.description,
      private: segment.private,
    },
    conditions: segment.conditions,
  };
}

/** How many flags' rules name a segment, each flag counted once whatever its environments. */
export function usedByFlags(usages: readonly Reference[]): number {
  return new Set(usages.filter((usage) => usage.kind === "flag").map((usage) => usage.key)).size;
}

/**
 * A rule as a segment's usages name it: its number in evaluation order,
 * with its description when it has one, such as "Rule 2, Beta testers".
 */
export function ruleLabel(i18n: I18n, rule: RuleReference): string {
  const { position, description } = rule;
  return description === ""
    ? i18n._(msg`Rule ${position}`)
    : i18n._(msg`Rule ${position}, ${description}`);
}

/**
 * The usages with each flag and environment once, in the order given, for
 * a list naming where a change lands rather than which rule: a flag whose
 * rules name the segment twice in one environment is named there once.
 */
export function usagePlaces(usages: readonly Reference[]): Reference[] {
  const seen = new Set<string>();
  return usages.filter((usage) => {
    const place = `${usage.kind}/${usage.key}/${usage.environment ?? ""}`;
    if (seen.has(place)) return false;
    seen.add(place);
    return true;
  });
}

/**
 * The protected environments whose rules name a segment, in environment
 * order: while there is one, a change to what the segment holds is
 * proposed rather than saved. A use named in every environment is a use
 * in each of them.
 */
export function protectedUsers(
  usages: readonly Reference[],
  environments: readonly Environment[],
): Environment[] {
  const everywhere = usages.some((usage) => usage.environment === null);
  const named = new Set(usages.map((usage) => usage.environment));
  return environments.filter(
    (environment) => environment.protected && (everywhere || named.has(environment.key)),
  );
}

/**
 * Whether a save touches what every environment's ruleset carries, the
 * conditions and the private switch, which a protected environment's use
 * makes a proposal; the name and the description are saved at once.
 */
export function proposesChange(patch: SegmentPatch): boolean {
  return patch.conditions !== undefined || patch.private !== undefined;
}

function isSegment(value: unknown): value is Segment {
  if (typeof value !== "object" || value === null) return false;
  const segment = value as Partial<Segment>;
  return (
    typeof segment.key === "string" &&
    typeof segment.name === "string" &&
    typeof segment.description === "string" &&
    typeof segment.private === "boolean" &&
    Array.isArray(segment.conditions)
  );
}

/**
 * The segment on each side of an audit entry, where that side holds one:
 * none before its creation, none after its deletion.
 */
export function segmentSides(entry: AuditEntry): { before?: Segment; after?: Segment } {
  return {
    before: isSegment(entry.before) ? entry.before : undefined,
    after: isSegment(entry.after) ? entry.after : undefined,
  };
}

/** The private facet's values: the private segments, and the others. */
export type PrivateFacet = "private" | "not_private";

/**
 * The segments list's search parameters, so a filtered view can be
 * shared and survives a reload. `q` is matched in the key or the name;
 * `private` keeps the private segments, the others, or both; `create`
 * opens the create dialog, so a link can open it and Back closes it. The
 * server lists every segment of a project at once, so the console
 * filters what it read.
 */
export type SegmentsSearch = { q?: string; private?: PrivateFacet[]; create?: true };

/**
 * One value of the private facet. An address written before the facet
 * held `true` for the private segments and `false` for the others.
 */
function privateFacet(value: unknown): PrivateFacet | undefined {
  if (value === "private" || value === true || value === "true") return "private";
  if (value === "not_private" || value === false || value === "false") return "not_private";
  return undefined;
}

/** Reads the segments list's search parameters, dropping what it cannot read. */
export function validateSegmentsSearch(search: Record<string, unknown>): SegmentsSearch {
  const out: SegmentsSearch = {};
  if (typeof search.q === "string" && search.q.trim() !== "") out.q = search.q.trim();
  const facet = (Array.isArray(search.private) ? search.private : [search.private])
    .map(privateFacet)
    .filter((value) => value !== undefined);
  if (facet.length > 0) out.private = [...new Set(facet)];
  if (search.create === true || search.create === "true") out.create = true;
  return out;
}

/** The segments the filters keep, in the order they were listed. */
export function filterSegments<T extends Segment>(
  segments: readonly T[],
  search: SegmentsSearch,
): T[] {
  const text = search.q?.toLowerCase();
  const kept = new Set(search.private ?? []);
  return segments.filter(
    (segment) =>
      (text === undefined ||
        segment.key.toLowerCase().includes(text) ||
        segment.name.toLowerCase().includes(text)) &&
      (kept.size === 0 || kept.has(segment.private ? "private" : "not_private")),
  );
}
