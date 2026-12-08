import {
  type GroupMapping,
  type GroupMappings,
  type GroupMappingsRun,
  getAuthProviderGroupMappings,
  replaceAuthProviderGroupMappings,
} from "@flagnetic/api";
import type { I18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { queryOptions } from "@tanstack/react-query";

import { formatNumber } from "@/i18n/format";

import { unwrap } from "./errors";
import { authProvidersKey } from "./auth-providers";

/**
 * A provider's group mappings with the version they were read at, which a
 * replacement names so it is refused when the list moved on meanwhile.
 */
export type SavedMappings = { items: GroupMapping[]; etag: string };

/** A provider's group mappings, in the order it evaluates them. */
export function groupMappingsQuery(slug: string) {
  return queryOptions<SavedMappings>({
    queryKey: [...authProvidersKey, slug, "group-mappings"],
    queryFn: async () => {
      const settled = await getAuthProviderGroupMappings({ path: { provider: slug } });
      const data = await unwrap(Promise.resolve(settled));
      return { items: data.items, etag: settled.response?.headers.get("etag") ?? "" };
    },
  });
}

/**
 * Replaces the mappings, which the server runs at once for every member the
 * provider knows. `etag` is the version the rows were based on, never a newer
 * one read since: the server refuses the write when the list moved on.
 */
export async function replaceGroupMappings(
  slug: string,
  body: GroupMappings,
  etag: string,
): Promise<{ run: GroupMappingsRun; etag: string }> {
  const settled = await replaceAuthProviderGroupMappings({
    path: { provider: slug },
    body,
    headers: { "If-Match": etag },
  });
  const run = await unwrap(Promise.resolve(settled));
  return { run, etag: settled.response?.headers.get("etag") ?? "" };
}

/** What a mapping grants: a role in a project, or instance admin. */
export type MappingTarget = "role" | "instance_admin";

/** One mapping as its row holds it; the project and role are kept while the row grants instance admin. */
export type MappingRow = {
  /** Identifies the row while others are added and removed around it. */
  id: string;
  group: string;
  /** Matches every member the provider knows, in place of a group; it grants a role, never instance admin. */
  allMembers: boolean;
  target: MappingTarget;
  project: string;
  role: string;
};

let rowCount = 0;

/** A new row: no group, or every member, and a role in a project not chosen yet. */
export function newRow({ allMembers = false }: { allMembers?: boolean } = {}): MappingRow {
  rowCount += 1;
  return {
    id: `mapping-${rowCount}`,
    group: "",
    allMembers,
    target: "role",
    project: "",
    role: "",
  };
}

/** The rows of the mappings a provider holds, in their order. */
export function mappingRows(items: readonly GroupMapping[]): MappingRow[] {
  return items.map((item) => ({
    ...newRow(),
    group: item.group ?? "",
    allMembers: item.all_members === true,
    target: item.instance_admin === true ? "instance_admin" : "role",
    project: item.project ?? "",
    role: item.role ?? "",
  }));
}

function mappingOf(row: MappingRow): GroupMapping {
  if (row.allMembers) return { all_members: true, project: row.project, role: row.role };
  const group = row.group.trim();
  return row.target === "instance_admin"
    ? { group, instance_admin: true }
    : { group, project: row.project, role: row.role };
}

/** The request that replaces the mappings with what the rows hold. */
export function bodyOf(rows: readonly MappingRow[]): GroupMappings {
  return { items: rows.map(mappingOf) };
}

/** Whether the rows send exactly the mappings saved. */
export function sameMappings(rows: readonly MappingRow[], saved: readonly GroupMapping[]): boolean {
  const sent = bodyOf(rows).items;
  return (
    sent.length === saved.length &&
    sent.every(
      (item, at) =>
        item.group === saved[at]?.group &&
        item.all_members === saved[at]?.all_members &&
        item.project === saved[at]?.project &&
        item.role === saved[at]?.role &&
        item.instance_admin === saved[at]?.instance_admin,
    )
  );
}

export type RowErrors = Partial<Record<"group" | "project" | "role", string>>;

/** What each row gets wrong that the server would refuse, by field; none for a row that is complete. */
export function checkRows(i18n: I18n, rows: readonly MappingRow[]): (RowErrors | undefined)[] {
  return rows.map((row) => {
    const errors: RowErrors = {};
    if (!row.allMembers && row.group.trim() === "")
      errors.group = i18n._(msg`Enter the directory group.`);
    if (row.target === "role") {
      if (row.project === "") errors.project = i18n._(msg`Choose a project.`);
      if (row.role === "") errors.role = i18n._(msg`Choose a role.`);
    }
    return Object.keys(errors).length > 0 ? errors : undefined;
  });
}

/** What running the replaced mappings did, as a sentence in the member's language. */
export function runSummary(i18n: I18n, run: GroupMappingsRun): string {
  const granted = formatNumber(i18n, run.granted);
  const revoked = formatNumber(i18n, run.revoked);
  const done = i18n._(msg`Granted ${granted}, removed ${revoked}.`);
  if (run.kept_instance_admin === 0) return done;
  const kept = i18n._(
    msg`${plural(run.kept_instance_admin, {
      one: "# member stays instance admin, being the last active one.",
      other: "# members stay instance admins, being the last active ones.",
    })}`,
  );
  return `${done} ${kept}`;
}

/**
 * How a project is called among the others: its name, with its key where
 * another project has the same name, since a role given in the wrong one is
 * access nobody meant to give. One the admin cannot see is called by its key.
 */
export function projectLabel(
  projects: readonly { key: string; name: string }[],
  key: string,
): string {
  const project = projects.find((each) => each.key === key);
  if (project === undefined) return key;
  const shared = projects.some((each) => each.key !== key && each.name === project.name);
  return shared ? `${project.name} (${key})` : project.name;
}
