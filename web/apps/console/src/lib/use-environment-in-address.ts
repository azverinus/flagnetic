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
  const environment = environments
    ? resolveEnvironment(
        environments.map((env) => env.key),
        asked,
        lastEnvironment(project),
      )
    : asked;
  const known = environments !== undefined;

  useEffect(() => {
    if (!known || environment === undefined) return;
    rememberLastEnvironment(project, environment);
    if (environment !== asked) {
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, environment }),
        replace: true,
      } as never);
    }
  }, [known, environment, asked, project, navigate]);

  const resetKeys = resets.join("\u0000");
  const choose = useCallback(
    (key: string) =>
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          ...Object.fromEntries(
            resetKeys
              .split("\u0000")
              .filter(Boolean)
              .map((name) => [name, undefined]),
          ),
          environment: key,
        }),
      } as never),
    [navigate, resetKeys],
  );

  return { environment, choose };
}
