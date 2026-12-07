import {
  getChangeRequest,
  listChangeRequests,
  type ChangeRequest,
  type ChangeRequestList,
  getAuthMethods,
  listMySessions,
  listMyIdentities,
  listMyPasskeys,
  listMemberIdentities,
  listMemberPasskeys,
  type Passkey,
  type MemberAuthMethods,
  listMyTokens,
  type ApiToken,
  type Session,
  getProjectAuditEntry,
  listAuditEntries,
  listMembers,
  getAuthSettings,
  getInvitation,
  getPasswordReset,
  getMember,
  listMemberSessions,
  listMemberTokens,
  type AuthSettings,
  type Invitation,
  type MemberStatus,
  listProjectAuditEntries,
  listProjectInvitations,
  listProjectMembers,
  listProjectTokens,
  type ProjectToken,
  type AuditEntry,
  type AuditEntryList,
  type Member,
  type ProjectInvitation,
  type ProjectMember,
  getMe,
  getProject,
  getProjectMe,
  getProjectSummary,
  listProjects,
  listRoles,
  listAttributes,
  listEnvironments,
  getEnvironment,
  listSdkKeys,
  listSdkInventory,
  type SdkInventoryItem,
  listDiscoveredAttributes,
  type DiscoveredAttribute,
  type SdkKey,
  listFlags,
  getFlag,
  getFlagEvaluations,
  type FlagEvaluations,
  getEventVolume,
  type EventVolume,
  listExperiments,
  listExperimentTags,
  getExperiment,
  listExperimentAlerts,
  getExperimentAssignment,
  getExperimentConflicts,
  getExperimentExposures,
  getExperimentExposureTimeline,
  type Experiment,
  type ExperimentAssignment,
  type ExperimentAlertList,
  type ExperimentExposures,
  type ExposureConflicts,
  type ExposureTimeline,
  type ExperimentList,
  listSegments,
  getSegment,
  listSegmentUsages,
  type Flag,
  type Reference,
  type Segment,
  type SegmentListItem,
  listUnitTypes,
  type AttributeListItem,
  type AuthMethods,
  type Environment,
  type FlagList,
  type Me,
  type PasswordReset,
  type Project,
  type ProjectSummary,
  type ProjectMe,
  type Role,
  type UnitTypeListItem,
} from "@flagnetic/api";
import { keepPreviousData, type QueryClient, queryOptions } from "@tanstack/react-query";

import { type AuditSearch, auditQueryOf } from "./audit";
import { type ChangeRequestsSearch, listChangeRequestsQueryOf } from "./change-requests";
import { type EnvironmentFlagsSearch, environmentFlagsQueryOf } from "./environment-page";
import { ApiError, unwrap } from "./errors";
import { type ExperimentsSearch, listExperimentsQueryOf } from "./experiments";
import { type FlagsSearch, listFlagsQueryOf } from "./flags";

/** The caller: who is signed in, and with which credential. */
export const meQuery = queryOptions<Me>({
  queryKey: ["me"],
  queryFn: () => unwrap(getMe()),
  staleTime: 60_000,
  retry: false,
});

/** The devices the caller is signed in on, the newest first, theirs marked current. */
export const mySessionsQuery = queryOptions<Session[]>({
  queryKey: ["me", "sessions"],
  queryFn: async () => (await unwrap(listMySessions())).items,
});

/** Whether the caller holds a password, and the identities they linked at auth providers. */
export const myIdentitiesQuery = queryOptions<MemberAuthMethods>({
  queryKey: ["me", "identities"],
  queryFn: () => unwrap(listMyIdentities()),
});

/**
 * A list of passkeys, or null on an instance where passkeys are
 * unavailable or switched off: that is how the instance is set up and not a
 * failure to retry, so a screen reads it ahead and says so like any other
 * answer. Switched off, they are also taken from what is known of who is
 * signed in, which may be a minute old and decides whether they are shown.
 */
