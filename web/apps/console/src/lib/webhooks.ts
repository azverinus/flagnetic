import {
  createInstanceWebhook,
  createWebhook,
  deleteInstanceWebhook,
  deleteWebhook,
  enableInstanceWebhook,
  enableWebhook,
  getInstanceWebhook,
  getInstanceWebhookDelivery,
  getWebhook,
  getWebhookDelivery,
  listInstanceWebhookDeliveries,
  listInstanceWebhooks,
  listWebhookDeliveries,
  listWebhookEventTypes,
  listWebhooks,
  redeliverInstanceWebhookDelivery,
  redeliverWebhookDelivery,
  rotateInstanceWebhookSecret,
  rotateWebhookSecret,
  testInstanceWebhook,
  testWebhook,
  updateInstanceWebhook,
  updateWebhook,
  type Webhook,
  type WebhookCreate,
  type WebhookDelivery,
  type WebhookDeliveryStatus,
  type WebhookEventTypeInfo,
  type WebhookPatch,
  zWebhookDeliveryStatus,
} from "@flagnetic/api";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { unwrap } from "./errors";
import { ifMatch } from "./http";
import { valuesOf } from "./search-params";

/**
 * Where a webhook subscription lives: in one project, or at the instance,
 * where an instance admin subscribes to every audit entry. The two answer
 * the same operations under different paths, so the screens take a scope
 * and never ask which one they are in.
 */
export type WebhookScope = { project: string } | "instance";

/** The query keys of a scope's subscriptions, so a change invalidates by prefix. */
const keys = {
  all: (scope: WebhookScope) =>
    scope === "instance"
      ? (["instance", "webhooks"] as const)
      : (["projects", scope.project, "webhooks"] as const),
  one: (scope: WebhookScope, webhook: string) => [...keys.all(scope), webhook] as const,
  deliveries: (scope: WebhookScope, webhook: string) =>
    [...keys.one(scope, webhook), "deliveries"] as const,
};

/** Every query a scope's subscriptions are cached under. */
export const webhooksKey = keys.all;

/** Every query of one subscription: the subscription itself and its delivery log. */
export const webhookKey = keys.one;

/** Every read of one subscription's delivery log. */
export const deliveriesKey = keys.deliveries;

/** The operations of one scope, through the generated client. */
export function webhookApi(scope: WebhookScope) {
  const project = scope === "instance" ? undefined : scope.project;
  return {
    list: () => unwrap(project ? listWebhooks({ path: { project } }) : listInstanceWebhooks()),
    get: (webhook: string) =>
      unwrap(
        project
          ? getWebhook({ path: { project, webhook } })
          : getInstanceWebhook({ path: { webhook } }),
      ),
    create: (body: WebhookCreate) =>
      unwrap(
        project ? createWebhook({ path: { project }, body }) : createInstanceWebhook({ body }),
      ),
    update: (webhook: { id: string; version: number }, body: WebhookPatch) =>
      unwrap(
        project
          ? updateWebhook({
              path: { project, webhook: webhook.id },
              body,
              headers: ifMatch(webhook.version),
            })
          : updateInstanceWebhook({
              path: { webhook: webhook.id },
              body,
              headers: ifMatch(webhook.version),
            }),
      ),
    remove: (webhook: string) =>
      unwrap(
        project
          ? deleteWebhook({ path: { project, webhook } })
          : deleteInstanceWebhook({ path: { webhook } }),
      ),
    enable: (webhook: string) =>
      unwrap(
        project
          ? enableWebhook({ path: { project, webhook } })
          : enableInstanceWebhook({ path: { webhook } }),
      ),
    rotateSecret: (webhook: string) =>
      unwrap(
        project
          ? rotateWebhookSecret({ path: { project, webhook } })
          : rotateInstanceWebhookSecret({ path: { webhook } }),
      ),
    test: (webhook: string) =>
      unwrap(
        project
          ? testWebhook({ path: { project, webhook } })
          : testInstanceWebhook({ path: { webhook } }),
      ),
    deliveries: (webhook: string, query: DeliveryQuery) =>
      unwrap(
        project
          ? listWebhookDeliveries({ path: { project, webhook }, query })
          : listInstanceWebhookDeliveries({ path: { webhook }, query }),
      ),
    delivery: (webhook: string, delivery: string) =>
      unwrap(
        project
          ? getWebhookDelivery({ path: { project, webhook, delivery } })
          : getInstanceWebhookDelivery({ path: { webhook, delivery } }),
      ),
    redeliver: (webhook: string, delivery: string) =>
      unwrap(
        project
          ? redeliverWebhookDelivery({ path: { project, webhook, delivery } })
          : redeliverInstanceWebhookDelivery({ path: { webhook, delivery } }),
      ),
  };
}

