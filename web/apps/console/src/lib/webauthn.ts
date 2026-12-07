/** WebAuthn's options and answers as the management API writes and reads them: JSON, bytes in base64url. */
type Json = Record<string, unknown>;

/**
 * Why the browser's passkey prompt ended without a passkey:
 *
 * - `dismissed`: the person closed it, or it timed out; a browser does not
 *   say which, nor whether the device held a passkey at all;
 * - `already_held`: the device holds a passkey of this member already;
 * - `wrong_address`: the page is open at an address the instance's passkeys
 *   do not belong to;
 * - `unsupported`: the browser has no passkeys, or not on this page;
 * - `failed`: anything else.
 */
export type PasskeyPromptReason =
  "dismissed" | "already_held" | "wrong_address" | "unsupported" | "failed";

/** The browser's passkey prompt ended without a passkey. */
export class PasskeyPromptError extends Error {
  readonly reason: PasskeyPromptReason;
  /** The host the instance's passkeys belong to, as far as the options named it. */
  readonly host: string;

  constructor(reason: PasskeyPromptReason, host: string, cause?: unknown) {
    super(reason, { cause });
    this.name = "PasskeyPromptError";
    this.reason = reason;
    this.host = host;
  }
}

const reasons: Record<string, PasskeyPromptReason> = {
  NotAllowedError: "dismissed",
  AbortError: "dismissed",
  InvalidStateError: "already_held",
  SecurityError: "wrong_address",
  NotSupportedError: "unsupported",
};

/**
 * Has the person create a passkey with the options of the management API,
 * and returns the browser's answer as the API takes it. Throws a
 * {@link PasskeyPromptError} when none was created. `signal` closes the
 * browser's window when it aborts.
 *
 * The bytes are converted here rather than by the browser's own
 * `parseCreationOptionsFromJSON()` and `toJSON()`, which browsers that
 * have had passkeys for years lack, and which password managers that step
 * in for the browser do not always provide.
 */
export async function createPasskey(
  options: Json,
  { signal }: { signal?: AbortSignal } = {},
): Promise<Json> {
  const { challenge, user, excludeCredentials, ...rest } = options;
  const owner = user as Json;
  const credential = await prompt(hostOf(options.rp as Json | undefined), () =>
    navigator.credentials.create({
      ...(signal ? { signal } : {}),
      publicKey: {
        ...rest,
        challenge: toBytes(challenge),
        user: { ...owner, id: toBytes(owner.id) },
        excludeCredentials: descriptors(excludeCredentials),
      } as PublicKeyCredentialCreationOptions,
    }),
  );
  const response = credential.response as AuthenticatorAttestationResponse;
  return answerOf(credential, {
    clientDataJSON: toBase64url(response.clientDataJSON),
    attestationObject: toBase64url(response.attestationObject),
    transports: response.getTransports?.() ?? [],
  });
}

/**
 * Asks the person for a passkey with the options of the management API,
 * and returns the browser's answer as the API takes it. Throws a
 * {@link PasskeyPromptError} when none was given. `signal` closes the
 * browser's window when it aborts.
 *
 * With `autofill` the browser opens no window: it offers the passkeys among
 * the suggestions of the field whose `autocomplete` ends in `webauthn`, and
 * this waits, until `signal` aborts it, for the person to choose one.
 */
export async function askForPasskey(
  options: Json,
  { autofill = false, signal }: { autofill?: boolean; signal?: AbortSignal } = {},
): Promise<Json> {
  const { challenge, allowCredentials, ...rest } = options;
  const credential = await prompt(hostOf({ id: options.rpId }), () =>
    navigator.credentials.get({
      ...(autofill ? { mediation: "conditional" } : {}),
      ...(signal ? { signal } : {}),
      publicKey: {
        ...rest,
        challenge: toBytes(challenge),
        allowCredentials: descriptors(allowCredentials),
      } as PublicKeyCredentialRequestOptions,
    }),
  );
  const response = credential.response as AuthenticatorAssertionResponse;
  return answerOf(credential, {
    clientDataJSON: toBase64url(response.clientDataJSON),
    authenticatorData: toBase64url(response.authenticatorData),
    signature: toBase64url(response.signature),
    ...(response.userHandle ? { userHandle: toBase64url(response.userHandle) } : {}),
  });
}

/** Whether the browser can offer passkeys among a field's suggestions. */
export async function canAutofillPasskeys(): Promise<boolean> {
  try {
    return (await globalThis.PublicKeyCredential?.isConditionalMediationAvailable?.()) === true;
  } catch {
    return false;
  }
}

async function prompt(
  host: string,
  ask: () => Promise<Credential | null>,
): Promise<PublicKeyCredential> {
  // Absent in a browser without passkeys, and on a page served over plain HTTP.
  if (globalThis.PublicKeyCredential === undefined) {
    throw new PasskeyPromptError("unsupported", host);
  }
  let credential: Credential | null;
  try {
    credential = await ask();
  } catch (error) {
    const name = error instanceof Error || error instanceof DOMException ? error.name : "";
    throw new PasskeyPromptError(reasons[name] ?? "failed", host, error);
  }
  if (credential === null) throw new PasskeyPromptError("dismissed", host);
  return credential as PublicKeyCredential;
}

function answerOf(credential: PublicKeyCredential, response: Json): Json {
  return {
    id: credential.id,
    rawId: toBase64url(credential.rawId),
    type: credential.type,
    ...(credential.authenticatorAttachment
      ? { authenticatorAttachment: credential.authenticatorAttachment }
      : {}),
    clientExtensionResults: credential.getClientExtensionResults(),
    response,
  };
}

function hostOf(relyingParty: Json | undefined): string {
  return typeof relyingParty?.id === "string" ? relyingParty.id : "";
}

function descriptors(list: unknown): PublicKeyCredentialDescriptor[] {
  return ((list as Json[] | undefined) ?? []).map(
    (held) => ({ ...held, id: toBytes(held.id) }) as PublicKeyCredentialDescriptor,
  );
}

function toBytes(base64url: unknown): ArrayBuffer {
  const text = atob(String(base64url).replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(text, (character) => character.charCodeAt(0)).buffer;
}

function toBase64url(buffer: ArrayBuffer): string {
  const text = Array.from(new Uint8Array(buffer), (byte) => String.fromCharCode(byte)).join("");
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