async function passkeysOf(
  client: QueryClient,
  list: ReturnType<typeof listMyPasskeys> | ReturnType<typeof listMemberPasskeys>,
): Promise<Passkey[] | null> {
  try {
    return (await unwrap(list)).items;
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.code === "experimental_feature_disabled") {
      client.setQueryData(
        meQuery.queryKey,
        (me) =>
          me && {
            ...me,
            experimental_features: me.experimental_features.filter((on) => on !== "passkeys"),
          },
      );
      return null;
    }
    if (error.code === "passkeys_unavailable") return null;
    throw error;
  }
}

/** The passkeys the caller registered, the oldest first; null where passkeys are unavailable or switched off. */
export const myPasskeysQuery = queryOptions<Passkey[] | null>({
  queryKey: ["me", "passkeys"],
  queryFn: ({ client }) => passkeysOf(client, listMyPasskeys()),
});

/** The caller's personal access tokens, revoked and expired ones included, the newest first. */
export const myTokensQuery = queryOptions<ApiToken[]>({
  queryKey: ["me", "tokens"],
  queryFn: async () => (await unwrap(listMyTokens())).items,
});

/** The ways this instance lets a member sign in, read before anyone is signed in. */
export const authMethodsQuery = queryOptions<AuthMethods>({
  queryKey: ["auth-methods"],
  queryFn: () => unwrap(getAuthMethods()),
  staleTime: 5 * 60_000,
});

/**
 * What of an email the methods lookup is sent: its domain alone, as `@domain`.
 * The answer is judged from the domain, and the address travels in the
 * query string, where a proxy's access log would record it. Text with no
 * `@` has no domain, and the server answers a bare `@` as it would that
 * text, so none of it is sent.
 */
export function domainOnly(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 0 ? "@" : email.slice(at);
}

/** The ways this instance lets an email sign in: also the provider its domain is enforced to. */
export function authMethodsOfQuery(email: string) {
  const domain = domainOnly(email);
  return queryOptions<AuthMethods>({
    queryKey: [...authMethodsQuery.queryKey, domain],
    queryFn: () => unwrap(getAuthMethods({ query: { email: domain } })),
  });
}

/**
 * Every role a grant may hold, built-in and custom, with its permissions:
 * what the disabled-action sentence is built from.
 */
export const rolesQuery = queryOptions<Role[]>({
  queryKey: ["roles"],
  queryFn: async () => (await unwrap(listRoles())).items,
  staleTime: Infinity,
});

/** The projects the caller holds a grant in; every project for an instance admin. */
export const projectsQuery = queryOptions<Project[]>({
  queryKey: ["projects"],
  queryFn: async () => (await unwrap(listProjects())).items,
  staleTime: 30_000,
});

