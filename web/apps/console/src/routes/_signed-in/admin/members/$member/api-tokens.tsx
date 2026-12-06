import { msg } from "@lingui/core/macro";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { MemberTokens } from "@/components/member-credentials";
import { memberQuery, memberTokensQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/admin/members/$member/api-tokens")({
  staticData: { crumb: msg`API tokens` },
  loader: ({ context, params: { member } }) =>
    readAhead(context, (read) => [read(memberTokensQuery(member))]),
  component: Tokens,
});

/** The member's personal access tokens; the member's page holds the member once read. */
function Tokens() {
  const { member: id } = Route.useParams();
  const { data: member } = useSuspenseQuery(memberQuery(id));
  return <MemberTokens member={member} />;
}
