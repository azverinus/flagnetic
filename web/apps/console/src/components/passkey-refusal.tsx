import { useLingui } from "@lingui/react/macro";

import { FormRefusal, RefusalNotice } from "@/components/ui/form-page";
import { passkeyPromptMessage } from "@/lib/passkeys";
import { PasskeyPromptError } from "@/lib/webauthn";

/**
 * Why a change that went through the browser's passkey prompt was not
 * made: what happened in the prompt, or the server's refusal.
 */
export function PasskeyRefusal({ error, doing }: { error: unknown; doing: "creating" | "asking" }) {
  const { i18n } = useLingui();
  return error instanceof PasskeyPromptError ? (
    <RefusalNotice>{passkeyPromptMessage(i18n, error, doing)}</RefusalNotice>
  ) : (
    <FormRefusal refusal={error} />
  );
}
