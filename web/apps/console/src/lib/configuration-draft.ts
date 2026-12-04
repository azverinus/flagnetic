import type {
  FlagConfiguration,
  FlagConfigurationPut,
  Override,
  Prerequisite,
  Violation,
} from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { AttributeTypes } from "./conditions";
import { newRuleKey, type RuleDraft, ruleDrafts, ruleInputs } from "./rule-editor";
import { diffConfigurations, fingerprint } from "./structural-diff";

/**
 * A flag's configuration in one environment as the editor drafts it:
 * everything one Save replaces, whether the flag is on and its overrides
 * included, so the switch, the overrides and the rules are saved, or
 * proposed, together.
 */
export type ConfigurationDraft = {
  on: boolean;
  offVariation: string;
  fallthrough: string;
  prerequisites: PrerequisiteDraft[];
  overrides: OverrideDraft[];
  rules: RuleDraft[];
};

export type PrerequisiteDraft = { key: string; flag: string; variation: string };

/**
 * An override as the draft holds it, keyed by its unit, which holds one
 * override at most; who wrote it last is known only for a saved one.
 */
export type OverrideDraft = {
  key: string;
  unit_type: string;
  unit_id: string;
  variation: string;
  note: string | null;
  added_by?: string | null;
};

/** A draft and the configuration it is based on, whose version a save names. */
export type EditorState = { base: FlagConfiguration; draft: ConfigurationDraft };

let prerequisitesMade = 0;

export function newPrerequisite(): PrerequisiteDraft {
  prerequisitesMade += 1;
  return { key: `prerequisite-${prerequisitesMade}`, flag: "", variation: "" };
}

/** The key of the unit an override is for: its unit type and unit ID. */
export function unitKey(override: Pick<Override, "unit_type" | "unit_id">): string {
  return JSON.stringify([override.unit_type, override.unit_id]);
}

export function overrideDraft(
  override: Pick<Override, "unit_type" | "unit_id" | "variation"> &
    Partial<Pick<Override, "note" | "added_by">>,
): OverrideDraft {
  return {
    key: unitKey(override),
    unit_type: override.unit_type,
    unit_id: override.unit_id,
    variation: override.variation,
    note: override.note ?? null,
    ...(override.added_by === undefined ? {} : { added_by: override.added_by }),
  };
}

function prerequisiteDrafts(prerequisites: readonly Prerequisite[]): PrerequisiteDraft[] {
  return prerequisites.map((prerequisite) => ({ ...newPrerequisite(), ...prerequisite }));
}

export function configurationDraft(
  configuration: FlagConfiguration,
  types: AttributeTypes,
): ConfigurationDraft {
  return {
    on: configuration.on,
    offVariation: configuration.off_variation,
    fallthrough: configuration.fallthrough,
    prerequisites: prerequisiteDrafts(configuration.prerequisites),
    overrides: configuration.overrides.map(overrideDraft),
    rules: ruleDrafts(configuration.rules, types),
  };
}

function prerequisitesOf(drafts: readonly PrerequisiteDraft[]): Prerequisite[] {
  return drafts.map(({ flag, variation }) => ({ flag, variation }));
}

function overridesOf(
  overrides: ReadonlyArray<Pick<Override, "unit_type" | "unit_id" | "variation" | "note">>,
) {
  return overrides.map(({ unit_type, unit_id, variation, note }) => ({
    unit_type,
    unit_id,
    variation,
    note: note ?? null,
  }));
}

/** What a draft owns of a configuration, as a replace sends it, for comparing two of them. */
function owned(configuration: FlagConfiguration, types: AttributeTypes) {
  return ownedOf(configurationDraft(configuration, types), types);
}

function ownedOf(draft: ConfigurationDraft, types: AttributeTypes) {
  return {
    on: draft.on,
    off_variation: draft.offVariation,
    fallthrough: draft.fallthrough,
    prerequisites: prerequisitesOf(draft.prerequisites),
    overrides: overridesOf(draft.overrides),
    rules: ruleInputs(draft.rules, types),
  };
}

type Owned = ReturnType<typeof ownedOf>;

/** The parts of a configuration that differ between two of them. */
function differing(a: Owned, b: Owned): Array<keyof Owned> {
  return (Object.keys(a) as Array<keyof Owned>).filter(
    (field) => fingerprint(a[field]) !== fingerprint(b[field]),
  );
}

/**
 * Whether the draft differs from the configuration it is based on. The
 * prerequisites and overrides are compared as sets, by the flag and the
 * unit each names, as the change count and a change request's diff read
 * them: a removed one added back unchanged lands at the end of its list,
 * and that alone is no change to save or to warn about.
 */
