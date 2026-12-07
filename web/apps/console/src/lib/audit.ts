import {
  type ActorKind,
  type AuditEntry,
  type ListAuditEntriesData,
  zActorKind,
} from "@flagnetic/api";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { stringifyLossless } from "./lossless-json";
import { valuesOf } from "./search-params";

/** The ranges of days the audit log's Dates offer, today included. */
export const auditDayRanges = [7, 30, 90] as const;
export type AuditDays = (typeof auditDayRanges)[number];

/**
 * The audit log's filters as search parameters, so a filtered view, its
 * page and an open entry can be shared and survive a reload. Each facet
 * holds any number of values, written as the parameter repeated, and
 * matches an entry holding any of them. The dates are either a range of
 * the last `days`, which moves with the day the log is read, or whole
 * days `from` and `to` (YYYY-MM-DD) in the member's time zone; neither is
 * all time. `cursor` is the server's keyset cursor of the page shown.
 */
export type AuditSearch = {
  /**
   * Projects' identifiers, on the instance's audit log only; `noProject`
   * among them stands for the entries that name no project.
   */
  project?: string[];
  /** Members' identifiers: their own changes and their personal access tokens'. */
  actor?: string[];
  actor_kind?: ActorKind[];
  action?: string[];
  entity_kind?: string[];
  /** Environments' identifiers. */
  environment?: string[];
  days?: AuditDays;
  from?: string;
  to?: string;
  q?: string;
  cursor?: string;
};

/**
 * The value of the Project facet that stands for the entries of no project
 * (instance settings, members, sign-ins, project deletions), which the server
 * is asked for apart from the projects. A project's identifier is a UUID, so
 * it never equals this value.
 */
export const noProject = "instance";

/** The facets of the audit log: the search parameters that hold lists. */
export const auditFacets = [
  "project",
  "actor",
  "actor_kind",
  "action",
  "entity_kind",
  "environment",
] as const;

const day = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Reads the audit log's search parameters, dropping anything it cannot use. */
export function validateAuditSearch(search: Record<string, unknown>): AuditSearch {
  const out: AuditSearch = {};
  for (const name of ["project", "actor", "action", "entity_kind", "environment"] as const) {
    const values = valuesOf(search[name])
      .map((value) => value.trim())
      .filter((value) => value !== "");
    if (values.length > 0) out[name] = [...new Set(values)];
  }
  const kinds = valuesOf(search.actor_kind).flatMap((value) => {
    const kind = zActorKind.safeParse(value);
    return kind.success ? [kind.data] : [];
  });
  if (kinds.length > 0) out.actor_kind = [...new Set(kinds)];
  for (const name of ["from", "to"] as const) {
    const value = search[name];
    if (typeof value === "string" && day.test(value)) out[name] = value;
  }
  // A custom range is the days it names; a range of the last days stands
  // only without one.
  const days = auditDayRanges.find((range) => range === Number(search.days));
  if (days !== undefined && !out.from && !out.to) out.days = days;
  for (const name of ["q", "cursor"] as const) {
    const value = search[name];
    if (typeof value === "string" && value.trim() !== "") out[name] = value.trim();
  }
  return out;
}

/**
 * Reads a project's audit log search parameters: every filter of the
 * instance's but the project, which the log is already of.
 */
export function validateProjectAuditSearch(search: Record<string, unknown>): AuditSearch {
  const { project: _instanceOnly, ...rest } = validateAuditSearch(search);
  return rest;
}

/** Whether any filter is set, the page aside. */
export function isFiltered(search: AuditSearch): boolean {
  return Object.entries(search).some(([name, value]) => name !== "cursor" && value !== undefined);
}

/** The first instant of a day in the member's time zone, or its last. */
function instantOf(value: string, end: boolean): string {
  const [year, month, date] = value.split("-").map(Number) as [number, number, number];
  return (
    end
      ? new Date(year, month - 1, date, 23, 59, 59, 999)
      : new Date(year, month - 1, date, 0, 0, 0, 0)
  ).toISOString();
}

