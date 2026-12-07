import { msg } from "@lingui/core/macro";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";

import { MemberIdentities } from "@/components/member-identities";
import { MemberPasskeys } from "@/components/member-passkeys";
import {
  authMethodsOfQuery,
  memberIdentitiesQuery,
  memberPasskeysQuery,
  memberQuery,
  meQuery,
} from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { validatePasskeyResume } from "@/lib/reauthentication";

export const Route = createFileRoute("/_signed-in/admin/members/$member/sign-in-methods")({
  validateSearch: validatePasskeyResume,
  staticData: { crumb: msg`Sign-in methods` },
  loader: ({ context, params: { member } }) =>
    readAhead(context, (read) => [
      // Not shown while they are switched off.
      read(meQuery).then(({ experimental_features: on }) =>
        on.includes("passkeys") ? read(memberPasskeysQuery(member)) : undefined,
      ),
      read(memberIdentitiesQuery(member)),
      // How the member's email signs in follows from the member.
      read(memberQuery(member)).then(({ email }) => read(authMethodsOfQuery(email))),
    ]),
  component: SignInMethods,
});

/** The member's passkeys, password and linked identities; the member's page holds the member once read. */
function SignInMethods() {
  const { member: id } = Route.useParams();
  const { data: member } = useSuspenseQuery(memberQuery(id));
  const { data: me } = useSuspenseQuery(meQuery);
  const resume = Route.useSearch();
  const navigate = Route.useNavigate();
  const resuming = Object.keys(resume).length > 0;
  // The page picked it up as it opened; a reload must not open it again.
  useEffect(() => {
    if (resuming) void navigate({ search: {}, replace: true });
  }, [navigate, resuming]);
  return (
    <div className="flex flex-col gap-5">
      <MemberPasskeys member={member} self={me.member?.id === id} resume={resume} />
      <MemberIdentities member={member} />
    </div>
  );
}
