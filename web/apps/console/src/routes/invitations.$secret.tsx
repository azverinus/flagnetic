import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";

import { InvitationAcceptance } from "@/components/invitation-acceptance";
import { SignedOutLayout } from "@/components/signed-out-layout";
import { meQuery, invitationQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { announceSessionChange } from "@/lib/signed-in";

/**
 * The page an invitation's one-time link opens, before anyone is signed
 * in: the invited person sets their first password and is signed in.
 */
export const Route = createFileRoute("/invitations/$secret")({
  loader: ({ context, params: { secret } }) =>
    readAhead(context, (read) => [read(invitationQuery(secret))]),
  component: InvitationPage,
});

function InvitationPage() {
  const { secret } = Route.useParams();
  const queryClient = useQueryClient();
  const router = useRouter();
  return (
    <SignedOutLayout size="md">
      <InvitationAcceptance
        secret={secret}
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
