import {
  type FlagType,
  type ListFlagsData,
  type StaleReason,
  type Violation,
  zFlagCreate,
  zFlagType,
  zStaleReason,
} from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { z } from "zod";

import { ApiError } from "./errors";
import { fitsRule } from "./forms";
import { violationAt, violationMessage } from "./problem-messages";
import { valuesOf } from "./search-params";

/** What a flag's configuration in the list's environment is filtered by. */
export type FlagStateFilter = "on" | "off" | "rules" | "rollout" | "experiment";

export const flagStateFilters: readonly FlagStateFilter[] = [
  "on",
  "off",
  "rules",
  "rollout",
  "experiment",
];

/** How the flags list is ordered: by key, by name, or the latest change to a definition first. */
export type FlagsSort = "key" | "name" | "updated";

export const flagsSorts: readonly FlagsSort[] = ["key", "name", "updated"];

/**
 * The flags the list shows besides every flag not archived: the stale ones
 * only, or the archived ones instead. A view is how the list is read, not
 * a filter, so clearing the filters keeps it.
 */
export type FlagsView = "stale" | "archived";

export const flagsViews: readonly FlagsView[] = ["stale", "archived"];

/** How many flags a page of the list holds. */
export const flagsPageSize = 50;

/**
 * The flags list's view, filters and page as search parameters, so a
 * filtered view and its page can be shared and survive a reload. A filter
 * that takes several values holds them as the parameter repeated, any of
 * them listing a flag. `environment` is the environment the list shows and
 * `state` is judged in, by key; `tag` matches exactly; `owner` is a
 * member's identifier; `stale_reason` narrows the stale view to the flags
 * stale for any of those reasons; `differs_between` is two environment
 * keys, comma separated, the first the environment shown, listing the
 * flags whose configurations differ between them; `cursor` is the
 * server's keyset cursor of the page shown; `create` opens the dialog
 * creating a flag, so a link can open it and Back closes it.
 */
export type FlagsSearch = {
  environment?: string;
  view?: FlagsView;
  q?: string;
  type?: FlagType[];
  tag?: string[];
  owner?: string[];
  state?: FlagStateFilter[];
  stale_reason?: StaleReason[];
  differs_between?: string;
  sort?: FlagsSort;
  cursor?: string;
  create?: true;
};

/** The search parameters the toolbar's facets write, which its Reset clears. */
export const flagsFacets = [
  "state",
  "type",
  "owner",
  "tag",
  "stale_reason",
  "differs_between",
] as const satisfies readonly (keyof FlagsSearch)[];

/** Every type a flag can have, in the order a member chooses among them. */
export const flagTypes: readonly FlagType[] = zFlagType.options;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** An environment's key, as the server writes every key but a flag's. */
const environmentKey = /^[a-z][a-z0-9_-]{0,63}$/;

function oneOf<T extends string>(options: readonly T[], value: unknown): T | undefined {
  return options.find((option) => option === value);
}

/** The values a parameter holds, trimmed, once each, in the order given; none as no list. */
function textValues(value: unknown): string[] | undefined {
  const out = [...new Set(valuesOf(value).map((item) => item.trim()))].filter(Boolean);
  return out.length > 0 ? out : undefined;
}

/** The values among options a parameter holds, in the options' order; none as no list. */
function optionValues<T extends string>(options: readonly T[], value: unknown): T[] | undefined {
  const given = valuesOf(value);
  const out = options.filter((option) => given.includes(option));
  return out.length > 0 ? out : undefined;
}

/** Two different environment keys, comma separated, as the address holds a comparison. */
function environmentPair(value: unknown): [string, string] | undefined {
  const parts = text(value)?.split(",");
  if (parts?.length !== 2) return undefined;
  const [a, b] = parts as [string, string];
  return environmentKey.test(a) && environmentKey.test(b) && a !== b ? [a, b] : undefined;
}

/**
 * Reads the flags list's search parameters, dropping anything the server
 * would refuse, so a mistyped address opens the list rather than an error.
 * An address of before the views, `archived=true`, opens the archived
 * view. A comparison is always with the environment shown: one that leaves
 * out the environment the address names shows the comparison's first.
 */
export function validateFlagsSearch(search: Record<string, unknown>): FlagsSearch {
  const out: FlagsSearch = {};
  for (const name of ["environment", "q", "cursor"] as const) {
    const value = text(search[name]);
    if (value !== undefined) out[name] = value;
  }
  const view =
    oneOf(flagsViews, search.view) ??
    (search.archived === true || search.archived === "true" ? "archived" : undefined);
  if (view) out.view = view;
  const type = optionValues(flagTypes, search.type);
  if (type) out.type = type;
  const tag = textValues(search.tag);
  if (tag) out.tag = tag;
  const owner = textValues(search.owner);
  if (owner) out.owner = owner;
  const state = optionValues(flagStateFilters, search.state);
  if (state) out.state = state;
  const reasons = optionValues(zStaleReason.options, search.stale_reason);
  if (reasons && view === "stale") out.stale_reason = reasons;
  const pair = environmentPair(search.differs_between);
  if (pair) {
    const [first, second] = pair;
    if (out.environment === second) {
      out.differs_between = `${second},${first}`;
    } else {
      out.environment = first;
      out.differs_between = `${first},${second}`;
    }
  }
  const sort = oneOf(flagsSorts, search.sort);
  if (sort) out.sort = sort;
  if (search.create === true || search.create === "true") out.create = true;
  return out;
}

/**
 * Whether any filter is set: the search or a facet. The environment, the
 * view, the order, the page and the create dialog choose how the flags are
 * shown, so none of them counts.
 */
