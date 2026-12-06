import type { I18n } from "@lingui/core";
import { MutationCache, QueryClient } from "@tanstack/react-query";

import { ApiError } from "./errors";
import { auditQueryKey, isProjectSummaryKey } from "./queries";
import { toastError } from "./toast";

/** A refusal is the server's answer; only a failure to reach it is worth retrying. */
function retry(count: number, error: unknown): boolean {
  return count < 2 && error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

/**
 * How long an answer counts as current. A navigation reads what its screen
 * shows just before the screen does, and without this the screen would ask
 * for all of it again at once. A change still reads what it touched again.
 */
const staleTime = 2_000;

/**
 * The console's query client. A refused change is toasted unless the
 * screen explains it in place, and an ended session goes back to sign-in
 * instead. Every change to a project or the instance that succeeds is
 * recorded in an audit log and may move a project summary's figures, so
 * the logs and summaries shown are read again; signing in and out, which
 * change the session only, opt out.
 */
export function createQueryClient(i18n: I18n): QueryClient {
  const queryClient: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry, staleTime } },
    mutationCache: new MutationCache({
      onSuccess: (_data, _variables, _context, mutation) => {
        if (mutation.meta?.readsAuditAgain === false) return;
        void queryClient.invalidateQueries({ queryKey: auditQueryKey });
        void queryClient.invalidateQueries({
          predicate: (query) => isProjectSummaryKey(query.queryKey),
        });
      },
      onError: (error, _variables, _context, mutation) => {
        if (mutation.meta?.toast === false || (error instanceof ApiError && error.status === 401)) {
          return;
        }
        toastError(i18n, error);
      },
    }),
  });
  return queryClient;
}
