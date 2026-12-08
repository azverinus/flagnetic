import {
  type ExperimentalFeature,
  type ExperimentalFeatureName,
  listExperimentalFeatures,
} from "@flagnetic/api";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";

import { authProvidersKey } from "./auth-providers";
import { unwrap } from "./errors";
import {
  authMethodsQuery,
  membersQuery,
  meQuery,
  myIdentitiesQuery,
  myPasskeysQuery,
  mySessionsQuery,
} from "./queries";

/** Every experimental feature with who uses it, in the server's order, for an instance admin. */
export const experimentalFeaturesQuery = queryOptions<ExperimentalFeature[]>({
  queryKey: ["instance", "experimental-features"],
  queryFn: async () => (await unwrap(listExperimentalFeatures())).items,
});

/**
 * Whether an experimental feature is on, as whoever is signed in is told;
 * off until that is known. What belongs to one is not shown while it is off.
 */
export function useExperimentalFeature(feature: ExperimentalFeatureName): boolean {
  return useExperimentalFeatures().includes(feature);
}

const none: readonly ExperimentalFeatureName[] = [];

/** The experimental features that are on, for a screen that asks about several. */
export function useExperimentalFeatures(): readonly ExperimentalFeatureName[] {
  const { data: me } = useQuery(meQuery);
  return me?.experimental_features ?? none;
}

/**
 * Makes this tab follow a switch the server has just answered. What the
 * member sees is judged by who is signed in, so that is changed at once; and
 * every answer about ways to sign in is forgotten rather than marked stale,
 * since a screen opens on what is remembered and would then move.
 */
export async function followSwitch(
  queryClient: QueryClient,
  switched: ExperimentalFeature,
): Promise<void> {
  const { feature, enabled } = switched;
  // A read started before the switch would otherwise land after it and show
  // the feature as it was.
  await queryClient.cancelQueries({ queryKey: experimentalFeaturesQuery.queryKey });
  queryClient.setQueryData(experimentalFeaturesQuery.queryKey, (features) =>
    features?.map((each) => (each.feature === feature ? switched : each)),
  );
  queryClient.setQueryData(meQuery.queryKey, (me) => {
    if (!me) return me;
    const others = me.experimental_features.filter((each) => each !== feature);
    return { ...me, experimental_features: enabled ? [...others, feature] : others };
  });
  for (const { queryKey } of [
    myPasskeysQuery,
    myIdentitiesQuery,
    mySessionsQuery,
    membersQuery,
    authMethodsQuery,
    { queryKey: authProvidersKey },
  ]) {
    void queryClient.resetQueries({ queryKey });
  }
  // Switching off ends the sessions the feature opened. If this is one of
  // them, asking who is signed in takes the member to the sign-in page now
  // instead of at their next click.
  void queryClient.invalidateQueries({ queryKey: meQuery.queryKey, exact: true });
}

export type SwitchOffResume = {
  /** The feature whose switching off waits to be confirmed again. */
  switch_off?: ExperimentalFeatureName;
};

/**
 * Reads what to pick up after a provider confirmed who the member is. Only
 * switching passkeys off asks for that, and the address opens the question
 * and answers nothing, since anybody can write it.
 */
export function validateSwitchOffResume(search: Record<string, unknown>): SwitchOffResume {
  return search.switch_off === "passkeys" ? { switch_off: "passkeys" } : {};
}
