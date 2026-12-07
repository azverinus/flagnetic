import { msg } from "@lingui/core/macro";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { MemberSessions } from "@/components/member-credentials";
import { authMethodsQuery, memberQuery, meQuery, memberSessionsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/admin/members/$member/sessions")({
  staticData: { crumb: msg`Sessions` },
  loader: ({ context, params: { member } }) =>
    readAhead(context, (read) => [read(memberSessionsQuery(member)), read(authMethodsQuery)]),
  component: Sessions,
});

/** The devices the member is signed in on; the member's page holds them once read. */
function Sessions() {
  const { member: id } = Route.useParams();
  const { data: member } = useSuspenseQuery(memberQuery(id));
  const { data: me } = useSuspenseQuery(meQuery);
  return <MemberSessions member={member} self={me.member?.id === id} />;
}
