import { afterEach, describe, expect, it, vi } from "vitest";

import { askForPasskey, canAutofillPasskeys, createPasskey, PasskeyPromptError } from "./webauthn";

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

/** The browser's credentials container, answering as a test says. */
function browser(container: Partial<CredentialsContainer>) {
  vi.stubGlobal("PublicKeyCredential", class {});
  vi.stubGlobal("navigator", { credentials: container });
}

afterEach(() => vi.unstubAllGlobals());

// 0xfb 0xff is "-_8" in base64url and "+/8=" in plain base64.
const creation = {
  rp: { id: "flags.example.com", name: "Flagnetic" },
  user: { id: "AQID", name: "ada@example.com", displayName: "Ada" },
  challenge: "-_8",
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  excludeCredentials: [{ type: "public-key", id: "BAU", transports: ["internal"] }],
};

describe("creating a passkey", () => {
  it("gives the browser the server's options in bytes, and answers what it created in base64url", async () => {
    const create = vi.fn(async (_: CredentialCreationOptions) => ({
      id: "-_8",
      rawId: bytes(0xfb, 0xff),
      type: "public-key",
      authenticatorAttachment: "platform",
      getClientExtensionResults: () => ({}),
      response: {
        clientDataJSON: bytes(1, 2, 3),
        attestationObject: bytes(4, 5),
        getTransports: () => ["internal", "hybrid"],
      },
    }));
    browser({ create: create as unknown as CredentialsContainer["create"] });

    const answer = await createPasskey(creation);

    const asked = create.mock.calls[0]![0].publicKey!;
    expect([...new Uint8Array(asked.challenge as ArrayBuffer)]).toEqual([0xfb, 0xff]);
    expect([...new Uint8Array(asked.user.id as ArrayBuffer)]).toEqual([1, 2, 3]);
    expect([...new Uint8Array(asked.excludeCredentials![0]!.id as ArrayBuffer)]).toEqual([4, 5]);
    expect(asked.rp).toEqual({ id: "flags.example.com", name: "Flagnetic" });
    expect(answer).toEqual({
      id: "-_8",
      rawId: "-_8",
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: "AQID",
        attestationObject: "BAU",
        transports: ["internal", "hybrid"],
      },
    });
  });

  it.each([
    ["NotAllowedError", "dismissed"],
    ["AbortError", "dismissed"],
    ["InvalidStateError", "already_held"],
    ["SecurityError", "wrong_address"],
    ["NotSupportedError", "unsupported"],
    ["UnknownError", "failed"],
  ])("says why the browser's %s created none", async (name, reason) => {
    browser({ create: () => Promise.reject(new DOMException("no", name)) });

    const failure = await createPasskey(creation).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PasskeyPromptError);
    expect(failure).toMatchObject({ reason, host: "flags.example.com" });
  });

  it("says that a browser without passkeys cannot create one", async () => {
    vi.stubGlobal("PublicKeyCredential", undefined);

    await expect(createPasskey(creation)).rejects.toMatchObject({ reason: "unsupported" });
  });
});

describe("asking for a passkey", () => {
  it("answers the browser's signature in base64url", async () => {
    const get = vi.fn(async (_: CredentialRequestOptions) => ({
      id: "BAU",
      rawId: bytes(4, 5),
      type: "public-key",
      authenticatorAttachment: null,
      getClientExtensionResults: () => ({}),
      response: {
        clientDataJSON: bytes(1),
        authenticatorData: bytes(2),
        signature: bytes(3),
        userHandle: null,
      },
    }));
    browser({ get: get as unknown as CredentialsContainer["get"] });

    const answer = await askForPasskey({
      rpId: "flags.example.com",
      challenge: "-_8",
      allowCredentials: [{ type: "public-key", id: "BAU" }],
      userVerification: "required",
    });

    const asked = get.mock.calls[0]![0].publicKey!;
    expect([...new Uint8Array(asked.challenge as ArrayBuffer)]).toEqual([0xfb, 0xff]);
    expect([...new Uint8Array(asked.allowCredentials![0]!.id as ArrayBuffer)]).toEqual([4, 5]);
    expect(asked.userVerification).toBe("required");
    expect(answer).toEqual({
      id: "BAU",
      rawId: "BAU",
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: "AQ", authenticatorData: "Ag", signature: "Aw" },
    });
  });

  it("names the address passkeys belong to when the page is open at another", async () => {
    browser({ get: () => Promise.reject(new DOMException("no", "SecurityError")) });

    await expect(
      askForPasskey({ rpId: "flags.example.com", challenge: "-_8" }),
    ).rejects.toMatchObject({ reason: "wrong_address", host: "flags.example.com" });
  });

  it("waits among a field's suggestions when asked to, until told to stop", async () => {
    const get = vi.fn((_: CredentialRequestOptions) =>
      Promise.reject(new DOMException("", "AbortError")),
    );
    browser({ get: get as unknown as CredentialsContainer["get"] });
    const { signal } = new AbortController();

    const asked = askForPasskey(
      { rpId: "flags.example.com", challenge: "-_8" },
      { autofill: true, signal },
    );

    await expect(asked).rejects.toMatchObject({ reason: "dismissed" });
    expect(get.mock.calls[0]![0]).toMatchObject({ mediation: "conditional", signal });
  });
});

describe("whether the browser suggests passkeys in a field", () => {
  it.each([
    ["one without passkeys", undefined, false],
    ["one that cannot say", class {}, false],
    ["one that cannot", { isConditionalMediationAvailable: async () => false }, false],
    ["one that fails to say", { isConditionalMediationAvailable: () => Promise.reject() }, false],
    ["one that can", { isConditionalMediationAvailable: async () => true }, true],
  ])("is known of %s", async (_, credential, can) => {
    vi.stubGlobal("PublicKeyCredential", credential);

    expect(await canAutofillPasskeys()).toBe(can);
  });
});