export function isDraftDirty(state: EditorState, types: AttributeTypes): boolean {
  return (
    fingerprint(unordered(owned(state.base, types))) !==
    fingerprint(unordered(ownedOf(state.draft, types)))
  );
}

function unordered(configuration: Owned): Owned {
  const by =
    <T>(key: (item: T) => string) =>
    (a: T, b: T) =>
      key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
  return {
    ...configuration,
    prerequisites: [...configuration.prerequisites].sort(
      by((prerequisite: Prerequisite) => prerequisite.flag),
    ),
    overrides: [...configuration.overrides].sort(by(unitKey)),
  };
}

/** The replace a save sends: the whole configuration as drafted. */
export function configurationPutOf(
  state: EditorState,
  types: AttributeTypes,
): FlagConfigurationPut {
  return ownedOf(state.draft, types);
}

/**
 * How many changes the draft holds: one for the switch, the off and the
 * fallthrough variation each, and one for each prerequisite, override and
 * rule it adds, removes or changes, as the change request's diff lists them.
 */
export function changeCount(state: EditorState, types: AttributeTypes): number {
  const put = configurationPutOf(state, types);
  return diffConfigurations(state.base, {
    ...put,
    prerequisites: put.prerequisites ?? [],
    overrides: put.overrides ?? [],
    rules: (put.rules ?? []).map((rule) => ({
      ...rule,
      description: rule.description ?? "",
      conditions: rule.conditions ?? [],
    })),
  }).length;
}

/**
 * The draft with another environment's targeting copied in: its off and
 * fallthrough variations, its prerequisites and its rules, as new rules,
 * since a write takes neither another configuration's rule identifiers
 * nor its rollout salts. The flag stays on or off as drafted, so a copy
 * never switches it by accident, and keeps its overrides unless asked to
 * take the other environment's, which are kept for particular units.
 */
export function copiedDraft(
  draft: ConfigurationDraft,
  source: FlagConfiguration,
  types: AttributeTypes,
  replace: { overrides: boolean },
): ConfigurationDraft {
  return {
    on: draft.on,
    offVariation: source.off_variation,
    fallthrough: source.fallthrough,
    prerequisites: prerequisiteDrafts(source.prerequisites),
    overrides: replace.overrides ? source.overrides.map(overrideDraft) : draft.overrides,
    rules: ruleDrafts(source.rules, types).map((card) => {
      const { salt: _salt, ...serve } = card.serve;
      return { ...card, key: newRuleKey(), id: undefined, serve };
    }),
  };
}

/** A saved item the draft removed, and the place it held in the saved configuration. */
export type Removed<T> = { at: number } & T;

/** The saved rules the draft removed, which it shows struck through until saved. */
export function removedRules(
  state: EditorState,
  types: AttributeTypes,
): Array<Removed<{ rule: RuleDraft }>> {
  const kept = new Set(state.draft.rules.flatMap((card) => (card.id ? [card.id] : [])));
  return ruleDrafts(state.base.rules, types).flatMap((rule, at) =>
    rule.id && !kept.has(rule.id) ? [{ rule, at }] : [],
  );
}

/** The saved prerequisites the draft no longer names, by the flag each requires. */
export function removedPrerequisites(
  state: EditorState,
): Array<Removed<{ prerequisite: Prerequisite }>> {
  const kept = new Set(state.draft.prerequisites.map((prerequisite) => prerequisite.flag));
  return state.base.prerequisites.flatMap((prerequisite, at) =>
    kept.has(prerequisite.flag) ? [] : [{ prerequisite, at }],
  );
}

/** The saved overrides the draft removed, by their units. */
export function removedOverrides(state: EditorState): Array<Removed<{ override: Override }>> {
  const kept = new Set(state.draft.overrides.map((override) => override.key));
  return state.base.overrides.flatMap((override, at) =>
    kept.has(unitKey(override)) ? [] : [{ override, at }],
  );
}

/**
 * What is left and what was removed in one list, each removed item at
 * the place it held, or at the end when fewer are left before it; an
 * item left carries its index among those left.
 */
export function interleave<T, R>(
  left: readonly T[],
  removed: ReadonlyArray<{ item: R; at: number }>,
): Array<{ item: T; index: number } | { item: R; removed: true }> {
  const out: Array<{ item: T; index: number } | { item: R; removed: true }> = left.map(
    (item, index) => ({ item, index }),
  );
  for (const { item, at } of [...removed].sort((a, b) => a.at - b.at)) {
    out.splice(Math.min(at, out.length), 0, { item, removed: true });
  }
  return out;
}