/** A day as the address writes it (YYYY-MM-DD), in the member's time zone. */
export function localDay(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** The first day of a range of the last `days`, today included, in the member's time zone. */
export function firstDayOf(days: AuditDays, today: Date): string {
  return localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1)));
}

/**
 * What the listing operations are asked for a search, read on `today`:
 * a range of the last days starts at the first of them, in the member's
 * time zone, and runs to now.
 */
export function auditQueryOf(
  search: AuditSearch,
  today: Date = new Date(),
): NonNullable<ListAuditEntriesData["query"]> {
  const { from, to, days, project, ...rest } = search;
  const first = days !== undefined ? firstDayOf(days, today) : from;
  const projects = project?.filter((value) => value !== noProject);
  // A filter left unset stays absent, so the request asks for no narrowing by it.
  const set = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
  return {
    ...set,
    ...(projects && projects.length > 0 ? { project: projects } : {}),
    ...(project?.includes(noProject) ? { no_project: true } : {}),
    ...(first ? { from: instantOf(first, false) } : {}),
    ...(to && days === undefined ? { to: instantOf(to, true) } : {}),
  };
}

/** Every action the server records, as a member reads it. */
const actionLabels: Record<string, MessageDescriptor> = {
  "project.created": msg`Project created`,
  "project.updated": msg`Project updated`,
  "project.imported": msg`Project imported`,
  "project.deleted": msg`Project deleted`,
  "environment.created": msg`Environment created`,
  "environment.updated": msg`Environment updated`,
  "environment.deleted": msg`Environment deleted`,
  "environment.protected": msg`Environment protected`,
  "environment.unprotected": msg`Environment unprotected`,
  "environments.reordered": msg`Environments reordered`,
  "unit_type.created": msg`Unit type declared`,
  "unit_type.updated": msg`Unit type updated`,
  "unit_type.deleted": msg`Unit type deleted`,
  "attribute.created": msg`Attribute declared`,
  "attribute.updated": msg`Attribute updated`,
  "attribute.deleted": msg`Attribute deleted`,
  "flag.created": msg`Flag created`,
  "flag.updated": msg`Flag definition updated`,
  "flag.archived": msg`Flag archived`,
  "flag.restored": msg`Flag restored`,
  "flag.deleted": msg`Flag deleted`,
  "flag.switched_on": msg`Switched on`,
  "flag.switched_off": msg`Switched off`,
  "flag.configuration_updated": msg`Configuration updated`,
  "flag.override_set": msg`Override set`,
  "flag.override_removed": msg`Override removed`,
  "flag.salt_regenerated": msg`Rollout salt regenerated`,
  "flag.killed": msg`Kill switch used`,
  "flag.reverted": msg`Configuration reverted`,
  "flag.configuration_copied": msg`Configuration copied from another environment`,
  "experiment.created": msg`Experiment created`,
  "experiment.updated": msg`Experiment updated`,
  "experiment.deleted": msg`Experiment deleted`,
  "experiment.salts_regenerated": msg`Experiment salts regenerated`,
  "experiment.cloned": msg`Experiment cloned`,
  "experiment.started": msg`Experiment started`,
  "experiment.stopped": msg`Experiment stopped`,
  "experiment.archived": msg`Experiment archived`,
  "experiment.traffic_allocation_changed": msg`Traffic allocation changed`,
  "experiment.alert_raised": msg`Experiment alert raised`,
  "experiment.alert_cleared": msg`Experiment alert cleared`,
  "experiment.alert_acknowledged": msg`Experiment alert acknowledged`,
  "change_request.drafted": msg`Change request drafted`,
  "change_request.opened": msg`Change request opened`,
  "change_request.updated": msg`Change request edited`,
  "change_request.rebased": msg`Change request rebased`,
  "change_request.cancelled": msg`Change request cancelled`,
  "change_request.copied": msg`Change request copied`,
  "change_request.approved": msg`Change request approved`,
  "change_request.rejected": msg`Change request rejected`,
  "change_request.applied": msg`Change request applied`,
  "change_request.superseded": msg`Change request superseded`,
  "change_request.schedule_failed": msg`Scheduled application failed`,
  "webhook.created": msg`Webhook subscription created`,
  "webhook.updated": msg`Webhook subscription updated`,
  "webhook.deleted": msg`Webhook subscription deleted`,
  "webhook.enabled": msg`Webhook subscription enabled`,
  "webhook.disabled": msg`Webhook subscription disabled`,
  "webhook.secret_rotated": msg`Webhook secret rotated`,
  "sdk_key.created": msg`SDK key created`,
  "sdk_key.updated": msg`SDK key updated`,
  "sdk_key.rotated": msg`SDK key rotated`,
  "sdk_key.revoked": msg`SDK key revoked`,
  "sink.created": msg`Sink created`,
  "sink.updated": msg`Sink updated`,
  "sink.deleted": msg`Sink deleted`,
  "sink.enabled": msg`Sink enabled`,
  "sink.disabled": msg`Sink disabled`,
  "sink.resumed": msg`Sink resumed`,
  "sink.tested": msg`Sink tested`,
  "sink.config_tested": msg`Sink settings tested`,
  "sink.secret_rotated": msg`Sink secret rotated`,
  "sink.sampled": msg`Sink sampling changed`,
  "sink.replayed": msg`Events sent again`,
  "sink.dead_lettered": msg`Batch dead-lettered`,
  "sink.dead_letter_redelivered": msg`Dead letter delivered again`,
  "sink.dead_letter_discarded": msg`Dead letter discarded`,
  "sink.gap_dismissed": msg`Gap dismissed`,
  "sink.failing": msg`Sink failing`,
  "sink.at_risk": msg`Sink at risk`,
  "sink.stopped": msg`Sink stopped`,
  "sink.data_lost": msg`Sink lost events`,
  "segment.created": msg`Segment created`,
  "segment.updated": msg`Segment updated`,
  "segment.deleted": msg`Segment deleted`,
  "member.created": msg`Member created`,
  "member.invited": msg`Member invited`,
  "member.invitation_reissued": msg`Invitation issued again`,
  "member.invitation_accepted": msg`Invitation accepted`,
  "member.updated": msg`Member updated`,
  "member.promoted": msg`Made an instance admin`,
  "member.demoted": msg`No longer an instance admin`,
  "member.deactivated": msg`Member deactivated`,
  "member.reactivated": msg`Member reactivated`,
  "member.provisioned": msg`Member provisioned through SCIM`,
  "member.adopted": msg`Member taken over by SCIM`,
  "grant.created": msg`Role granted`,
  "grant.deleted": msg`Grant removed`,
  "invitation.grant_revoked": msg`Invitation's role withdrawn`,
  "api_token.created": msg`API token created`,
  "api_token.revoked": msg`API token revoked`,
  "session.revoked": msg`Session ended`,
  "passkey.registered": msg`Passkey registered`,
  "passkey.renamed": msg`Passkey renamed`,
  "passkey.removed": msg`Passkey removed`,
  "password.changed": msg`Password changed`,
  "password.removed": msg`Password removed`,
  "password.reset_requested": msg`Password reset requested`,
  "password.reset_issued": msg`Password reset link issued`,
  "password.reset": msg`Password reset`,
  "auth_settings.updated": msg`Authentication settings updated`,
  "auth_settings.unlocked": msg`Sign-in lock lifted`,
  "experimental_feature.enabled": msg`Experimental feature switched on`,
  "experimental_feature.disabled": msg`Experimental feature switched off`,
  "auth_provider.created": msg`Auth provider created`,
  "auth_provider.updated": msg`Auth provider updated`,
  "auth_provider.deleted": msg`Auth provider deleted`,
  "auth_provider.enabled": msg`Auth provider enabled`,
  "auth_provider.disabled": msg`Auth provider disabled`,
  "auth_provider.metadata_refreshed": msg`Provider metadata refreshed`,
  "auth_provider.metadata_refresh_refused": msg`Provider metadata refused`,
  "auth_provider.certificate_rotation_started": msg`Certificate rotation started`,
  "auth_provider.certificate_rotation_completed": msg`Certificate rotation completed`,
  "group_mappings.updated": msg`Group mappings updated`,
  "identity.linked": msg`Account linked`,
  "identity.unlinked": msg`Account unlinked`,
  "scim_token.created": msg`SCIM token created`,
  "scim_token.revoked": msg`SCIM token revoked`,
  "scim_group.created": msg`SCIM group created`,
  "scim_group.updated": msg`SCIM group updated`,
  "scim_group.deleted": msg`SCIM group deleted`,
  "smtp.updated": msg`Mail settings updated`,
  "smtp.deleted": msg`Mail settings removed`,
  "auth.signed_in": msg`Signed in`,
  "auth.signed_out": msg`Signed out`,
  "auth.reauthenticated": msg`Re-authenticated`,
  "auth.sign_in_failed": msg`Sign-in failed`,
  "auth.sign_in_pending": msg`Password accepted, passkey still owed`,
  "auth.locked_out": msg`Locked out after failed sign-ins`,
  "auth.groups_claim_missing": msg`Groups claim missing at sign-in`,
};

