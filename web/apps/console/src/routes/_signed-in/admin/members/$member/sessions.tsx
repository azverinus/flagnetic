import { msg } from "@lingui/core/macro";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { MemberSessions } from "@/components/member-credentials";
import { memberQuery, meQuery } from "@/lib/queries";

export const Route = createFileRoute("/_signed-in/admin/members/$member/sessions")({
  staticData: { crumb: msg`Sessions` },
  component: Sessions,
});

/** The devices the member is signed in on; the member's page holds them once read. */
function Sessions() {
  const { member: id } = Route.useParams();
  const { data: member } = useSuspenseQuery(memberQuery(id));
  const { data: me } = useSuspenseQuery(meQuery);
  return <MemberSessions member={member} self={me.member?.id === id} />;
}