/**
 * What a draft does when a newer version of its configuration arrives,
 * read again or answered by an immediate write such as the kill switch:
 * a clean draft follows it. A dirty one takes it as its base, with the
 * newer switch or overrides, when it changed nothing but those and the
 * draft left what it changed alone, as a kill switch or an override
 * written through the API does; otherwise the draft keeps its base, so
 * its save meets the newer version and the member sees who saved it.
 */
export function arrive(
  state: EditorState,
  incoming: FlagConfiguration,
  types: AttributeTypes,
): EditorState {
  if (incoming.version === state.base.version) return state;
  if (!isDraftDirty(state, types)) {
    return { base: incoming, draft: configurationDraft(incoming, types) };
  }
  const base = owned(state.base, types);
  const theirs = differing(base, owned(incoming, types));
  const mine = new Set(differing(base, ownedOf(state.draft, types)));
  const quiet = theirs.every(
    (field) => (field === "on" || field === "overrides") && !mine.has(field),
  );
  if (!quiet) return state;
  const fresh = configurationDraft(incoming, types);
  return {
    base: incoming,
    draft: {
      ...state.draft,
      ...(theirs.includes("on") ? { on: fresh.on } : {}),
      ...(theirs.includes("overrides") ? { overrides: fresh.overrides } : {}),
    },
  };
}

/**
 * The draft reapplied onto a newer version of its configuration, after a
 * save met it. Each field the draft changed keeps the draft's value and
 * every other takes the newer one. Rules are matched by identifier: a
 * rule the draft edited is the draft's card, another the newer version's
 * rule, and a rule the draft removed stays removed. When the draft
 * reordered its rules, they take the draft's order within the places
 * they hold; rules only the other side added keep theirs. The draft's new
 * cards, and edited cards whose rule the other side removed, are
 * appended, marked, without identifiers, to save as new rules.
 */
export function reapply(
  state: EditorState,
  fresh: FlagConfiguration,
  types: AttributeTypes,
): EditorState {
  if (!isDraftDirty(state, types)) {
    return { base: fresh, draft: configurationDraft(fresh, types) };
  }
  const { base, draft } = state;
  const freshDraft = configurationDraft(fresh, types);
  const changed = <T>(mine: T, theirs: T) => fingerprint(mine) !== fingerprint(theirs);

  const baseRules = new Map(
    ruleDrafts(base.rules, types).map((card) => [card.id!, fingerprint(ruleInputs([card], types))]),
  );
  const edited = (card: RuleDraft) =>
    card.id === undefined || baseRules.get(card.id) !== fingerprint(ruleInputs([card], types));
  const draftById = new Map(draft.rules.flatMap((card) => (card.id ? [[card.id, card]] : [])));
  const freshIds = new Set(fresh.rules.map((rule) => rule.id));
  const freshSalt = new Map(fresh.rules.map((rule) => [rule.id, rule.serve.salt]));

  const rules: RuleDraft[] = [];
  for (const card of freshDraft.rules) {
    const id = card.id!;
    const mine = draftById.get(id);
    if (baseRules.has(id) && !mine) continue;
    if (mine && edited(mine)) {
      const salt = freshSalt.get(id);
      const { salt: _stale, ...serve } = mine.serve;
      rules.push({ ...mine, serve: salt ? { ...serve, salt } : serve });
    } else {
      rules.push(card);
    }
  }

  // The draft's own order of the rules it kept, put into the places they hold now.
  const kept = (ids: readonly string[]) =>
    ids.filter((id) => baseRules.has(id) && draftById.has(id) && freshIds.has(id));
  const baseOrder = kept(base.rules.map((rule) => rule.id));
  const draftOrder = kept(draft.rules.flatMap((card) => (card.id ? [card.id] : [])));
  if (baseOrder.join("\n") !== draftOrder.join("\n")) {
    const places = rules.flatMap((card, index) =>
      card.id && draftOrder.includes(card.id) ? [index] : [],
    );
    const byId = new Map(rules.map((card) => [card.id, card]));
    places.forEach((place, at) => {
      rules[place] = byId.get(draftOrder[at])!;
    });
  }

  for (const card of draft.rules) {
    const unmatched = card.id === undefined || (!freshIds.has(card.id) && edited(card));
    if (!unmatched) continue;
    const { salt: _salt, ...serve } = card.serve;
    rules.push({ ...card, key: newRuleKey(), id: undefined, serve, reapplied: true });
  }

  const start = configurationDraft(base, types);
  return {
    base: fresh,
    draft: {
      on: draft.on !== start.on ? draft.on : freshDraft.on,
      overrides: reappliedOverrides(start.overrides, draft.overrides, freshDraft.overrides),
      offVariation: changed(draft.offVariation, start.offVariation)
        ? draft.offVariation
        : freshDraft.offVariation,
      fallthrough: changed(draft.fallthrough, start.fallthrough)
        ? draft.fallthrough
        : freshDraft.fallthrough,
      prerequisites: changed(
        prerequisitesOf(draft.prerequisites),
        prerequisitesOf(start.prerequisites),
      )
        ? draft.prerequisites
        : freshDraft.prerequisites,
      rules,
    },
  };
}

