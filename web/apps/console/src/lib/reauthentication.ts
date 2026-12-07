/**
 * Whether this tab left for an auth provider to re-authenticate. A failure
 * there sends the browser to the personal settings with the code alone,
 * the same as a failed linking, so the tab itself remembers which of the
 * two it was. Session storage, since the page is left meanwhile and
 * another tab may be linking.
 */
const key = "flagnetic.reauthenticating";

/** Remembers that the browser is leaving to re-authenticate. */
export function rememberReauthenticating(): void {
  try {
    window.sessionStorage.setItem(key, "true");
  } catch {
    // Blocked storage: a failure then reads as a linking's.
  }
}

/** Whether the browser last left to re-authenticate. */
export function wasReauthenticating(): boolean {
  try {
    return window.sessionStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

/** Forgets it, once the browser is back. */
export function forgetReauthenticating(): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Blocked storage kept nothing.
  }
}

/**
 * What a page about passkeys picks up after a provider confirmed who the
 * member is, as its search parameters. Each opens the dialog the member was
 * in and does nothing by itself, since anybody can write such an address.
 */
export type PasskeyResume = {
  /** Adding a passkey. */
  add_passkey?: boolean;
  /** Removing the passkey with this identifier, or `all` of them. */
  remove_passkey?: string;
};

/** Reads what to resume from a page's search parameters, dropping anything else. */
export function validatePasskeyResume(search: Record<string, unknown>): PasskeyResume {
  if (search.add_passkey === true || search.add_passkey === "true") return { add_passkey: true };
  return typeof search.remove_passkey === "string" &&
    /^[0-9a-z-]{1,64}$/.test(search.remove_passkey)
    ? { remove_passkey: search.remove_passkey }
    : {};
}

/** The address of a page that picks up what the member was doing. */
export function resumeAddress(page: string, resume: PasskeyResume): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(resume)) query.set(name, String(value));
  return `${page}?${query}`;
}
