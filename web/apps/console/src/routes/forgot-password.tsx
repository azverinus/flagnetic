import { createFileRoute } from "@tanstack/react-router";

import { PasswordResetRequest } from "@/components/password-reset-request";
import { SignedOutLayout } from "@/components/signed-out-layout";
import { authMethodsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";

/**
 * The page the sign-in page's forgotten-password link opens: a member asks
 * for a password reset by mail.
 */
export const Route = createFileRoute("/forgot-password")({
  loader: ({ context }) => readAhead(context, (read) => [read(authMethodsQuery)]),
  component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
  return (
    <SignedOutLayout>
      <PasswordResetRequest />
    </SignedOutLayout>
  );
}
