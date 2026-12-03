import {
  type ChangeRequest,
  type ChangeRequestKind,
  type ChangeRequestState,
  type FlagConfiguration,
  type ListChangeRequestsData,
  type PatchOperation,
  zChangeRequestKind,
  zChangeRequestState,
} from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { Permission } from "./access-names";
import { valuesOf } from "./search-params";

export const changeRequestStates: readonly ChangeRequestState[] = zChangeRequestState.options;
export const changeRequestKinds: readonly ChangeRequestKind[] = zChangeRequestKind.options;

export function changeRequestStateName(i18n: I18n, state: ChangeRequestState): string {
  switch (state) {
    case "draft":
      return i18n._(msg`Draft`);
    case "open":
      return i18n._(msg`Open`);
    case "approved":
      return i18n._(msg`Approved`);
    case "rejected":
      return i18n._(msg`Rejected`);
    case "applied":
      return i18n._(msg`Applied`);
    case "cancelled":
      return i18n._(msg`Cancelled`);
    case "superseded":
      return i18n._(msg`Superseded`);
  }
}

export function changeRequestKindName(i18n: I18n, kind: ChangeRequestKind): string {
  switch (kind) {
    case "flag_configuration":
      return i18n._(msg`Flag configuration`);
    case "definition":
      return i18n._(msg`Definition`);
    case "experiment":
      return i18n._(msg`Experiment`);
  }
}

/**
 * Which change requests the list shows: those awaiting the caller's
 * decision, the caller's own, or all of the project's.
 */
export type ChangeRequestsTab = "awaiting" | "mine" | "all";

/**
 * The change requests list's view and filters as search parameters, as the
 * API takes them, so a filtered view and its page can be shared and
 * survive a reload. No view is all of them. A facet holding several values
 * matches any of them, and is the parameter repeated in the address.
 */
export type ChangeRequestsSearch = {
  tab?: Exclude<ChangeRequestsTab, "all">;
  flag?: string[];
  environment?: string[];
  kind?: ChangeRequestKind[];
  state?: ChangeRequestState[];
  /** Only those with an apply time (true) or only those without one (false). */
  scheduled?: boolean;
  /** The members or project tokens who wrote them. */
  author?: string[];
  cursor?: string;
};

/** The list facets the search holds, each as the parameter of the same name. */
export const changeRequestsFacets = [
  "state",
  "kind",
  "flag",
  "environment",
  "scheduled",
  "author",
] as const;

function nonEmpty<T>(values: T[]): T[] | undefined {
  return values.length > 0 ? values : undefined;
}

export function validateChangeRequestsSearch(
  search: Record<string, unknown>,
): ChangeRequestsSearch {
  const out: ChangeRequestsSearch = {};
  if (search.tab === "awaiting" || search.tab === "mine") out.tab = search.tab;
  if (typeof search.cursor === "string" && search.cursor !== "") out.cursor = search.cursor;
  for (const name of ["flag", "environment", "author"] as const) {
    const values = nonEmpty(valuesOf(search[name]).filter((value) => value !== ""));
    if (values) out[name] = values;
  }
  const kinds = nonEmpty(
    valuesOf(search.kind).filter(
      (value): value is ChangeRequestKind => zChangeRequestKind.safeParse(value).success,
    ),
  );
  if (kinds) out.kind = kinds;
  const states = nonEmpty(
    valuesOf(search.state).filter(
      (value): value is ChangeRequestState => zChangeRequestState.safeParse(value).success,
    ),
  );
  if (states) out.state = states;
  // The router reads a boolean in the address as one, a pasted text as text.
  if (search.scheduled === true || search.scheduled === "true") out.scheduled = true;
  if (search.scheduled === false || search.scheduled === "false") out.scheduled = false;
  return out;
}

/**
 * Whether any filter is set; the view and the page shown are not filters,
 * nor is the facet a view fixes.
 */
export function isChangeRequestsFiltered(search: ChangeRequestsSearch): boolean {
  return Object.entries(effectiveFilters(search)).some(
    ([name, value]) => value !== undefined && name !== "cursor" && name !== "tab",
  );
}

/**
 * The search without the facet its view fixes: only open change requests
 * await a decision, and the caller's own are those the caller wrote, so an
 * address holding a state or an author under those views narrows nothing
 * the view does not already.
 */
function effectiveFilters(search: ChangeRequestsSearch): ChangeRequestsSearch {
  const { state, author, ...rest } = search;
  return {
    ...rest,
    ...(search.tab === "awaiting" ? {} : { state }),
    ...(search.tab === "mine" ? {} : { author }),
  };
}

