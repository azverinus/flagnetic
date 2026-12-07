import { ApiError } from "./errors";
import type { SignInSearch } from "./signed-in";

/**
 * What a pending sign-in still owes after the right password: confirming
 * with a passkey the member holds, or registering their first one.
 */
export type OwedPasskey = "second_factor" | "enrol";

/** Where the password was given: signing in, resetting it, or accepting an invitation. */
export type PendingSignInSource = "sign_in" | "reset" | "invitation";

/** The passkey a password is refused a session for, if that is why it is. */
export function owedPasskey(error: unknown): OwedPasskey | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.code === "second_factor_required") return "second_factor";
  if (error.code === "passkey_enrolment_required") return "enrol";
  return undefined;
}

/** What the sign-in page is told when a pending sign-in ended there. */
export type StartOverReason = Pick<SignInSearch, "error" | "provider">;

/**
 * Why a pending sign-in can no longer be finished, as the sign-in page is
 * told it, if the refusal says so. Passkeys switched off meanwhile end it
 * like the time does: the password given again then signs in by itself.
 */
export function startOverReason(error: unknown): StartOverReason | undefined {
  if (!(error instanceof ApiError)) return undefined;
  switch (error.code) {
    case "sign_in_expired":
    case "experimental_feature_disabled":
      return { error: "sign_in_expired" };
    case "local_login_disabled":
      return { error: error.code };
    case "sso_required": {
      const { provider } = error.problem;
      return { error: error.code, ...(typeof provider === "string" ? { provider } : {}) };
    }
  }
  return undefined;
}