/** A scope's subscriptions, the oldest first. */
export function webhooksQuery(scope: WebhookScope) {
  return queryOptions({
    queryKey: keys.all(scope),
    queryFn: async () => (await webhookApi(scope).list()).items,
  });
}

export function webhookQuery(scope: WebhookScope, webhook: string) {
  return queryOptions({
    queryKey: keys.one(scope, webhook),
    queryFn: () => webhookApi(scope).get(webhook),
    retry: false,
  });
}

/** The event catalogue with what emits each type; it changes only with a release. */
export const webhookEventTypesQuery = queryOptions({
  queryKey: ["webhook-event-types"],
  queryFn: async () => (await unwrap(listWebhookEventTypes())).items,
  staleTime: Infinity,
});

/** How far back the delivery log reaches by when a delivery was queued: a preset, or days. */
export type QueuedRange = "24h" | "7d" | "30d" | "custom";

export const queuedRanges: readonly QueuedRange[] = ["24h", "7d", "30d", "custom"];

/** How long each preset reaches back, in milliseconds. */
const presetSpan: Record<Exclude<QueuedRange, "custom">, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

/**
 * What the delivery log is narrowed to, as the address carries it: any
 * of several statuses and event types, and when the deliveries were
 * queued, either a preset reaching back from now or whole days.
 */
export type DeliveryFilters = {
  status?: WebhookDeliveryStatus[];
  event_type?: string[];
  queued?: QueuedRange;
  /** With `queued` "custom": a whole day (YYYY-MM-DD) in the member's time zone. */
  from?: string;
  to?: string;
};

type DeliveryQuery = {
  status?: WebhookDeliveryStatus[];
  event_type?: string[];
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
};

const day = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** The delivery log's search parameters: its filters and the delivery open beside it. */
export type DeliverySearch = DeliveryFilters & {
  /** The delivery whose attempts are open beside the log. */
  delivery?: string;
};

/**
 * Reads the delivery log's search parameters, dropping anything it cannot
 * use. Days without a preset are custom dates, so an address written when
 * the log took only days still narrows it to them.
 */