/** The actions a filter offers, in the order above. */
export const auditActions = Object.keys(actionLabels);

/** An action as a member reads it, or the action itself for one this build does not know. */
export function actionLabel(i18n: I18n, action: string): string {
  const label = actionLabels[action];
  return label ? i18n._(label) : action;
}

const entityKindLabels: Record<string, MessageDescriptor> = {
  project: msg({ message: "Project", comment: "A kind of entity in the audit log." }),
  environment: msg({ message: "Environment", comment: "A kind of entity in the audit log." }),
  unit_type: msg({ message: "Unit type", comment: "A kind of entity in the audit log." }),
  attribute: msg({ message: "Attribute", comment: "A kind of entity in the audit log." }),
  flag: msg({ message: "Flag", comment: "A kind of entity in the audit log." }),
  segment: msg({ message: "Segment", comment: "A kind of entity in the audit log." }),
  change_request: msg({ message: "Change request", comment: "A kind of entity in the audit log." }),
  webhook: msg({ message: "Webhook subscription", comment: "A kind of entity in the audit log." }),
  member: msg({ message: "Member", comment: "A kind of entity in the audit log." }),
  grant: msg({ message: "Grant", comment: "A kind of entity in the audit log." }),
  api_token: msg({ message: "API token", comment: "A kind of entity in the audit log." }),
  session: msg({ message: "Session", comment: "A kind of entity in the audit log." }),
  passkey: msg({ message: "Passkey", comment: "A kind of entity in the audit log." }),
  auth_settings: msg({
    message: "Authentication settings",
    comment: "A kind of entity in the audit log.",
  }),
  experimental_feature: msg({
    message: "Experimental feature",
    comment: "A kind of entity in the audit log.",
  }),
  experiment: msg({ message: "Experiment", comment: "A kind of entity in the audit log." }),
  sdk_key: msg({ message: "SDK key", comment: "A kind of entity in the audit log." }),
  sink: msg({ message: "Sink", comment: "A kind of entity in the audit log." }),
  auth_provider: msg({ message: "Auth provider", comment: "A kind of entity in the audit log." }),
  identity: msg({ message: "Linked account", comment: "A kind of entity in the audit log." }),
  scim_token: msg({ message: "SCIM token", comment: "A kind of entity in the audit log." }),
  scim_group: msg({ message: "SCIM group", comment: "A kind of entity in the audit log." }),
  smtp: msg({ message: "Mail settings", comment: "A kind of entity in the audit log." }),
};

