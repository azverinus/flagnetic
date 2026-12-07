import type { CDPSession, Page } from "@playwright/test";

/** A device that keeps passkeys, plugged into a page's browser. */
export type Authenticator = {
  /**
   * Whether the device answers a page by itself; it does until this says
   * otherwise. One that does also takes the suggestion the sign-in page has
   * the browser make in the email field, as soon as that page opens.
   */
  answer: (byItself: boolean) => Promise<void>;
  /**
   * Whether the device recognises whoever holds it, by their finger, face or
   * PIN; it does until this says otherwise. One that does not gives no passkey.
   */
  recognise: (holder: boolean) => Promise<void>;
  /** Takes the device away, with the passkeys on it. */
  remove: () => Promise<void>;
};

const sessions = new WeakMap<Page, Promise<CDPSession>>();

/**
 * Gives a page a device of its own that creates and uses passkeys without
 * asking anybody: Chromium's virtual authenticator, which verifies its user
 * and touches itself. `synced` is a password manager's, whose passkeys are
 * on every device of the member; without it they never leave the device.
 */
export async function plugAuthenticator(
  page: Page,
  { synced = false }: { synced?: boolean } = {},
): Promise<Authenticator> {
  let opened = sessions.get(page);
  if (!opened) {
    opened = page
      .context()
      .newCDPSession(page)
      .then(async (session) => {
        await session.send("WebAuthn.enable");
        return session;
      });
    sessions.set(page, opened);
  }
  const session = await opened;
  const { authenticatorId } = await session.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      defaultBackupEligibility: synced,
      defaultBackupState: synced,
    },
  });
  return {
    answer: async (byItself) => {
      await session.send("WebAuthn.setAutomaticPresenceSimulation", {
        authenticatorId,
        enabled: byItself,
      });
    },
    recognise: async (holder) => {
      await session.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: holder });
    },
    remove: async () => {
      await session.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
    },
  };
}