export function projectQuery(project: string) {
  return queryOptions<Project>({
    queryKey: ["projects", project],
    queryFn: () => unwrap(getProject({ path: { project } })),
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * Whether a query key is a project summary's, of any project. Almost every
 * change counts in some figure of a summary, and a change does not name a
 * project the same way everywhere, so the query client reads every
 * summary again once a change succeeds.
 */
export function isProjectSummaryKey(queryKey: readonly unknown[]): boolean {
  return queryKey.length === 3 && queryKey[0] === "projects" && queryKey[2] === "summary";
}

/** The project summary: the project's figures and each environment's, as the overview shows them. */
export function projectSummaryQuery(project: string) {
  return queryOptions<ProjectSummary>({
    queryKey: ["projects", project, "summary"],
    queryFn: () => unwrap(getProjectSummary({ path: { project } })),
  });
}

/** The caller's grants and effective permissions in one project. */
export function projectMeQuery(project: string) {
  return queryOptions<ProjectMe>({
    queryKey: ["projects", project, "me"],
    queryFn: () => unwrap(getProjectMe({ path: { project } })),
    staleTime: 30_000,
    retry: false,
  });
}

/** A project's environments in their sort order. */
export function environmentsQuery(project: string) {
  return queryOptions<Environment[]>({
    queryKey: ["projects", project, "environments"],
    queryFn: async () => (await unwrap(listEnvironments({ path: { project } }))).items,
  });
}

/** One environment of a project. */
export function environmentQuery(project: string, environment: string) {
  return queryOptions<Environment>({
    queryKey: ["projects", project, "environments", environment],
    queryFn: () => unwrap(getEnvironment({ path: { project, environment } })),
  });
}

/** An environment's SDK keys, the oldest first, revoked and expired ones included. */
export function sdkKeysQuery(project: string, environment: string) {
  return queryOptions<SdkKey[]>({
    queryKey: ["projects", project, "environments", environment, "sdk-keys"],
    queryFn: async () => (await unwrap(listSdkKeys({ path: { project, environment } }))).items,
  });
}

/** The SDKs seen using an environment, the most recently seen first. */
export function sdkInventoryQuery(project: string, environment: string) {
  return queryOptions<SdkInventoryItem[]>({
    queryKey: ["projects", project, "environments", environment, "sdk-inventory"],
    queryFn: async () => (await unwrap(listSdkInventory({ path: { project, environment } }))).items,
  });
}

/**
 * One page of the flags of an environment's page, judged in that
 * environment. It is cached with the project's other reads of flags, so a
 * change to a flag anywhere reads it again. The page shown stays while the
 * next one loads, so paging and filtering do not blank the table.
 */
export function environmentFlagsQuery(
  project: string,
  environment: string,
  search: EnvironmentFlagsSearch,
) {
  return queryOptions<FlagList>({
    queryKey: [...flagsQueryKey(project), "environment", environment, search],
    queryFn: () =>
      unwrap(listFlags({ path: { project }, query: environmentFlagsQueryOf(environment, search) })),
    placeholderData: keepPreviousData,
  });
}

/**
 * One page of the experiments an environment holds: those a rule of the
 * environment serves. It is cached with the project's other reads of
 * experiments, so a change to one reads it again.
 */
export function environmentExperimentsQuery(
  project: string,
  environment: string,
  cursor: string | undefined,
) {
  return queryOptions<ExperimentList>({
    queryKey: [...experimentsQueryKey(project), "environment", environment, cursor ?? null],
    queryFn: () =>
      unwrap(
        listExperiments({
          path: { project },
          query: { environment: [environment], ...(cursor ? { cursor } : {}) },
        }),
      ),
    placeholderData: keepPreviousData,
  });
}

/** The attributes SDKs sent that the project has not declared or dismissed. */
export function discoveredAttributesQuery(project: string) {
  return queryOptions<DiscoveredAttribute[]>({
    queryKey: ["projects", project, "attributes", "discovered"],
    queryFn: async () => (await unwrap(listDiscoveredAttributes({ path: { project } }))).items,
  });
}

export function unitTypesQuery(project: string) {
  return queryOptions<UnitTypeListItem[]>({
    queryKey: ["projects", project, "unit-types"],
    queryFn: async () => (await unwrap(listUnitTypes({ path: { project } }))).items,
  });
}

/** What every read of a project's flags is cached under. */
export function flagsQueryKey(project: string) {
  return ["projects", project, "flags"] as const;
}

/**
 * One page of a project's flags for a search. The page shown stays while
 * the next one loads, so paging and filtering do not blank the table.
 */
export function flagsQuery(project: string, search: FlagsSearch) {
  return queryOptions<FlagList>({
    queryKey: [...flagsQueryKey(project), "list", search],
    queryFn: () => unwrap(listFlags({ path: { project }, query: listFlagsQueryOf(search) })),
    placeholderData: keepPreviousData,
  });
}

/** One flag with its configuration in every environment. */
export function flagQuery(project: string, flag: string) {
  return queryOptions<Flag>({
    queryKey: [...flagsQueryKey(project), "detail", flag],
    queryFn: () => unwrap(getFlag({ path: { project, flag } })),
    retry: false,
  });
}

/**
 * A flag's evaluations per UTC day in one environment over a range of
 * days. Kept under the flags' key, so that a write to the flag reads them
 * again with it; the range shown stays while another loads.
 */
export function flagEvaluationsQuery(
  project: string,
  flag: string,
  environment: string,
  range: { from: string; to: string },
) {
  return queryOptions<FlagEvaluations>({
    queryKey: [...flagsQueryKey(project), "evaluations", flag, environment, range.from, range.to],
    queryFn: () =>
      unwrap(getFlagEvaluations({ path: { project, flag, environment }, query: range })),
    placeholderData: keepPreviousData,
  });
}

/** The events a project received per UTC day and type over a range of days, and the gaps in it. */
export function eventVolumeQuery(project: string, range: { from: string; to: string }) {
  return queryOptions<EventVolume>({
    queryKey: ["projects", project, "events", "volume", range.from, range.to],
    queryFn: () => unwrap(getEventVolume({ path: { project }, query: range })),
    placeholderData: keepPreviousData,
  });
}

/**
 * Every flag of a project that is not archived, read page by page: the
 * flags a prerequisite can name, with their variations.
 */
export function flagChoicesQuery(project: string) {
  return queryOptions<FlagList["items"]>({
    queryKey: [...flagsQueryKey(project), "choices"],
    queryFn: async () => {
      const items: FlagList["items"] = [];
      let cursor: string | undefined;
      do {
        const page = await unwrap(
          listFlags({ path: { project }, query: { limit: 200, ...(cursor ? { cursor } : {}) } }),
        );
        items.push(...page.items);
        cursor = page.next_cursor ?? undefined;
      } while (cursor);
      return items;
    },
  });
}

/** What every read of a project's experiments is cached under. */
export function experimentsQueryKey(project: string) {
  return ["projects", project, "experiments"] as const;
}

/**
 * One page of a project's experiments for a search. The page shown stays
 * while the next one loads, so paging and filtering do not blank the table.
 */
export function experimentsQuery(project: string, search: ExperimentsSearch) {
  // Keyed by the request rather than the address, so opening the create
  // dialog, which the address also holds, does not read the page again.
  const query = listExperimentsQueryOf(search, experimentsPageSize);
  return queryOptions<ExperimentList>({
    queryKey: [...experimentsQueryKey(project), "list", query],
    queryFn: () => unwrap(listExperiments({ path: { project }, query })),
    placeholderData: keepPreviousData,
  });
}

/**
 * How many experiments a page of the list holds: every page before the
 * last is full, so the footer counts where a page starts from how many
 * pages came before it.
 */
export const experimentsPageSize = 50;

/**
 * Every tag the project's experiments carry, archived ones included, each
 * once: the values the list's tag facet offers.
 */
export function experimentTagsQuery(project: string) {
  return queryOptions<string[]>({
    queryKey: [...experimentsQueryKey(project), "tags"],
    queryFn: async () => (await unwrap(listExperimentTags({ path: { project } }))).items,
  });
}

/** The running experiments past their expected end: how many, with the first page of them. */
export function overdueExperimentsQuery(project: string) {
  return queryOptions<ExperimentList>({
    queryKey: [...experimentsQueryKey(project), "list", "overdue"],
    queryFn: () =>
      unwrap(listExperiments({ path: { project }, query: { past_expected_end: true } })),
  });
}

/**
 * Every experiment comparing a flag's variations, archived ones included,
 * read page by page: what a rule may serve, and the status of the one a
 * rule serves already.
 */
export function flagExperimentsQuery(project: string, flag: string) {
  return queryOptions<Experiment[]>({
    queryKey: [...experimentsQueryKey(project), "flag", flag],
    queryFn: async () => {
      const items: Experiment[] = [];
      let cursor: string | undefined;
      do {
        const page = await unwrap(
          listExperiments({
            path: { project },
            query: {
              flag: [flag],
              include_archived: true,
              limit: 200,
              ...(cursor ? { cursor } : {}),
            },
          }),
        );
        items.push(...page.items);
        cursor = page.next_cursor ?? undefined;
      } while (cursor);
      return items;
    },
  });
}

export function experimentQuery(project: string, experiment: string) {
  return queryOptions<Experiment>({
    queryKey: [...experimentsQueryKey(project), "detail", experiment],
    queryFn: () => unwrap(getExperiment({ path: { project, experiment } })),
    retry: false,
  });
}

/** What every read of a project's change requests is cached under. */
export function changeRequestsQueryKey(project: string) {
  return ["projects", project, "change-requests"] as const;
}

/**
 * One page of a project's change requests for a search, by the caller's
 * member identifier for the caller's own. The page shown stays while the
 * next one loads, so paging and filtering do not blank the table.
 */
export function changeRequestsQuery(
  project: string,
  search: ChangeRequestsSearch,
  member: string | undefined,
) {
  return queryOptions<ChangeRequestList>({
    queryKey: [...changeRequestsQueryKey(project), "list", search, member],
    queryFn: () =>
      unwrap(
        listChangeRequests({
          path: { project },
          query: listChangeRequestsQueryOf(search, member),
        }),
      ),
    placeholderData: keepPreviousData,
  });
}

/** How many change requests the navigation counts before it says "and more". */
export const awaitingCountLimit = 99;

/**
 * The open change requests awaiting the caller's decision, at most one
 * more than the navigation counts, so it knows when there are more. Read
 * again every minute, so a new request is noticed without reloading.
 */
export function awaitingDecisionQuery(project: string) {
  return queryOptions<ChangeRequestList>({
    queryKey: [...changeRequestsQueryKey(project), "awaiting"],
    queryFn: () =>
      unwrap(
        listChangeRequests({
          path: { project },
          query: { awaiting_my_decision: true, limit: awaitingCountLimit + 1 },
        }),
      ),
    refetchInterval: 60_000,
  });
}

/**
 * The open and approved change requests of one flag in every
 * environment: what waits on its configurations.
 */
export function flagWaitingQuery(project: string, flag: string) {
  return queryOptions<ChangeRequest[]>({
    queryKey: [...changeRequestsQueryKey(project), "flag", flag],
    queryFn: async () => {
      const pages = await Promise.all(
        (["open", "approved"] as const).map((state) =>
          unwrap(
            listChangeRequests({
              path: { project },
              query: { flag: [flag], state: [state], limit: 200 },
            }),
          ),
        ),
      );
      return pages.flatMap((page) => page.items);
    },
  });
}

export function changeRequestQuery(project: string, changeRequest: string) {
  return queryOptions<ChangeRequest>({
    queryKey: [...changeRequestsQueryKey(project), "detail", changeRequest],
    queryFn: () => unwrap(getChangeRequest({ path: { project, change_request: changeRequest } })),
    retry: false,
  });
}

/**
 * What an experiment's exposures in one environment came to, as the
 * exposure rollup last counted them: under the experiment's own key, so a
 * transition refreshes them with it.
 */
export function experimentExposuresQuery(project: string, experiment: string, environment: string) {
  return queryOptions<ExperimentExposures>({
    queryKey: [...experimentsQueryKey(project), "detail", experiment, "exposures", environment],
    queryFn: () =>
      unwrap(getExperimentExposures({ path: { project, experiment }, query: { environment } })),
  });
}

/**
 * Every alert an experiment has had, the most recently raised first, or
 * only its active ones: under the experiment's own key, so a transition
 * or an acknowledgement refreshes them with it.
 */
export function experimentAlertsQuery(
  project: string,
  experiment: string,
  { active }: { active?: true } = {},
) {
  return queryOptions<ExperimentAlertList>({
    queryKey: [
      ...experimentsQueryKey(project),
      "detail",
      experiment,
      "alerts",
      active ? "active" : "every",
    ],
    queryFn: () =>
      unwrap(
        listExperimentAlerts({ path: { project, experiment }, query: active ? { active } : {} }),
      ),
  });
}

/** An experiment's exposures per UTC day in one environment, every day it has. */
export function experimentTimelineQuery(
  project: string,
  experiment: string,
  environment: string,
  range: { from: string; to: string },
) {
  return queryOptions<ExposureTimeline>({
    queryKey: [
      ...experimentsQueryKey(project),
      "detail",
      experiment,
      "timeline",
      environment,
      range,
    ],
    queryFn: () =>
      unwrap(
        getExperimentExposureTimeline({
          path: { project, experiment },
          query: { environment, ...range },
        }),
      ),
  });
}

/** The latest of an experiment's conflicting units in one environment, at most 100. */
export function experimentConflictsQuery(project: string, experiment: string, environment: string) {
  return queryOptions<ExposureConflicts>({
    queryKey: [...experimentsQueryKey(project), "detail", experiment, "conflicts", environment],
    queryFn: () =>
      unwrap(getExperimentConflicts({ path: { project, experiment }, query: { environment } })),
  });
}

/**
 * How an experiment treats one unit ID. The answer follows from the
 * experiment's salts and allocation, so it is cached per version: an
 * edit or a transition asks again.
 */
export function experimentAssignmentQuery(
  project: string,
  experiment: Pick<Experiment, "key" | "version">,
  unitId: string,
) {
  return queryOptions<ExperimentAssignment>({
    queryKey: [
      ...experimentsQueryKey(project),
      "detail",
      experiment.key,
      "assignment",
      experiment.version,
      unitId,
    ],
    queryFn: () =>
      unwrap(
        getExperimentAssignment({
          path: { project, experiment: experiment.key },
          query: { unit_id: unitId },
        }),
      ),
    retry: false,
  });
}

/** What every read of a project's segments is cached under. */
export function segmentsQueryKey(project: string) {
  return ["projects", project, "segments"] as const;
}

/**
 * A project's segments, each with how many flags' rules name it: what a
 * rule's conditions choose from, and the segments list.
 */
export function segmentsQuery(project: string) {
  return queryOptions<SegmentListItem[]>({
    queryKey: [...segmentsQueryKey(project), "list"],
    queryFn: async () => (await unwrap(listSegments({ path: { project } }))).items,
  });
}

export function segmentQuery(project: string, segment: string) {
  return queryOptions<Segment>({
    queryKey: [...segmentsQueryKey(project), "detail", segment],
    queryFn: () => unwrap(getSegment({ path: { project, segment } })),
    retry: false,
  });
}

/** Every flag and environment whose rules name a segment. */
export function segmentUsagesQuery(project: string, segment: string) {
  return queryOptions<Reference[]>({
    queryKey: [...segmentsQueryKey(project), "usages", segment],
    queryFn: async () => (await unwrap(listSegmentUsages({ path: { project, segment } }))).items,
  });
}

/** A project's declared attributes, the standard ones among them. */
export function attributesQuery(project: string) {
  return queryOptions<AttributeListItem[]>({
    queryKey: ["projects", project, "attributes"],
    queryFn: async () => (await unwrap(listAttributes({ path: { project } }))).items,
  });
}

/** The members holding a grant in a project, with their grants. */
export function projectMembersQuery(project: string) {
  return queryOptions<ProjectMember[]>({
    queryKey: ["projects", project, "members"],
    queryFn: async () => (await unwrap(listProjectMembers({ path: { project } }))).items,
  });
}

/** Whether a cached read is one project's members, whichever project it is. */
export function isProjectMembersRead(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === "projects" && queryKey[2] === "members" && queryKey.length === 3;
}

/**
 * The members invited to a project with the role their invitation grants
 * there, by email; read only by whoever manages the project's grants.
 */
export function projectInvitationsQuery(project: string) {
  return queryOptions<ProjectInvitation[]>({
    queryKey: ["projects", project, "invitations"],
    queryFn: async () => (await unwrap(listProjectInvitations({ path: { project } }))).items,
  });
}

/** A project's tokens, revoked and expired ones included, the newest first. */
export function projectTokensQuery(project: string) {
  return queryOptions<ProjectToken[]>({
    queryKey: ["projects", project, "tokens"],
    queryFn: async () => (await unwrap(listProjectTokens({ path: { project } }))).items,
  });
}

/** Every member of the instance, for an instance admin. */
export const membersQuery = queryOptions<Member[]>({
  queryKey: ["members"],
  queryFn: async () => (await unwrap(listMembers())).items,
});

/** The instance's members matching a text and any of the statuses given. */
export function memberSearchQuery(search: { q?: string; status?: MemberStatus[] }) {
  return queryOptions<Member[]>({
    queryKey: ["members", "search", search],
    queryFn: async () => (await unwrap(listMembers({ query: search }))).items,
    placeholderData: keepPreviousData,
  });
}

export function memberQuery(member: string) {
  return queryOptions<Member>({
    queryKey: ["members", member],
    queryFn: () => unwrap(getMember({ path: { member } })),
    retry: false,
  });
}

/** The devices a member is signed in on, for an instance admin. */
export function memberSessionsQuery(member: string) {
  return queryOptions<Session[]>({
    queryKey: ["members", member, "sessions"],
    queryFn: async () => (await unwrap(listMemberSessions({ path: { member } }))).items,
  });
}

/** The identities a member linked at auth providers, and whether they hold a password, for an instance admin. */
export function memberIdentitiesQuery(member: string) {
  return queryOptions<MemberAuthMethods>({
    queryKey: ["members", member, "identities"],
    queryFn: () => unwrap(listMemberIdentities({ path: { member } })),
  });
}

/** The passkeys a member registered, for an instance admin; null where passkeys are unavailable. */
export function memberPasskeysQuery(member: string) {
  return queryOptions<Passkey[] | null>({
    queryKey: ["members", member, "passkeys"],
    queryFn: ({ client }) => passkeysOf(client, listMemberPasskeys({ path: { member } })),
  });
}

/** A member's personal access tokens, revoked and expired ones included, for an instance admin. */
export function memberTokensQuery(member: string) {
  return queryOptions<ApiToken[]>({
    queryKey: ["members", member, "tokens"],
    queryFn: async () => (await unwrap(listMemberTokens({ path: { member } }))).items,
  });
}

/** The instance's rules for sessions, API tokens and passwords. */
export const authSettingsQuery = queryOptions<AuthSettings>({
  queryKey: ["instance", "auth-settings"],
  queryFn: () => unwrap(getAuthSettings()),
});

/** What an invitation's link opens, read before anyone is signed in. */
export function invitationQuery(secret: string) {
  return queryOptions<Invitation>({
    queryKey: ["invitations", secret],
    queryFn: () => unwrap(getInvitation({ path: { secret } })),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
}

/**
 * What a password reset's link opens, read before anyone is signed in.
 * Like an invitation's, it is read once and forgotten with the page: its
 * key holds the secret.
 */
export function passwordResetQuery(secret: string) {
  return queryOptions<PasswordReset>({
    queryKey: ["password-resets", secret],
    queryFn: () => unwrap(getPasswordReset({ path: { secret } })),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
}

/** What every read of an audit log is cached under. */
export const auditQueryKey = ["audit"] as const;

/** Whose audit log: one project's, by its key, or the instance's. */
export type AuditScope = { project: string } | "instance";

/**
 * One page of an audit log for a search, of the server's size or of
 * `limit` entries. The page shown stays while the next one loads, so
 * paging and filtering do not blank the table.
 */
export function auditEntriesQuery(scope: AuditScope, search: AuditSearch, limit?: number) {
  return queryOptions<AuditEntryList>({
    queryKey: [...auditQueryKey, scope, search, limit],
    queryFn: () => {
      if (scope === "instance") {
        return unwrap(listAuditEntries({ query: { ...auditQueryOf(search), limit } }));
      }
      const { project: _instanceOnly, ...rest } = search;
      return unwrap(
        listProjectAuditEntries({
          path: { project: scope.project },
          query: { ...auditQueryOf(rest), limit },
        }),
      );
    },
    placeholderData: keepPreviousData,
  });
}

/**
 * The newest audit entries of one flag, by its identifier, which follows
 * it whatever its key, in one environment or in all:
 * what tells a member who made the version they ran into, and when.
 */
export function flagEntriesQuery(
  project: string,
  flagId: string,
  { environment, killSwitch, limit }: { environment?: string; killSwitch?: true; limit: number },
) {
  return queryOptions<AuditEntry[]>({
    queryKey: [...auditQueryKey, { project }, "flag", flagId, { environment, killSwitch, limit }],
    queryFn: async () =>
      (
        await unwrap(
          listProjectAuditEntries({
            path: { project },
            query: {
              entity_kind: ["flag"],
              entity_id: flagId,
              ...(environment ? { environment: [environment] } : {}),
              ...(killSwitch ? { kill_switch: true } : {}),
              limit,
            },
          }),
        )
      ).items,
  });
}

/**
 * One page of a flag's history, by the flag's identifier: its audit
 * entries in every environment, newest first, from the page's cursor.
 * The page shown stays while the next one loads.
 */
export function flagHistoryQuery(
  project: string,
  flagId: string,
  cursor: string | undefined,
  facets: { environment?: string[]; action?: string[]; actor?: string[] } = {},
) {
  return queryOptions<AuditEntryList>({
    queryKey: [...auditQueryKey, { project }, "flag", flagId, "history", facets, cursor],
    queryFn: () =>
      unwrap(
        listProjectAuditEntries({
          path: { project },
          query: {
            entity_kind: ["flag"],
            entity_id: flagId,
            ...(facets.environment ? { environment: facets.environment } : {}),
            ...(facets.action ? { action: facets.action } : {}),
            ...(facets.actor ? { actor: facets.actor } : {}),
            ...(cursor ? { cursor } : {}),
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });
}

/**
 * One page of a segment's history, by the segment's identifier: its audit
 * entries, newest first, from the page's cursor. The page shown stays
 * while the next one loads.
 */
export function segmentHistoryQuery(
  project: string,
  segmentId: string,
  cursor: string | undefined,
) {
  return queryOptions<AuditEntryList>({
    queryKey: [...auditQueryKey, { project }, "segment", segmentId, "history", cursor],
    queryFn: () =>
      unwrap(
        listProjectAuditEntries({
          path: { project },
          query: { entity_kind: ["segment"], entity_id: segmentId, ...(cursor ? { cursor } : {}) },
        }),
      ),
    placeholderData: keepPreviousData,
  });
}

/**
 * The audit entry of an experiment's start, if it started: who started
 * it, which the experiment itself does not record.
 */
export function experimentStartedQuery(project: string, experimentId: string) {
  return queryOptions<AuditEntry | null>({
    queryKey: [...auditQueryKey, { project }, "experiment", experimentId, "started"],
    queryFn: async () =>
      (
        await unwrap(
          listProjectAuditEntries({
            path: { project },
            query: {
              entity_kind: ["experiment"],
              entity_id: experimentId,
              action: ["experiment.started"],
              limit: 1,
            },
          }),
        )
      ).items[0] ?? null,
  });
}

/**
 * The history of one experiment, a page at a time, newest first: its
 * edits and transitions, and the alerts the checks raised on it.
 */
export function experimentHistoryQuery(
  project: string,
  experimentId: string,
  cursor: string | undefined,
) {
  return queryOptions<AuditEntryList>({
    queryKey: [...auditQueryKey, { project }, "experiment", experimentId, "history", cursor],
    queryFn: () =>
      unwrap(
        listProjectAuditEntries({
          path: { project },
          query: {
            entity_kind: ["experiment"],
            entity_id: experimentId,
            ...(cursor ? { cursor } : {}),
          },
        }),
      ),
  });
}

/**
 * The newest audit entries of one entity of a project, such as a segment
 * or an environment, by its kind and identifier: who made the version a
 * save ran into, and when.
 */
export function entityEntriesQuery(project: string, kind: string, id: string, limit: number) {
  return queryOptions<AuditEntry[]>({
    queryKey: [...auditQueryKey, { project }, kind, id, { limit }],
    queryFn: async () =>
      (
        await unwrap(
          listProjectAuditEntries({
            path: { project },
            query: { entity_kind: [kind], entity_id: id, limit },
          }),
        )
      ).items,
  });
}

export function projectAuditEntryQuery(project: string, entry: string) {
  return queryOptions<AuditEntry>({
    queryKey: [...auditQueryKey, { project }, "entry", entry],
    queryFn: () => unwrap(getProjectAuditEntry({ path: { project, entry } })),
    retry: false,
  });
}