export function isFlagsFiltered(search: FlagsSearch): boolean {
  return (
    search.q !== undefined ||
    flagsFacets.some(
      (name) =>
        search[name] !== undefined && (name !== "state" || search.environment !== undefined),
    )
  );
}

/**
 * The list request of a search: the state only with the environment it is
 * judged in, which the server requires, the view as the filter it is, the
 * comparison as the pair of keys it takes, and a page of `flagsPageSize`.
 */
export function listFlagsQueryOf(search: FlagsSearch): NonNullable<ListFlagsData["query"]> {
  const pair = environmentPair(search.differs_between);
  return {
    limit: flagsPageSize,
    ...(search.q ? { q: search.q } : {}),
    ...(search.environment ? { environment: search.environment } : {}),
    ...(search.type ? { type: search.type } : {}),
    ...(search.tag ? { tag: search.tag } : {}),
    ...(search.owner ? { owner: search.owner } : {}),
    ...(search.state && search.environment ? { state: search.state } : {}),
    ...(search.view === "archived" ? { archived: true } : {}),
    ...(search.view === "stale" ? { stale: true } : {}),
    ...(search.view === "stale" && search.stale_reason
      ? { stale_reason: search.stale_reason }
      : {}),
    ...(pair ? { differs_between: pair } : {}),
    ...(search.sort ? { sort: search.sort } : {}),
    ...(search.cursor ? { cursor: search.cursor } : {}),
  };
}

/**
 * The search the list shows in an environment, the one resolved for the
 * page. A comparison is with the environment shown, so a pair whose first
 * is another one is dropped: the address can hold one whose environment
 * the project no longer has, the page then showing another in its place,
 * and sending that pair would compare two environments neither of which
 * is on the screen.
 */
export function inEnvironment(search: FlagsSearch, environment: string | undefined): FlagsSearch {
  const { differs_between: pair, ...rest } = search;
  const kept = environment !== undefined && environmentPair(pair)?.[0] === environment;
  return { ...rest, environment, ...(kept ? { differs_between: pair } : {}) };
}

/**
 * The environment a comparison in the address sets beside the one shown,
 * which the "Differs from" facet holds.
 */
export function comparedWith(search: FlagsSearch): string | undefined {
  return environmentPair(search.differs_between)?.[1];
}

/**
 * The environment the flags list shows, among the project's environment
 * keys in their order: the one the address names, else the one this
 * browser showed last for the project, else the first.
 */
export function resolveEnvironment(
  keys: readonly string[],
  asked: string | undefined,
  remembered: string | null,
): string | undefined {
  if (asked !== undefined && keys.includes(asked)) return asked;
  if (remembered !== null && keys.includes(remembered)) return remembered;
  return keys[0];
}

const variationField = /^\/variations\/\d+\/(key|value)(\/|$)/;

/**
 * The sentence for a violation of a flag write. A flag's key and its
 * variations' keys follow rules of their own, wider than the keys of
 * other entities, and a variation's value is of the flag's type, so those
 * violations read differently here; every other reads as anywhere else.
 */
export function flagViolationMessage(i18n: I18n, violation: Violation): string {
  const field = variationField.exec(violation.pointer)?.[1];
  if (violation.code === "invalid_key" && violation.pointer === "/key") {
    return i18n._(msg`Start with a letter; then letters, digits, ., - and _, at most 128 in all.`);
  }
  if (violation.code === "invalid_key" && field === "key") {
    return i18n._(msg`Letters, digits, ., - and _, at most 64.`);
  }
  if (violation.code === "duplicate" && field === "key") {
    return i18n._(msg`Another variation has this key.`);
  }
  if (violation.code === "too_long" && field === "value") {
    return i18n._(msg`A value has at most 64 KiB of compact JSON.`);
  }
  if (violation.code === "invalid_type" && field === "value") {
    return i18n._(msg`Enter a value of the flag's type.`);
  }
  return violationMessage(i18n, violation);
}

/** What the refusal of a flag write says of the field at pointer, if anything. */
export function flagRefusalAt(i18n: I18n, refusal: unknown, pointer: string): string | undefined {
  if (!(refusal instanceof ApiError)) return undefined;
  const violation = violationAt(refusal, pointer);
  return violation && flagViolationMessage(i18n, violation);
}

/** The server's rules for a flag's tags: how many, and how long each. */
const tagRules = zFlagCreate.shape.tags.unwrap();

/** A flag's tags, checked by the server's rules before it is asked. */
export function tagsSchema(i18n: I18n) {
  return (
    z
      .array(z.string())
      .refine((tags) => tags.every((tag) => fitsRule(tagRules.element, tag)), {
        message: i18n._(msg`A tag has at most 64 characters.`),
      })
      // The count only: each tag is held to its bound in code points above.
      .refine((tags) => tagRules.safeParse(tags.map(() => "t")).success, {
        message: i18n._(msg`A flag has at most 50 tags.`),
      })
  );
}

/** The first instant of a day (YYYY-MM-DD) in the member's time zone. */
export function startOfDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, date).toISOString();
}

/** The day (YYYY-MM-DD) an instant falls on in the member's time zone. */
export function dayOf(instant: string): string {
  const date = new Date(instant);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A flag type as a member reads it. */
export function flagTypeName(i18n: I18n, type: FlagType): string {
  switch (type) {
    case "boolean":
      return i18n._(msg`Boolean`);
    case "string":
      return i18n._(msg`String`);
    case "number":
      return i18n._(msg`Number`);
    case "json":
      return i18n._(msg`JSON`);
  }
}
