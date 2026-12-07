import { Trans } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, isRedirect, redirect, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { SignInForm, SignInLead, type SignInStep } from "@/components/sign-in-form";
import { SignedOutLayout } from "@/components/signed-out-layout";
import { meQuery, authMethodsQuery } from "@/lib/queries";
import { readAhead } from "@/lib/read-ahead";
import { safeReturnTo } from "@/lib/return-to";
import { announceSessionChange, validateSignInSearch } from "@/lib/signed-in";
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
  const queryClient = useQueryClient();
  const router = useRouter();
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
        onSignedIn={(me) => {
          queryClient.setQueryData(meQuery.queryKey, me);
          announceSessionChange("signed-in");
          void router.navigate({ href: safeReturnTo(returnTo), replace: true });
        }}
      />
    </SignedOutLayout>
  );
}
