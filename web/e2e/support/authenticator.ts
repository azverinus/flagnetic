import type { CDPSession, Page } from "@playwright/test";

/** A device that keeps passkeys, plugged into a page's browser. */
export type Authenticator = {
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
    remove: async () => {
      await session.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
    },
  };
}