/** The list request of a search, by the caller's member identifier. */
export function listChangeRequestsQueryOf(
  search: ChangeRequestsSearch,
  member: string | undefined,
): NonNullable<ListChangeRequestsData["query"]> {
  const { tab, ...filters } = effectiveFilters(search);
  const query = Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value !== undefined),
  ) as NonNullable<ListChangeRequestsData["query"]>;
  if (tab === "awaiting") return { ...query, awaiting_my_decision: true };
  if (tab === "mine" && member !== undefined) return { ...query, author: [member] };
  return query;
}

/** A transition of a change request, and editing its title and description. */
export type ChangeRequestAction =
  "edit" | "open" | "rebase" | "approve" | "reject" | "apply" | "cancel" | "copy";

/**
 * Why an action is shown but cannot be taken: a permission the caller
 * lacks, or deciding on one's own change request, which approval exists
 * to prevent.
 */
export type ActionRefusal = { kind: "permission"; permission: Permission } | { kind: "own" };

/** An action the page shows, with why it is refused when it is. */
export type ActionOffer = { action: ChangeRequestAction; refusal?: ActionRefusal };

export type Caller = {
  /** The member signed in; none for a caller who is not one. */
  member: string | undefined;
  /** The caller's effective permissions in the project. */
  permissions: ReadonlySet<string>;
};

const pending: readonly ChangeRequestState[] = ["draft", "open", "approved"];

/**
 * The actions a change request offers the caller, in the order the page
 * shows them, by its state, by whether the caller wrote or approved it and
 * by the caller's permissions, as the server judges them. What only its
 * author may do is not shown to anyone else; what a permission allows is
 * shown disabled to a caller without it, with the permission.
 */
export function changeRequestOffers(changeRequest: ChangeRequest, caller: Caller): ActionOffer[] {
  const { state, author, approval } = changeRequest;
  const isAuthor = author.kind === "member" && author.id === caller.member;
  const isApprover = approval !== null && approval.member.id === caller.member;
  const canPropose = caller.permissions.has("change_request.propose");
  const canApprove = caller.permissions.has("change_request.approve");
  const needs = (permission: Permission, held: boolean): ActionRefusal | undefined =>
    held ? undefined : { kind: "permission", permission };
  // Applying and cancelling need the permission to propose, whoever takes
  // them; on another's change request, the permission to decide as well.
  const byAuthorOrDecider = (author: boolean): ActionRefusal | undefined =>
    needs("change_request.propose", canPropose) ??
    (author ? undefined : needs("change_request.approve", canApprove));

  const offers: ActionOffer[] = [];
  const offer = (action: ChangeRequestAction, refusal: ActionRefusal | undefined) =>
    offers.push(refusal === undefined ? { action } : { action, refusal });

  if (isAuthor && (state === "draft" || state === "open")) {
    offer("edit", needs("change_request.propose", canPropose));
  }
  if (isAuthor && state === "draft") {
    offer("open", needs("change_request.propose", canPropose));
    offer("rebase", needs("change_request.propose", canPropose));
  }
  if (state === "open") {
    const decide: ActionRefusal | undefined = isAuthor
      ? { kind: "own" }
      : needs("change_request.approve", canApprove);
    offer("approve", decide);
    offer("reject", decide);
  }
  // A scheduled change request is applied by the system at its time; the
  // server refuses anyone else's apply, so it is not offered.
  if (state === "approved" && changeRequest.apply_at === null) {
    offer("apply", byAuthorOrDecider(isAuthor || isApprover));
  }
  if (pending.includes(state)) offer("cancel", byAuthorOrDecider(isAuthor));
  offer("copy", needs("change_request.propose", canPropose));
  return offers;
}

/**
 * What a change request's diff is shown from: the configuration it would
 * change, while it still waits on the version it was based on, so the
 * reviewer reads before and after; otherwise its patch, which is all the
 * server keeps of a base that moved on.
 */
export function diffBasis(
  changeRequest: ChangeRequest,
  current: Pick<FlagConfiguration, "version"> | undefined,
): "current" | "patch" {
  return pending.includes(changeRequest.state) &&
    current !== undefined &&
    current.version === changeRequest.base_version
    ? "current"
    : "patch";
}

/** A field of a configuration or a definition a patch operation replaces whole. */
type PatchField = "on" | "off_variation" | "fallthrough" | "automatic_exposure" | "private";

/** The part of a configuration or a definition a patch operation touches. */
export type PatchTarget =
  | { kind: PatchField }
  | {
      kind: "rule" | "override" | "prerequisite" | "variation" | "condition";
      /** 1-based, as the configuration stands when the operation applies. */
      position: number;
      /** The pointer within the item, empty for the whole item. */
      field: string;
    }
  | { kind: "other"; path: string };

/** One operation of a change request's patch, by what it touches. */
export type PatchChange = {
  op: PatchOperation["op"];
  target: PatchTarget;
  /** The value added or written; nothing for a removal. */
  value: unknown;
};

