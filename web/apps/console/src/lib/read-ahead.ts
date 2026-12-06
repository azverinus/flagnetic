import type { Member } from "@flagnetic/api";
import type { QueryClient } from "@tanstack/react-query";

import { membersQuery, projectMembersQuery } from "./queries";

/** How long a navigation waits for a screen's data before showing the screen without it. */
const patience = 1_000;

/** Reads a query unless the cache already holds its answer. */
export type Read = QueryClient["ensureQueryData"];

/**
 * Reads what a screen shows before the router shows it, so it opens whole
 * instead of drawing itself empty and moving as each answer arrives. The
 * screen before it stays meanwhile. A read that fails, or one slower than
 * a second, does not hold the screen back: it opens, and says so or shows
 * its placeholders itself. An answer in the cache is used as it is, and
 * the screen reads it again once it shows.
 */
export async function readAhead(
  { queryClient }: { queryClient: QueryClient },
  reads: (read: Read) => readonly unknown[],
): Promise<void> {
  const read = queryClient.ensureQueryData.bind(queryClient) as Read;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const enough = new Promise<void>((done) => {
    timer = setTimeout(done, patience);
  });
  await Promise.race([Promise.allSettled(reads(read)), enough]);
  clearTimeout(timer);
}

/** The reads of `useKnownMembers`: the project's members and, for an instance admin, every member. */
export function readKnownMembers(
  read: Read,
  project: string,
  caller: Pick<Member, "instance_admin"> | null | undefined,
): readonly unknown[] {
  return [
    read(projectMembersQuery(project)),
    caller?.instance_admin ? read(membersQuery) : undefined,
  ];
}