/**
 * The newer version's overrides with the draft's own edits on them: an
 * override the draft removed is removed, one it added or changed is the
 * draft's, at the end when the newer version has none for its unit.
 */
function reappliedOverrides(
  start: readonly OverrideDraft[],
  draft: readonly OverrideDraft[],
  fresh: readonly OverrideDraft[],
): OverrideDraft[] {
  const before = new Map(
    start.map((override) => [override.key, fingerprint(overridesOf([override]))]),
  );
  const mine = new Map(draft.map((override) => [override.key, override]));
  const edited = draft.filter(
    (override) => before.get(override.key) !== fingerprint(overridesOf([override])),
  );
  const editedKeys = new Set(edited.map((override) => override.key));
  const out = fresh.flatMap((override) => {
    if (before.has(override.key) && !mine.has(override.key)) return [];
    return [editedKeys.has(override.key) ? mine.get(override.key)! : override];
  });
  const placed = new Set(out.map((override) => override.key));
  return [...out, ...edited.filter((override) => !placed.has(override.key))];
}

/**
 * A refusal's violations by where the editor shows them: `off_variation`
 * and `fallthrough` by name, a prerequisite, override, rule or condition by its
 * key, and what a rule serves by the rule's key and `/serve`. Pointers
 * count places in the draft as it was sent; the rest is shown above Save.
 */
export function placeRefusal(
  violations: readonly Violation[],
  sent: ConfigurationDraft,
): { at: Map<string, Violation>; rest: Violation[] } {
  const at = new Map<string, Violation>();
  const rest: Violation[] = [];
  const pin = (key: string | undefined, violation: Violation) => {
    if (key === undefined) rest.push(violation);
    else if (!at.has(key)) at.set(key, violation);
  };
  for (const violation of violations) {
    const field = /^\/(off_variation|fallthrough)$/.exec(violation.pointer);
    if (field) {
      pin(field[1], violation);
      continue;
    }
    const prerequisite = /^\/prerequisites\/(\d+)(\/|$)/.exec(violation.pointer);
    if (prerequisite) {
      pin(sent.prerequisites[Number(prerequisite[1])]?.key, violation);
      continue;
    }
    const override = /^\/overrides\/(\d+)(\/|$)/.exec(violation.pointer);
    if (override) {
      pin(sent.overrides[Number(override[1])]?.key, violation);
      continue;
    }
    const rule = /^\/rules\/(\d+)(?:\/(conditions\/(\d+)|serve))?(\/|$)/.exec(violation.pointer);
    if (rule) {
      const card = sent.rules[Number(rule[1])];
      if (rule[3] !== undefined) pin(card?.conditions[Number(rule[3])]?.key, violation);
      else if (rule[2] === "serve") pin(card && `${card.key}/serve`, violation);
      else pin(card?.key, violation);
      continue;
    }
    rest.push(violation);
  }
  return { at, rest };
}

/**
 * What the flag-level prerequisites still need, by their keys: another
 * flag of the project that is not archived, named once, and one of its
 * variations.
 */
export function prerequisiteIssues(
  i18n: I18n,
  prerequisites: readonly PrerequisiteDraft[],
  context: { flags: ReadonlyMap<string, readonly string[]>; self: string },
): Map<string, string> {
  const issues = new Map<string, string>();
  const seen = new Set<string>();
  for (const prerequisite of prerequisites) {
    const issue = (() => {
      if (prerequisite.flag === "") return i18n._(msg`Choose a flag.`);
      if (prerequisite.flag === context.self) return i18n._(msg`A flag cannot require itself.`);
      if (seen.has(prerequisite.flag)) return i18n._(msg`This flag is already a prerequisite.`);
      const variations = context.flags.get(prerequisite.flag);
      if (!variations) return i18n._(msg`The project has no such flag, or it is archived.`);
      if (prerequisite.variation === "") return i18n._(msg`Choose a variation.`);
      if (!variations.includes(prerequisite.variation)) {
        return i18n._(msg`The flag has no such variation.`);
      }
      return undefined;
    })();
    seen.add(prerequisite.flag);
    if (issue) issues.set(prerequisite.key, issue);
  }
  return issues;
}
