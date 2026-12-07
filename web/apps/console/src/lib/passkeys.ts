import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { deviceOf } from "./device";
import type { PasskeyPromptError } from "./webauthn";

/** The longest name a passkey may have, in characters. */
export const passkeyNameLimit = 64;

/** What a passkey is called until its member names it: the system it was created on. */
export function suggestedPasskeyName(i18n: I18n, userAgent: string): string {
  const { os } = deviceOf(userAgent);
  return os ? i18n._(msg`Passkey on ${os}`) : i18n._(msg`Passkey`);
}

/** Why the browser's prompt ended without a passkey, while creating one or asking for one. */
export function passkeyPromptMessage(
  i18n: I18n,
  error: PasskeyPromptError,
  doing: "creating" | "asking",
): string {
  const { host } = error;
  switch (error.reason) {
    case "dismissed":
      return doing === "creating"
        ? i18n._(
            msg`No passkey was added. The browser's window may have been closed, or waited too long. Try again.`,
          )
        : i18n._(
            msg`The passkey was not confirmed. The browser's window may have been closed, or this device holds none of your passkeys.`,
          );
    case "already_held":
      return i18n._(
        msg`This device holds a passkey of yours already. Keep the new one on another device or security key.`,
      );
    case "wrong_address":
      return i18n._(msg`This instance's passkeys work only at ${host}. Open the console there.`);
    case "unsupported":
      return i18n._(
        msg`This browser cannot use passkeys here. Use a current browser, and open the console over HTTPS.`,
      );
    case "failed":
      return i18n._(
        msg`The browser could not finish this with a passkey. Try again, or use another browser or device.`,
      );
  }
}