const patchFields: ReadonlySet<string> = new Set<PatchField>([
  "on",
  "off_variation",
  "fallthrough",
  "automatic_exposure",
  "private",
]);

function isPatchField(token: string | undefined): token is PatchField {
  return token !== undefined && patchFields.has(token);
}

const listKinds = {
  rules: "rule",
  overrides: "override",
  prerequisites: "prerequisite",
  variations: "variation",
  conditions: "condition",
} as const;

function unescape(token: string): string {
  return token.replaceAll("~1", "/").replaceAll("~0", "~");
}

function targetOf(path: string): PatchTarget {
  const tokens = path.split("/").slice(1).map(unescape);
  const [head, index, ...rest] = tokens;
  if (tokens.length === 1 && isPatchField(head)) return { kind: head };
  if (head !== undefined && head in listKinds && index !== undefined && /^\d+$/.test(index)) {
    return {
      kind: listKinds[head as keyof typeof listKinds],
      position: Number(index) + 1,
      field: rest.join("/"),
    };
  }
  return { kind: "other", path: tokens.join("/") };
}

/**
 * A change request's patch by what each operation touches, in its order:
 * what is read when the configuration or definition it was based on is no
 * longer there to compare with.
 */
export function patchChanges(diff: readonly PatchOperation[]): PatchChange[] {
  return diff.map((operation) => ({
    op: operation.op,
    target: targetOf(operation.path),
    value: operation.op === "remove" ? undefined : operation.value,
  }));
}

/** What an experiment transition does to one rule serving the experiment. */
export type RuleRewrite = {
  environment: string;
  /**
   * 1-based, among the environment's rules serving the experiment before
   * the transition, not among all of its rules: the patch holds only those.
   */
  position: number;
  /** The variation the rule serves from then on; none when the rule is deleted. */
  variation?: string;
};

/**
 * The rules an `experiment` change request's patch rewrites to serve the
 * winner or deletes, in the patch's order. The patch holds the rules
 * serving the experiment by environment key (`/rules/<environment>/<i>`),
 * and each operation's index counts the rules as earlier removals left
 * them, so the removals are replayed to name every rule by where it stood
 * before the transition: two removals of `/rules/production/0` are its
 * first and second rule, not the first twice.
 */
export function ruleRewrites(diff: readonly PatchOperation[]): RuleRewrite[] {
  const out: RuleRewrite[] = [];
  // Per environment, the original positions (0-based) already removed: the
  // rule at index i now is the i-th original position not among them.
  const removed = new Map<string, Set<number>>();
  const originalOf = (environment: string, index: number): number => {
    const gone = removed.get(environment) ?? new Set<number>();
    let original = -1;
    for (let left = index; left >= 0; left--) {
      do original++;
      while (gone.has(original));
    }
    return original;
  };
  for (const operation of diff) {
    const [, head, environment, index, ...rest] = operation.path.split("/").map(unescape);
    if (head !== "rules" || environment === undefined || !/^\d+$/.test(index ?? "")) continue;
    const original = originalOf(environment, Number(index));
    if (operation.op === "remove" && rest.length === 0) {
      removed.set(environment, (removed.get(environment) ?? new Set<number>()).add(original));
      out.push({ environment, position: original + 1 });
    } else if (
      operation.op !== "remove" &&
      rest.join("/") === "serve/variation" &&
      typeof operation.value === "string"
    ) {
      out.push({ environment, position: original + 1, variation: operation.value });
    }
  }
  return out;
}

/** The change requests waiting on one environment's configuration. */
export type Waiting = { open: ChangeRequest[]; approved: ChangeRequest[] };

/** The open and approved change requests of a flag by environment, in the order given. */
export function waitingByEnvironment(
  changeRequests: readonly ChangeRequest[],
): Map<string, Waiting> {
  const out = new Map<string, Waiting>();
  for (const changeRequest of changeRequests) {
    const { environment, state } = changeRequest;
    if (environment === undefined || (state !== "open" && state !== "approved")) continue;
    const waiting = out.get(environment) ?? { open: [], approved: [] };
    waiting[state].push(changeRequest);
    out.set(environment, waiting);
  }
  return out;
}

/**
 * How a member edits a flag's configuration in one environment: saving
 * it, or, where the environment is protected, proposing it for review,
 * which needs the permission to propose alone, since an approved change
 * request is what writes it; otherwise reading it, with the permission
 * that is missing.
 */
export type ConfigurationEditing =
  { kind: "save" } | { kind: "propose" } | { kind: "read"; missing: Permission };

export function configurationEditing(
  isProtected: boolean,
  permissions: ReadonlySet<string>,
): ConfigurationEditing {
  const needed: Permission = isProtected ? "change_request.propose" : "flag_configuration.update";
  if (!permissions.has(needed)) return { kind: "read", missing: needed };
  return { kind: isProtected ? "propose" : "save" };
}