export function validateDeliverySearch(search: Record<string, unknown>): DeliverySearch {
  const out: DeliverySearch = {};
  const status = valuesOf(search.status).flatMap((value) => {
    const parsed = zWebhookDeliveryStatus.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
  if (status.length > 0) out.status = status;
  const types = valuesOf(search.event_type)
    .map((value) => value.trim())
    .filter((value) => value !== "");
  if (types.length > 0) out.event_type = types;
  if (typeof search.delivery === "string" && search.delivery.trim() !== "") {
    out.delivery = search.delivery.trim();
  }
  const queued = queuedRanges.find((range) => range === search.queued);
  const days: Pick<DeliveryFilters, "from" | "to"> = {};
  for (const name of ["from", "to"] as const) {
    const value = search[name];
    if (typeof value === "string" && day.test(value)) days[name] = value;
  }
  if (queued !== undefined && queued !== "custom") {
    out.queued = queued;
  } else if (queued === "custom" || days.from !== undefined || days.to !== undefined) {
    out.queued = "custom";
    Object.assign(out, days);
  }
  return out;
}

/**
 * Where the bare address of a subscription sends an address written when
 * its delivery log was the search parameter `tab=deliveries`: to the log,
 * with the rest of the search, its filters, kept.
 */
export function webhookTabRedirect(search: Record<string, unknown>): {
  deliveries: boolean;
  rest: Record<string, unknown>;
} {
  const { tab, ...rest } = search;
  return { deliveries: tab === "deliveries", rest };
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

/**
 * What the listing operations are asked for a filter: a preset reaches
 * back from `now`, so it is worked out when the log is read rather than
 * when it was chosen.
 */
export function deliveryQueryOf(filters: DeliveryFilters, now = new Date()): DeliveryQuery {
  const { queued, from, to, status, event_type: types } = filters;
  const query: DeliveryQuery = {};
  if (status && status.length > 0) query.status = status;
  if (types && types.length > 0) query.event_type = types;
  if (queued === "custom") {
    if (from) query.from = instantOf(from, false);
    if (to) query.to = instantOf(to, true);
  } else if (queued !== undefined) {
    query.from = new Date(now.getTime() - presetSpan[queued]).toISOString();
  }
  return query;
}

/** Whether any filter of the delivery log is set. */
export function isDeliveryFiltered(filters: DeliveryFilters): boolean {
  return (
    (filters.status?.length ?? 0) > 0 ||
    (filters.event_type?.length ?? 0) > 0 ||
    filters.queued !== undefined
  );
}

/** The name of a choice of the Queued picker. */
export function queuedRangeName(i18n: I18n, range: QueuedRange | undefined): string {
  switch (range) {
    case undefined:
      return i18n._(msg`Any time`);
    case "24h":
      return i18n._(msg`Last 24 hours`);
    case "7d":
      return i18n._(msg`Last 7 days`);
    case "30d":
      return i18n._(msg`Last 30 days`);
    case "custom":
      return i18n._(msg`Custom dates`);
  }
}

/** How soon the log asks again while a delivery is pending, and otherwise. */
const pendingRefresh = 1_500;
const idleRefresh = 5_000;

/**
 * One subscription's delivery log, the newest first, a page at a time. The
 * log asks again by itself, soon while a delivery is still pending, so a
 * test or a retry settles in front of the member and an event that arrives
 * shows without a reload.
 */
export function deliveriesQuery(scope: WebhookScope, webhook: string, filters: DeliveryFilters) {
  const { status, event_type: types, queued, from, to } = filters;
  return infiniteQueryOptions({
    // The key holds the filters as chosen, a preset by its name: the instant
    // it reaches back to is worked out on every read, so the log moves on
    // with the clock instead of starting a new cache entry each time.
    queryKey: [...keys.deliveries(scope, webhook), { status, types, queued, from, to }] as const,
    // An older page reaches back from the instant its first page did: worked
    // out again when it is fetched, a preset's window would have moved on,
    // and the deliveries queued at its old start would be left out.
    queryFn: async ({ pageParam }) => {
      const now = pageParam?.now ?? Date.now();
      const query = deliveryQueryOf(filters, new Date(now));
      const page = await webhookApi(scope).deliveries(
        webhook,
        pageParam ? { ...query, cursor: pageParam.cursor } : query,
      );
      return { ...page, now };
    },
    initialPageParam: undefined as { cursor: string; now: number } | undefined,
    getNextPageParam: (page) =>
      page.next_cursor ? { cursor: page.next_cursor, now: page.now } : undefined,
    refetchInterval: (state) =>
      state.state.data?.pages.some((page) => page.items.some((d) => d.status === "pending"))
        ? pendingRefresh
        : idleRefresh,
  });
}

/**
 * One delivery by its identifier: the only read that carries the body sent,
 * and the delivery itself for an address that names one the log does not list.
 */
export function deliveryQuery(scope: WebhookScope, webhook: string, delivery: string) {
  return queryOptions({
    queryKey: [...keys.deliveries(scope, webhook), "one", delivery] as const,
    queryFn: () => webhookApi(scope).delivery(webhook, delivery),
    retry: false,
  });
}

/** Whether the platform disabled the subscription for failing, which only enabling it again undoes. */
export function isPlatformDisabled(webhook: Webhook): boolean {
  return !webhook.enabled && webhook.disabled_reason === "persistent_failure";
}

/** The types a subscription names individually: not "every type", not the ping a test sends. */
const ungrouped: readonly string[] = ["*", "audit.entry", "ping"];

/** The type that stands for every event type but the audit entries. */
export const everyType = "*";

/** The type of an instance subscription, and the one a project subscription asks for apart. */
export const auditEntryType = "audit.entry";

export type EventGroup = { entity: string; types: WebhookEventTypeInfo[] };

/**
 * The catalogue's event types grouped by the entity each is about, in the
 * catalogue's own order. `*` and `audit.entry` are chosen apart, and
 * `ping` is what a test sends whatever the subscription names.
 */
export function eventGroups(catalogue: readonly WebhookEventTypeInfo[]): EventGroup[] {
  const groups = new Map<string, EventGroup>();
  for (const info of catalogue) {
    if (ungrouped.includes(info.type)) continue;
    const entity = info.type.slice(0, info.type.indexOf("."));
    const group = groups.get(entity) ?? { entity, types: [] };
    group.types.push(info);
    groups.set(entity, group);
  }
  return [...groups.values()];
}

/** The name of the entity a group of event types is about. */
export function eventGroupName(i18n: I18n, entity: string): string {
  switch (entity) {
    case "flag":
      return i18n._(msg`Flags`);
    case "segment":
      return i18n._(msg`Segments`);
    case "experiment":
      return i18n._(msg`Experiments`);
    case "change_request":
      return i18n._(msg`Change requests`);
    case "grant":
      return i18n._(msg`Grants`);
    case "sdk_key":
      return i18n._(msg`SDK keys`);
    case "sink":
      return i18n._(msg`Sinks`);
    case "webhook":
      return i18n._(msg`Webhooks`);
    case "report":
      return i18n._(msg`Reports`);
    default:
      return entity;
  }
}

/**
 * What an event type means, in the member's language. The server's catalogue
 * carries its own English description; the console writes one for each type
 * it knows so a Russian console reads in Russian, and shows the server's for
 * a type added after this build.
 */
export function eventDescription(i18n: I18n, info: WebhookEventTypeInfo): string {
  const description = eventDescriptions[info.type];
  return description ? i18n._(description) : info.description;
}

const eventDescriptions: Record<string, MessageDescriptor> = {
  "flag.created": msg`A flag was created.`,
  "flag.updated": msg`A flag's definition changed, or the flag was restored.`,
  "flag.deleted": msg`A flag was archived or deleted.`,
  "flag.switched_on": msg`A flag was switched on in an environment.`,
  "flag.switched_off": msg`A flag was switched off in an environment, other than by the kill switch.`,
  "flag.kill_switch": msg`A flag was switched off in an environment with the kill switch.`,
  "flag.rules_changed": msg`A flag's rules, rollouts, overrides, prerequisites, fallthrough or off variation changed in an environment.`,
  "flag.reverted": msg`A flag's configuration in an environment was reverted to an earlier version.`,
  "segment.created": msg`A segment was created.`,
  "segment.updated": msg`A segment changed.`,
  "segment.deleted": msg`A segment was deleted.`,
  "experiment.started": msg`An experiment started.`,
  "experiment.stopped": msg`An experiment stopped.`,
  "experiment.archived": msg`An experiment was archived.`,
  "experiment.traffic_allocation_changed": msg`A running experiment's traffic allocation grew.`,
  "experiment.srm_detected": msg`The sample ratio check raised an alert for an experiment in an environment.`,
  "experiment.srm_cleared": msg`The sample ratio check cleared its alert.`,
  "experiment.no_exposures": msg`A running experiment saw no exposures in an environment for a day.`,
  "experiment.exposure_conflicts": msg`Units were exposed to more than one variation of an experiment.`,
  "experiment.past_expected_end": msg`A running experiment passed its expected end.`,
  "change_request.opened": msg`A change request was opened for review.`,
  "change_request.approved": msg`A change request was approved.`,
  "change_request.rejected": msg`A change request was rejected.`,
  "change_request.applied": msg`A change request was applied.`,
  "change_request.cancelled": msg`A change request was cancelled.`,
  "change_request.superseded": msg`A change request was superseded by a change to what it was based on.`,
  "change_request.scheduled": msg`A change request was approved with a time to apply it at.`,
  "change_request.schedule_failed": msg`The scheduler stopped retrying a scheduled change request that failed to apply.`,
  "grant.created": msg`A member was granted a role in the project.`,
  "grant.deleted": msg`A member's grant of a role in the project was removed.`,
  "sdk_key.created": msg`An SDK key was created; its value is never sent.`,
  "sdk_key.revoked": msg`An SDK key was revoked.`,
  "sink.failing": msg`A sink's deliveries started failing; sent once per episode, until every stream of the sink has delivered again.`,
  "sink.at_risk": msg`A sink's oldest undelivered row came within the loss warning of the edge of retention.`,
  "sink.stopped": msg`A sink stopped itself after consecutive dead letters; it delivers nothing until it is resumed.`,
  "sink.data_lost": msg`Retention dropped rows a sink had not delivered; a gap records them.`,
  "project.imported": msg`A project's configuration was created or changed by an import of a project document.`,
  "webhook.disabled": msg`Another subscription of the project was disabled by the platform after failing persistently.`,
  "report.stale_flags": msg`The stale flags digest, sent weekly or on demand.`,
  ping: msg`A test call sent on demand to check a receiver.`,
};

/** What a subscription names, in a few words, for the list. */
export function describeEvents(i18n: I18n, events: readonly string[]): string {
  const every = events.includes(everyType);
  const audit = events.includes(auditEntryType);
  if (every && audit) return i18n._(msg`Every event and every audit entry`);
  if (every) return i18n._(msg`Every event`);
  if (audit && events.length === 1) return i18n._(msg`Every audit entry`);
  const count = events.length;
  return i18n._(msg`${plural(count, { one: "# event type", other: "# event types" })}`);
}

/**
 * The values of the webhook form. Naming `*` covers every individual
 * type, so those are dropped when the body is built.
 */
export type WebhookForm = {
  name: string;
  url: string;
  events: string[];
  /** The keys of the environments whose events are sent; none for every one. */
  environments: string[];
  enabled: boolean;
};

/** The form a subscription opens with. */
export function formOf(webhook: Webhook): WebhookForm {
  return {
    name: webhook.name,
    url: webhook.url,
    events: [...webhook.events],
    environments: [...webhook.environments],
    enabled: webhook.enabled,
  };
}

/**
 * The body of a write: `*` stands for every type but the audit entries, so
 * the individual types it covers are not sent beside it.
 */
export function bodyOf(values: WebhookForm): WebhookCreate {
  const events = values.events.includes(everyType)
    ? values.events.filter((type) => type === everyType || type === auditEntryType)
    : values.events;
  return {
    name: values.name.trim(),
    url: values.url.trim(),
    events: events as WebhookCreate["events"],
    environments: values.environments,
    enabled: values.enabled,
  };
}

/** The properties of a form that differ from the subscription it was filled from. */
export function patchOf(webhook: Webhook, values: WebhookForm): WebhookPatch {
  const body = bodyOf(values);
  const patch: WebhookPatch = {};
  if (body.name !== webhook.name) patch.name = body.name;
  if (body.url !== webhook.url) patch.url = body.url;
  if (!sameSet(body.events, webhook.events)) patch.events = body.events;
  if (!sameSet(body.environments ?? [], webhook.environments))
    patch.environments = body.environments;
  if (body.enabled !== undefined && body.enabled !== webhook.enabled) patch.enabled = body.enabled;
  return patch;
}

/** The names of the fields that differ between two versions of a subscription, for the conflict banner. */
export function changedFieldNames(i18n: I18n, before: Webhook, after: Webhook): string[] {
  const names: string[] = [];
  if (before.name !== after.name) names.push(i18n._(msg`Name`));
  if (before.url !== after.url) names.push(i18n._(msg`URL`));
  if (!sameSet(before.events, after.events)) names.push(i18n._(msg`Event types`));
  if (!sameSet(before.environments, after.environments)) names.push(i18n._(msg`Environments`));
  if (before.enabled !== after.enabled) names.push(i18n._(msg`Enabled`));
  return names;
}

/**
 * What the server would refuse in a subscription's target before it is
 * asked: it must be an absolute http or https URL, without credentials
 * (`user@`, even empty) or a fragment. A value already trimmed.
 */
export function webhookUrlIssue(i18n: I18n, value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return i18n._(msg`Enter an absolute URL, such as https://example.com/flagnetic.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return i18n._(msg`Enter an absolute URL, such as https://example.com/flagnetic.`);
  }
  const credentials =
    url.username !== "" || url.password !== "" || /^[^/]*\/\/[^/?#]*@/.test(value);
  // An empty fragment (a bare "#") is no fragment to the server either.
  if (credentials || url.hash !== "") {
    return i18n._(msg`Enter a URL without credentials or a fragment.`);
  }
  return undefined;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}

/**
 * The editor field a refusal of a write belongs on: the target the
 * instance will not reach, or an event type the catalogue does not know.
 */
export function fieldOfRefusal(code: string): "url" | "events" | undefined {
  if (code === "insecure_url" || code === "private_network_target") return "url";
  if (code === "unknown_event_type") return "events";
  return undefined;
}

export type Tone = "success" | "failure" | "pending" | "muted";

/** The name of a delivery's status and the tone it is shown in. */
export function deliveryStatus(
  i18n: I18n,
  status: WebhookDeliveryStatus,
): { label: string; tone: Tone } {
  switch (status) {
    case "pending":
      return { label: i18n._(msg`Pending`), tone: "pending" };
    case "succeeded":
      return { label: i18n._(msg`Succeeded`), tone: "success" };
    case "failed":
      return { label: i18n._(msg`Failed`), tone: "failure" };
    case "exhausted":
      return { label: i18n._(msg`Exhausted`), tone: "failure" };
    case "dropped":
      return { label: i18n._(msg`Dropped`), tone: "muted" };
  }
}

export const deliveryStatuses: readonly WebhookDeliveryStatus[] = zWebhookDeliveryStatus.options;

/** What a delivery's latest attempt answered: the status code, or that none came. */
export function latestResponse(i18n: I18n, delivery: WebhookDelivery): string {
  const latest = delivery.attempts.at(-1);
  if (!latest) return "—";
  return latest.status_code === null ? i18n._(msg`No response`) : String(latest.status_code);
}
