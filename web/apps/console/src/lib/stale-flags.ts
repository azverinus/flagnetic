import { type StaleReason, zStaleReason } from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/** Every stale reason, in the fixed order the report lists a flag's reasons. */
export const staleReasons: readonly StaleReason[] = zStaleReason.options;

const staleReasonNames = {
  lifetime_exceeded: msg`Past expected removal`,
  not_evaluated: msg`Not evaluated`,
  owner_inactive: msg`Owner inactive`,
  finished_rollout: msg`Finished rollout`,
  experiment_overdue: msg`Experiment overdue`,
} satisfies Record<StaleReason, unknown>;

export function staleReasonName(i18n: I18n, reason: StaleReason): string {
  return i18n._(staleReasonNames[reason]);
}

/** The search parameters of the address the stale flags once had: the reasons asked for, and the page. */
export type StaleFlagsSearch = {
  reason?: StaleReason[];
  cursor?: string;
};

/** The reasons asked for, once each, in the report's order; none as no list. */
export function reasonsInOrder(reasons: Iterable<StaleReason>): StaleReason[] | undefined {
  const asked = new Set(reasons);
  const out = staleReasons.filter((reason) => asked.has(reason));
  return out.length > 0 ? out : undefined;
}

/**
 * Reads the stale flags' search parameters, dropping a reason the server
 * would refuse, so a mistyped address opens the list rather than an error.
 */
export function validateStaleFlagsSearch(search: Record<string, unknown>): StaleFlagsSearch {
  const out: StaleFlagsSearch = {};
  const given = Array.isArray(search.reason) ? search.reason : [search.reason];
  const reason = reasonsInOrder(
    given.flatMap((value) => {
      const parsed = zStaleReason.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    }),
  );
  if (reason) out.reason = reason;
  if (typeof search.cursor === "string" && search.cursor.trim() !== "") {
    out.cursor = search.cursor.trim();
  }
  return out;
}
