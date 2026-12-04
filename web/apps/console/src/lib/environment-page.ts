import { type Environment, type FlagType, type ListFlagsData, zFlagType } from "@flagnetic/api";
import { createContext, useContext } from "react";

import { type FlagStateFilter, flagStateFilters } from "./flags";
import { valuesOf } from "./search-params";

/** The tabs of an environment's page, by the last part of their address. */
export const environmentTabs = {
  flags: "/projects/$project/environments/$environment/flags",
  experiments: "/projects/$project/environments/$environment/experiments",
  sdks: "/projects/$project/environments/$environment/sdks",
  "sdk-keys": "/projects/$project/environments/$environment/sdk-keys",
  settings: "/projects/$project/environments/$environment/settings",
} as const;

export type EnvironmentTab = keyof typeof environmentTabs;

function isEnvironmentTab(value: string): value is EnvironmentTab {
  return Object.hasOwn(environmentTabs, value);
}

/** The tab an address shows, Flags unless it names another. */
export function environmentTabOf(pathname: string): EnvironmentTab {
  const last = pathname.split("/").filter(Boolean).at(-1) ?? "";
  return isEnvironmentTab(last) ? last : "flags";
}

/**
 * The tab an address written before the tabs were routes meant: the
 * environment's page kept its tab in `?tab=`, and opened on its SDK keys.
 * The page opens on its flags now, so only a tab the address names is
 * kept.
 */
export function legacyEnvironmentTab(search: Record<string, unknown>): EnvironmentTab {
  const tab = typeof search.tab === "string" ? search.tab : "";
  return isEnvironmentTab(tab) ? tab : "flags";
}

/**
 * What an environment's page hands its tabs: the environment as read,
 * once read, so no tab waits on it again.
 */
export type EnvironmentPage = {
  project: string;
  environment: Environment;
};

export const EnvironmentPageContext = createContext<EnvironmentPage | null>(null);

/** The environment of the page a tab is shown in. */
export function useEnvironmentPage(): EnvironmentPage {
  const page = useContext(EnvironmentPageContext);
  if (!page) throw new Error("An environment's tab is shown inside the environment's page.");
  return page;
}

/**
 * The Flags tab's filters as search parameters, so a filtered view and
 * its page can be shared and survive a reload: `state` is judged in the
 * page's environment; `type`, `owner` (a member's identifier) and `tag`
 * each match any of their values; `cursor` is the server's keyset cursor
 * of the page shown.
 */
export type EnvironmentFlagsSearch = {
  q?: string;
  state?: FlagStateFilter[];
  type?: FlagType[];
  owner?: string[];
  tag?: string[];
  cursor?: string;
};

/** The facets of the Flags tab, as the address names them. */
export const environmentFlagsFacets = ["state", "type", "owner", "tag"] as const;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function listOf<T extends string>(value: unknown, accept: (value: string) => value is T) {
  const values = valuesOf(value).filter(accept);
  return values.length > 0 ? values : undefined;
}

const isState = (value: string): value is FlagStateFilter =>
  (flagStateFilters as readonly string[]).includes(value);
const isType = (value: string): value is FlagType => zFlagType.safeParse(value).success;
const isText = (value: string): value is string => value.trim() !== "";

/**
 * Reads the Flags tab's search parameters, dropping anything the server
 * would refuse, so a mistyped address opens the list rather than an error.
 * A facet's values come as one parameter or the parameter repeated.
 */
export function validateEnvironmentFlagsSearch(
  search: Record<string, unknown>,
): EnvironmentFlagsSearch {
  const out: EnvironmentFlagsSearch = {};
  const q = text(search.q);
  if (q !== undefined) out.q = q;
  const cursor = text(search.cursor);
  if (cursor !== undefined) out.cursor = cursor;
  const state = listOf(search.state, isState);
  if (state) out.state = state;
  const type = listOf(search.type, isType);
  if (type) out.type = type;
  const owner = listOf(search.owner, isText);
  if (owner) out.owner = owner;
  const tag = listOf(search.tag, isText);
  if (tag) out.tag = tag;
  return out;
}

/** Whether the search narrows the flags; the page shown narrows nothing. */
export function isEnvironmentFlagsFiltered(search: EnvironmentFlagsSearch): boolean {
  return search.q !== undefined || environmentFlagsFacets.some((facet) => search[facet]);
}

/** The list request of the Flags tab: the flags that are not archived, judged in the environment. */
export function environmentFlagsQueryOf(
  environment: string,
  search: EnvironmentFlagsSearch,
): NonNullable<ListFlagsData["query"]> {
  return { ...search, environment };
}
