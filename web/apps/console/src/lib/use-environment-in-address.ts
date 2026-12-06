import type { Environment } from "@flagnetic/api";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";

import { resolveEnvironment } from "./flags";
import { lastEnvironment, rememberLastEnvironment } from "./preferences";

export type EnvironmentInAddressOptions = {
  /** Other parameters a change of environment drops, such as a page's cursor; `cursor` by default. */
  resets?: readonly string[];
};

/**
 * The environment a page of a project opens on: the one the address
 * names, else the one this browser showed last in the project, else the
 * first in the project's order.
 */
export function shownEnvironment(
  project: string,
  environments: readonly Pick<Environment, "key">[],
  asked: string | undefined,
): string | undefined {
  return resolveEnvironment(
    environments.map((environment) => environment.key),
    asked,
    lastEnvironment(project),
  );
}

/**
 * The environment a page of a project shows, held in the `environment`
 * search parameter, so a reload or a shared link opens it again: the one
 * the address names, else the one this browser showed last in the project,
 * else the first in the project's order. Once the environments are known
 * the address is made to name it, and the one shown is remembered for the
 * project; `choose` moves to another as a new entry of the history.
 * Nothing is resolved while the environments are still being read.
 */
export function useEnvironmentInAddress(
  project: string,
  environments: readonly Pick<Environment, "key">[] | undefined,
  { resets = ["cursor"] }: EnvironmentInAddressOptions = {},
): { environment: string | undefined; choose: (key: string) => void } {
  const search: Record<string, unknown> = useSearch({ strict: false });
  const navigate = useNavigate();
  const asked = typeof search.environment === "string" ? search.environment : undefined;
  const environment = environments ? shownEnvironment(project, environments, asked) : asked;
  const known = environments !== undefined;
  const resetKeys = resets.join("\u0000");

  useEffect(() => {
    if (!known || environment === undefined) return;
    rememberLastEnvironment(project, environment);
    if (environment !== asked) {
      // An environment the address names that the project lacks is
      // replaced as a change of environment is, dropping what belonged to
      // it; an address naming none had nothing that belonged to one.
      const dropped = asked === undefined ? {} : droppedBy(resetKeys);
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, ...dropped, environment }),
        replace: true,
      } as never);
    }
  }, [known, environment, asked, project, navigate, resetKeys]);

  const choose = useCallback(
    (key: string) =>
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          ...droppedBy(resetKeys),
          environment: key,
        }),
      } as never),
    [navigate, resetKeys],
  );

  return { environment, choose };
}

/** The parameters named in `keys`, joined by NUL, each set to none. */
function droppedBy(keys: string): Record<string, undefined> {
  return Object.fromEntries(
    keys
      .split("\u0000")
      .filter(Boolean)
      .map((name) => [name, undefined]),
  );
}
