import type { Passkey } from "@flagnetic/api";
import { vi } from "vitest";

/** A passkey as the management API answers it: synced, added and used on given days. */
export function passkey(id: string, name: string, extra: Partial<Passkey> = {}): Passkey {
  return {
    id,
    name,
    created_at: "2026-10-12T09:00:00Z",
    last_used_at: null,
    backed_up: true,
    device_bound: false,
    ...extra,
  };
}

/** The options the fake server answers a creation and a request with; only a browser reads more. */
export const creationOptions = {
  rp: { id: "flags.example.com", name: "Flagnetic" },
  user: { id: "AQID", name: "ada", displayName: "Ada" },
  challenge: "AQID",
  pubKeyCredParams: [],
};
export const requestOptions = { rpId: "flags.example.com", challenge: "AQID" };

const buffer = new Uint8Array([1, 2, 3]).buffer;
const credential = {
  id: "AQID",
  rawId: buffer,
  type: "public-key",
  authenticatorAttachment: null,
  getClientExtensionResults: () => ({}),
};

/**
 * A browser whose device creates and gives passkeys at once; jsdom has
 * none. A test makes one of the two fail with `mockRejectedValueOnce`. With
 * `autofill` the browser also suggests passkeys in a field: `choose` is the
 * person choosing one, and until then the request waits.
 */
export function stubAuthenticator({ autofill = false }: { autofill?: boolean } = {}) {
  const create = vi.fn(async () => ({
    ...credential,
    response: { clientDataJSON: buffer, attestationObject: buffer, getTransports: () => [] },
  }));
  const assertion = {
    ...credential,
    response: {
      clientDataJSON: buffer,
      authenticatorData: buffer,
      signature: buffer,
      userHandle: null,
    },
  };
  // The one request a browser suggests passkeys for, if any waits.
  let waiting: { choose: () => void; close: () => void } | undefined;
  const get = vi.fn(async (options?: CredentialRequestOptions) => {
    if (options?.mediation !== "conditional") return assertion;
    return new Promise<typeof assertion>((resolve, reject) => {
      const own = {
        choose: () => resolve(assertion),
        close: () => reject(new DOMException("closed", "NotAllowedError")),
      };
      waiting = own;
      options.signal?.addEventListener("abort", () => {
        if (waiting === own) waiting = undefined;
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  });
  vi.stubGlobal(
    "PublicKeyCredential",
    autofill ? { isConditionalMediationAvailable: async () => true } : class {},
  );
  Object.defineProperty(navigator, "credentials", { configurable: true, value: { create, get } });
  return {
    create,
    get,
    suggests: () => waiting !== undefined,
    choose: () => waiting?.choose(),
    /** The person closes the device's window after choosing. */
    close: () => waiting?.close(),
  };
}