/** The kinds of entity a filter offers. */
export const auditEntityKinds = Object.keys(entityKindLabels);

export function entityKindLabel(i18n: I18n, kind: string): string {
  const label = entityKindLabels[kind];
  return label ? i18n._(label) : kind;
}

const actorKindLabels = {
  member: msg({ message: "Member", comment: "A kind of actor in the audit log." }),
  token: msg({ message: "API token", comment: "A kind of actor in the audit log." }),
  cli: msg({ message: "Command line", comment: "A kind of actor in the audit log." }),
  system: msg({ message: "System", comment: "A kind of actor in the audit log." }),
  sso: msg({ message: "Auth provider", comment: "A kind of actor in the audit log." }),
  scim: msg({ message: "SCIM token", comment: "A kind of actor in the audit log." }),
} satisfies Record<ActorKind, MessageDescriptor>;

export const auditActorKinds = zActorKind.options;

/** An actor kind as a member reads it, or the kind itself for one this build does not know. */
export function actorKindLabel(i18n: I18n, kind: string): string {
  const known = zActorKind.safeParse(kind);
  return known.success ? i18n._(actorKindLabels[known.data]) : kind;
}

/** A choice of a filter among others. */
export type FilterOption = { value: string; label: string };

/**
 * The members the actor filter offers: those the screen knows of, such as
 * the project's members, then every other member who acted in the entries
 * shown, such as an instance admin who holds no grant: by the name they
 * acted under, or, when only their API token did, as its member; and the
 * members the filter names, by their identifier when nobody else names
 * them, so a shared address still shows what it filters by. The command
 * line and the system are no member and are filtered by their actor kind
 * instead.
 */
