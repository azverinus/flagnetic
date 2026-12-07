import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";

import type { StartOverReason } from "./pending-sign-in";
import { authMethodsQuery } from "./queries";
import { readAhead } from "./read-ahead";

/**
 * Goes to the start of the sign-in page from a pending sign-in, saying why
 * when it ended by itself. What ended it may have changed the ways in, so
 * they are read again first and the page opens with those there are now.
 */
export function useStartOver(returnTo?: string): (why?: StartOverReason) => Promise<void> {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async (why) => {
    if (why) {
      await readAhead({ queryClient }, () => [
        queryClient.fetchQuery({ ...authMethodsQuery, staleTime: 0 }),
      ]);
    }
    await router.navigate({ to: "/sign-in", search: { returnTo, ...why }, replace: true });
  };
}
