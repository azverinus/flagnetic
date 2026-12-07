import {
  beginPasskeyEnrolment,
  beginSecondFactor,
  confirmSecondFactor,
  enrolPasskey,
  type Me,
} from "@flagnetic/api";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { UserRoundKeyIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

import { SignedOutNotice } from "@/components/signed-out-notice";
import { Button } from "@/components/ui/button";
import { PageTitle } from "@/components/ui/page-header";
import { ApiError, unwrap } from "@/lib/errors";
import { announcePasskeyOptions } from "@/lib/passkey-autofill";
import { passkeyPromptMessage, suggestedPasskeyName } from "@/lib/passkeys";
import {
  type OwedPasskey,
  type PendingSignInSource,
  type StartOverReason,
  startOverReason,
} from "@/lib/pending-sign-in";
import { authMethodsQuery } from "@/lib/queries";
import { signInRefusalMessage } from "@/lib/sign-in-refusals";
import { askForPasskey, createPasskey, PasskeyPromptError } from "@/lib/webauthn";

export type PendingSignInStepProps = {
  /** What the password is still refused a session for. */
  owed: OwedPasskey;
  /** Where the password was given, which the step says is done. */
  source: PendingSignInSource;
  /** Called with the caller once the session is open. */
  onSignedIn: (me: Me) => void;
  /**
   * Called to go back to the start of the sign-in page: with no reason when
   * the member chose to, and with one when this sign-in can no longer be
   * finished. The step stays busy until what it returns is done.
   */
  onStartOver: (why?: StartOverReason) => void | Promise<void>;
};

/**
 * The step between the right password and the session, wherever the password
 * was given: the member confirms it with a passkey they hold, or registers
 * the first one where the instance requires one. The browser's window opens
 * on a press, since a browser may refuse one nobody asked for. What can be
 * tried again is explained here; a sign-in that cannot be finished any more
 * starts over.
 */
export function PendingSignInStep({
  owed,
  source,
  onSignedIn,
  onStartOver,
}: PendingSignInStepProps) {
  const { i18n } = useLingui();
  const leadId = useId();
  const enrolling = owed === "enrol";
  // The browser's window waits for as long as the member does, and the
  // sign-in page asks for passkeys of its own: leaving closes it.
  const prompt = useRef<AbortController>(undefined);
  useEffect(() => () => prompt.current?.abort(), []);
  const finish = useMutation({
    mutationFn: async () => {
      const { signal } = (prompt.current = new AbortController());
      const options = await unwrap(
        enrolling ? beginPasskeyEnrolment({ body: {} }) : beginSecondFactor({ body: {} }),
      );
      announcePasskeyOptions();
      if (enrolling) {
        const credential = await createPasskey(options, { signal });
        const name = suggestedPasskeyName(i18n, navigator.userAgent);
        return unwrap(enrolPasskey({ body: { credential, name } }));
      }
      const credential = await askForPasskey(options, { signal });
      return unwrap(confirmSecondFactor({ body: { credential } }));
    },
    meta: { toast: false, readsAuditAgain: false },
    onSuccess: (me) => onSignedIn(me),
    onError: (error) => {
      // Whoever left meanwhile is signing in another way: an answer that comes
      // late does not send them back to the start.
      if (prompt.current?.signal.aborted) return undefined;
      const why = startOverReason(error);
      return why ? onStartOver(why) : undefined;
    },
  });

  // The button is what the step is about. It is disabled while the browser's
  // window is open, which takes the focus from it, so it is given back.
  const button = useRef<HTMLButtonElement>(null);
  const { isPending } = finish;
  useEffect(() => {
    if (!isPending) button.current?.focus();
  }, [isPending]);

  const { error } = finish;
  let refusal: string | undefined;
  if (error instanceof PasskeyPromptError) {
    refusal = passkeyPromptMessage(i18n, error, enrolling ? "creating" : "asking");
  } else if (error instanceof ApiError && !startOverReason(error)) {
    refusal = signInRefusalMessage(i18n, error, "second_factor");
  }

  return (
    <div className="flex flex-col gap-4">
      <div
        aria-hidden
        className="flex size-12 items-center justify-center self-center rounded-xl border"
      >
        <UserRoundKeyIcon className="size-6" />
      </div>
      <div className="mb-2 flex flex-col gap-2">
        <PageTitle>
          {enrolling ? (
            <Trans>Add a passkey to continue</Trans>
          ) : (
            <Trans>Confirm with your passkey</Trans>
          )}
        </PageTitle>
        <p id={leadId} className="text-sm text-muted-foreground">
          {enrolling ? enrolmentLeads[source] : confirmationLeads[source]}
        </p>
      </div>
      {enrolling ? <PasskeyFacts /> : null}
      {refusal ? <SignedOutNotice tone="error">{refusal}</SignedOutNotice> : null}
      <Button
        ref={button}
        aria-describedby={leadId}
        disabled={isPending}
        onClick={() => finish.mutate()}
      >
        {refusal ? (
          <Trans>Try again</Trans>
        ) : enrolling ? (
          <Trans>Add a passkey</Trans>
        ) : (
          <Trans context="verb on a button">Confirm with your passkey</Trans>
        )}
      </Button>
      <Button
        variant="link"
        size="sm"
        className="h-auto self-center p-0 font-normal"
        onClick={() => void onStartOver()}
      >
        <Trans>Use another way to sign in</Trans>
      </Button>
      {enrolling ? null : (
        <p className="text-center text-xs text-muted-foreground">
          <Trans>
            Lost your passkey? Ask an instance admin to remove it. You then sign in with your
            password.
          </Trans>
        </p>
      )}
    </div>
  );
}

/** What the password did, and why a passkey of the member's is asked for now. */
const confirmationLeads: Record<PendingSignInSource, ReactNode> = {
  sign_in: (
    <Trans>
      Your password is right. You hold a passkey, so one more step: confirm with it in your
      browser's window.
    </Trans>
  ),
  reset: (
    <Trans>Your new password is set. You hold a passkey, so confirm with it to sign in.</Trans>
  ),
  invitation: (
    <Trans>Your password is set. You hold a passkey, so confirm with it to finish joining.</Trans>
  ),
};

/** What the password did, and why a first passkey is asked for now. */
const enrolmentLeads: Record<PendingSignInSource, ReactNode> = {
  sign_in: (
    <Trans>
      Your password is right. This instance also requires a passkey, and you have none yet.
    </Trans>
  ),
  reset: (
    <Trans>
      Your new password is set. This instance also requires a passkey, so add one to sign in.
    </Trans>
  ),
  invitation: (
    <Trans>
      Your password is set. This instance also requires a passkey, so add one to finish joining.
    </Trans>
  ),
};

/** What a passkey is and what it will be for, to somebody who has none. */
function PasskeyFacts() {
  const methods = useQuery(authMethodsQuery);
  return (
    <ul className="flex list-disc flex-col gap-2 pl-4 text-sm text-muted-foreground">
      <li>
        <Trans>
          It is kept by your computer, phone or security key, and opened with a fingerprint, a face
          or a PIN.
        </Trans>
      </li>
      <li>
        {methods.data?.passkey_sign_in_available ? (
          <Trans>From now on you confirm your password with it, or sign in with it alone.</Trans>
        ) : (
          <Trans>From now on you confirm your password with it.</Trans>
        )}
      </li>
    </ul>
  );
}
