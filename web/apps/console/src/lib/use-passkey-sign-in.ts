import { beginPasskeySignIn, type Me, signInWithPasskey } from "@flagnetic/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";

import { ApiError, unwrap } from "./errors";
import { announcePasskeyOptions, offerPasskeysInAutofill } from "./passkey-autofill";
import { authMethodsQuery, domainOnly } from "./queries";
import { askForPasskey, PasskeyPromptError } from "./webauthn";

/** The refusals that say the instance signs nobody in with a passkey any more. */
const noLongerOffered = [
  "experimental_feature_disabled",
  "passkey_sign_in_disabled",
  "passkeys_unavailable",
];

export type PasskeySignIn = {
  /**
   * Opens the browser's passkey window. The email typed already, if any,
   * lets the server say that its domain signs in elsewhere before the device
   * asks for anything; its domain alone is sent, since only that is judged.
   */
  start: (email: string) => void;
  pending: boolean;
  /** Why it did not sign in; nothing when the person closed the window. */
  error: ApiError | PasskeyPromptError | undefined;
  reset: () => void;
};

/**
 * Signing in with a passkey alone: by a button, and, while `autofill` says
 * that the email can be typed, by choosing one among the suggestions of its
 * field. The device says who the person is, so neither needs the email.
 */
export function usePasskeySignIn({
  autofill,
  onStart,
  onSignedIn,
}: {
  autofill: boolean;
  /** Called as an attempt begins, by the button or by a suggestion chosen. */
  onStart: () => void;
  onSignedIn: (me: Me) => void;
}): PasskeySignIn {
  const queryClient = useQueryClient();
  const stopOffering = useRef<() => void>(undefined);
  const signIn = useMutation({
    mutationFn: async (by: { email: string } | { credential: Record<string, unknown> }) => {
      if ("credential" in by) {
        return unwrap(signInWithPasskey({ body: { credential: by.credential } }));
      }
      // The browser has one passkey request at a time, and the server one set
      // of options per browser: the suggestions give way before either is asked.
      stopOffering.current?.();
      const body = by.email.includes("@") ? { email: domainOnly(by.email) } : {};
      const options = await unwrap(beginPasskeySignIn({ body }));
      announcePasskeyOptions();
      const credential = await askForPasskey(options);
      return unwrap(signInWithPasskey({ body: { credential } }));
    },
    meta: { toast: false, readsAuditAgain: false },
    onMutate: onStart,
    onSuccess: onSignedIn,
    onError: (error) => {
      if (error instanceof ApiError && noLongerOffered.includes(error.code)) {
        void queryClient.invalidateQueries({ queryKey: authMethodsQuery.queryKey });
      }
    },
  });

  const { mutate, submittedAt } = signIn;
  // Offered again once an attempt failed or was given up: it used up the
  // options. The attempt is told by its time, since one that ended at once
  // may never have been rendered as pending.
  const offering = autofill && !signIn.isPending && !signIn.isSuccess;
  useEffect(() => {
    if (!offering) return;
    const stop = offerPasskeysInAutofill(
      (signal) => unwrap(beginPasskeySignIn({ body: {}, signal })),
      (credential) => mutate({ credential }),
    );
    stopOffering.current = stop;
    return stop;
  }, [offering, submittedAt, mutate]);

  const { error } = signIn;
  const told =
    error instanceof ApiError ||
    (error instanceof PasskeyPromptError && error.reason !== "dismissed");
  return {
    start: useCallback((email) => mutate({ email }), [mutate]),
    pending: signIn.isPending,
    error: told ? error : undefined,
    reset: signIn.reset,
  };
}