export function actorOptions(
  i18n: I18n,
  known: readonly FilterOption[],
  entries: readonly AuditEntry[],
  selected: readonly string[] = [],
): FilterOption[] {
  const options = new Map(known.map((option) => [option.value, option]));
  const add = (member: string | null, label: string) => {
    if (member && !options.has(member)) options.set(member, { value: member, label });
  };
  for (const { actor } of entries) {
    if (actor.kind === "member") add(actor.member_id, actor.name);
  }
  for (const { actor } of entries) {
    if (actor.kind === "token") {
      const token = actor.name;
      add(actor.member_id, i18n._(msg`The member whose API token is ${token}`));
    }
  }
  for (const member of selected) {
    if (!options.has(member)) options.set(member, { value: member, label: member });
  }
  return [...options.values()];
}

/** One field of an entity as an entry recorded it, before and after the change. */
export type ChangeRow = {
  /** The field's name; empty for a value that is not an object. */
  field: string;
  /** The value as JSON, or undefined when there was none. */
  before: string | undefined;
  after: string | undefined;
  changed: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function json(value: unknown): string | undefined {
  return value === undefined ? undefined : stringifyLossless(value);
}

/**
 * The fields of the entity before and after the change side by side, in
 * the order the entry has them, each marked when it changed. Nothing
 * before a creation, nothing after a deletion.
 */
export function changeRows(before: unknown, after: unknown): ChangeRow[] {
  // The server records null for "no value"; it reads here as none at all.
  const old = before ?? undefined;
  const current = after ?? undefined;
  if (old === undefined && current === undefined) return [];
  if ((old !== undefined && !isRecord(old)) || (current !== undefined && !isRecord(current))) {
    const [oldValue, newValue] = [json(old), json(current)];
    return [{ field: "", before: oldValue, after: newValue, changed: oldValue !== newValue }];
  }
  const fields = [...new Set([...Object.keys(old ?? {}), ...Object.keys(current ?? {})])];
  return fields.map((field) => {
    const oldValue = old === undefined ? undefined : json(old[field]);
    const newValue = current === undefined ? undefined : json(current[field]);
    return { field, before: oldValue, after: newValue, changed: oldValue !== newValue };
  });
}
