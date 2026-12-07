import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { ApiError } from "./errors";
import { problemMessage, retryWait } from "./problem-messages";
import { ssoErrorMessage } from "./sso-errors";

/**
 * A refusal of sign-in, in the words of the way in that was tried: the
 * password, a passkey alone, or the passkey that confirms a password. The
 * address throttle refuses only sign-ins, so here it can say whose attempts
 * were too many; elsewhere the same code reads as too many requests.
 */
export function signInRefusalMessage(
  i18n: I18n,
  refusal: ApiError,
  by: "password" | "passkey" | "second_factor",
  provider?: string,
): string {
  switch (refusal.code) {
    case "rate_limited": {
      const retry = retryWait(i18n, refusal);
      return retry
        ? i18n._(msg`Too many sign-in attempts from your network. Try again in ${retry}.`)
        : i18n._(msg`Too many sign-in attempts from your network. Try again later.`);
    }
    case "sso_required":
      // The provider to use is offered as a way in below.
      if (by === "passkey" || provider) return ssoErrorMessage(i18n, "sso_required", provider);
      break;
    case "invalid_credentials":
      // The server does not say which: the passkey is unknown to it, or the
      // answer came too late.
      if (by !== "password") {
        return i18n._(
          msg`That passkey was not accepted. It may have been removed from your account, or this page waited too long. Try again, or sign in another way.`,
        );
      }
      break;
    case "member_deactivated":
      if (by === "passkey") return ssoErrorMessage(i18n, "member_deactivated");
      break;
    case "experimental_feature_disabled":
    case "passkeys_unavailable":
      // With a password the passkey is owed all the same.
      if (by === "second_factor") break;
      return i18n._(
        msg`This instance signs nobody in with a passkey alone. Sign in another way instead.`,
      );
  }
  return problemMessage(i18n, refusal);
}
