import { Trans } from "@lingui/react/macro";
import type { Me } from "@flagnetic/api";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, isRedirect, redirect, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { PendingSignInStep } from "@/components/pending-sign-in-step";
import { SignInForm, SignInLead, type SignInStep } from "@/components/sign-in-form";
import { SignedOutLayout } from "@/components/signed-out-layout";
import type { OwedPasskey } from "@/lib/pending-sign-in";
import { meQuery, authMethodsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { safeReturnTo } from "@/lib/return-to";
import { announceSessionChange, validateSignInSearch } from "@/lib/signed-in";
import { useStartOver } from "@/lib/use-start-over";
import { PageTitle } from "@/components/ui/page-header";

export const Route = createFileRoute("/sign-in")({
  validateSearch: validateSignInSearch,
  beforeLoad: async ({ context, search }) => {
    // A member already signed in has nothing to do here.
    try {
      await context.queryClient.ensureQueryData(meQuery);
      throw redirect({ href: safeReturnTo(search.returnTo) });
    } catch (error) {
      if (isRedirect(error)) throw error;
    }
  },
  loader: ({ context }) => readAhead(context, (read) => [read(authMethodsQuery)]),
  component: SignInPage,
});

function SignInPage() {
  const { returnTo, ended, error, provider, email } = Route.useSearch();
  const [step, setStep] = useState<SignInStep>("email");
  // The password was right and owes a passkey: that is all the page asks then.
  const [owed, setOwed] = useState<OwedPasskey>();
  const queryClient = useQueryClient();
  const router = useRouter();
  const startOver = useStartOver(returnTo);
  const enter = (me: Me) => {
    queryClient.setQueryData(meQuery.queryKey, me);
    announceSessionChange("signed-in");
    void router.navigate({ href: safeReturnTo(returnTo), replace: true });
  };
  if (owed) {
    // Keyed as a screen of its own: it takes the form's place whole, instead
    // of the form's frame changing size around it.
    return (
      <SignedOutLayout key="owed">
        <PendingSignInStep
          owed={owed}
          source="sign_in"
          onSignedIn={enter}
          onStartOver={async (why) => {
            await startOver(why);
            // Only now, so the form opens with the reason already above it.
            setStep("email");
            setOwed(undefined);
          }}
        />
      </SignedOutLayout>
    );
  }
  return (
    <SignedOutLayout>
      <div className="flex flex-col gap-2">
        <PageTitle>
          <Trans>Sign in</Trans>
        </PageTitle>
        <SignInLead step={step} />
      </div>
      <SignInForm
        ended={ended}
        returnTo={returnTo}
        error={error}
        errorProvider={provider}
        errorEmail={email}
        onStep={setStep}
        onPasskeyOwed={setOwed}
        onSignedIn={enter}
      />
    </SignedOutLayout>
  );
}
