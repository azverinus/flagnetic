import { msg } from "@lingui/core/macro";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { MemberIdentities } from "@/components/member-identities";
import { memberQuery, memberIdentitiesQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

export const Route = createFileRoute("/_signed-in/admin/members/$member/sign-in-methods")({
  staticData: { crumb: msg`Sign-in methods` },
  loader: ({ context, params: { member } }) =>
    readAhead(context, (read) => [read(memberIdentitiesQuery(member))]),
  component: SignInMethods,
});

/** The member's password and linked identities; the member's page holds the member once read. */
function SignInMethods() {
  const { member: id } = Route.useParams();
  const { data: member } = useSuspenseQuery(memberQuery(id));
  return <MemberIdentities member={member} />;
}
