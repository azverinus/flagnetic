import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";

import { InvitationAcceptance } from "@/components/invitation-acceptance";
import { SignedOutLayout } from "@/components/signed-out-layout";
import { authMethodsQuery, meQuery, invitationQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { announceSessionChange } from "@/lib/signed-in";
import { useStartOver } from "@/lib/use-start-over";

/**
 * The page an invitation's one-time link opens, before anyone is signed
 * in: the invited person sets their first password and is signed in, once
 * they gave the passkey it may owe.
 */
export const Route = createFileRoute("/invitations/$secret")({
  loader: ({ context, params: { secret } }) =>
    readAhead(context, (read) => [read(invitationQuery(secret)), read(authMethodsQuery)]),
  component: InvitationPage,
});

function InvitationPage() {
  const { secret } = Route.useParams();
  const queryClient = useQueryClient();
  const router = useRouter();
  const startOver = useStartOver();
  return (
    <SignedOutLayout size="md">
      <InvitationAcceptance
        secret={secret}
        onStartOver={startOver}
        onAccepted={(me) => {
          // Whoever this browser was signed in as before, the new
          // member is signed in now; nothing read for another stays.
          queryClient.clear();
          queryClient.setQueryData(meQuery.queryKey, me);
          announceSessionChange("signed-in");
          void router.navigate({ to: "/", replace: true });
        }}
      />
    </SignedOutLayout>
  );
}
