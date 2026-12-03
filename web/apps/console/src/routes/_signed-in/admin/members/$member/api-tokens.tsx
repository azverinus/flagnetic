import { msg } from "@lingui/core/macro";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { MemberTokens } from "@/components/member-credentials";
import { memberQuery } from "@/lib/queries";

export const Route = createFileRoute("/_signed-in/admin/members/$member/api-tokens")({
  staticData: { crumb: msg`API tokens` },
  component: Tokens,
});

/** The member's personal access tokens; the member's page holds the member once read. */
function Tokens() {
  const { member: id } = Route.useParams();
  const { data: member } = useSuspenseQuery(memberQuery(id));
  return <MemberTokens member={member} />;
}
