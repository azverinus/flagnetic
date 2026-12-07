import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { toast } from "sonner";

import { PasswordResetCompletion } from "@/components/password-reset-completion";
import { SignedOutLayout } from "@/components/signed-out-layout";
import { authMethodsQuery, meQuery, passwordResetQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { announceSessionChange } from "@/lib/signed-in";
import { useStartOver } from "@/lib/use-start-over";

/**
 * The page a password reset's one-time link opens, before anyone is signed
 * in: the member chooses a new password and is signed in with it, once they
 * gave the passkey it may owe.
 */
export const Route = createFileRoute("/password-reset/$secret")({
  loader: ({ context, params: { secret } }) =>
    readAhead(context, (read) => [read(passwordResetQuery(secret)), read(authMethodsQuery)]),
  component: PasswordResetPage,
});

function PasswordResetPage() {
  const { t } = useLingui();
  const { secret } = Route.useParams();
  const queryClient = useQueryClient();
  const router = useRouter();
  const startOver = useStartOver();
  return (
    <SignedOutLayout size="md">
      <PasswordResetCompletion
        secret={secret}
        onStartOver={startOver}
        onReset={(me) => {
          // Whoever this browser was signed in as before, the member is
          // signed in now; nothing read for another stays.
          queryClient.clear();
          queryClient.setQueryData(meQuery.queryKey, me);
          announceSessionChange("signed-in");
          toast.success(t`Your new password is set. Every other session of yours is signed out.`);
          void router.navigate({ to: "/", replace: true });
        }}
      />
    </SignedOutLayout>
  );
}
