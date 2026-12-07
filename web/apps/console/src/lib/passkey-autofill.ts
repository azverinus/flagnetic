import { askForPasskey, canAutofillPasskeys, PasskeyPromptError } from "./webauthn";

type Json = Record<string, unknown>;

/**
 * How long options are offered before new ones take their place: the server
 * takes an answer for five minutes, and the person needs a moment to give it.
 */
const renewAfter = 4 * 60_000;

/**
 * A prompt that ends sooner than this was not closed by a person, so asking
 * again at once could go on for ever.
 */
const shortestPrompt = 1_000;

const channelName = "flagnetic-passkey-options";

/**
 * Tells the other tabs that this one was given options. They are bound to
 * the browser by one cookie, so those another tab holds are void from now on.
 */
export function announcePasskeyOptions(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(channelName);
  channel.postMessage("begun");
  channel.close();
}

/**
 * Offers the person's passkeys among the suggestions of the email field for
 * as long as the page is open, in a browser that can, and hands over the
 * answer once they choose one. `begin` asks the server for options. They are
 * renewed before they expire, and when the person comes back to a tab whose
 * options another tab made void, as happens when a session ends in several
 * tabs at once: otherwise a good passkey would be refused. Failing to offer
 * is silent, since the person asked for nothing. Returns how to stop.
 */
export function offerPasskeysInAutofill(
  begin: (signal: AbortSignal) => Promise<Json>,
  onChosen: (credential: Json) => void,
): () => void {
  const channel =
    typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(channelName);
  let current = new AbortController();
  let renewal: ReturnType<typeof setTimeout> | undefined;
  // Whether what is offered, if anything, would be refused.
  let stale = false;

  const offer = async () => {
    current.abort();
    clearTimeout(renewal);
    const { signal } = (current = new AbortController());
    stale = false;
    let asked = Infinity;
    try {
      const options = await begin(signal);
      if (signal.aborted) return;
      channel?.postMessage("begun");
      renewal = setTimeout(() => {
        stale = true;
        renewIfStale();
      }, renewAfter);
      asked = Date.now();
      const credential = await askForPasskey(options, { autofill: true, signal });
      if (signal.aborted) return;
      clearTimeout(renewal);
      onChosen(credential);
    } catch (error) {
      if (signal.aborted) return;
      clearTimeout(renewal);
      stale = true;
      const closed = error instanceof PasskeyPromptError && error.reason === "dismissed";
      if (closed && Date.now() - asked >= shortestPrompt) void offer();
    }
  };
  const renewIfStale = () => {
    if (stale && document.visibilityState === "visible") void offer();
  };

  let stopped = false;
  void canAutofillPasskeys().then((can) => {
    if (!can || stopped) return;
    if (channel) channel.onmessage = () => (stale = true);
    document.addEventListener("visibilitychange", renewIfStale);
    window.addEventListener("focus", renewIfStale);
    void offer();
  });
  return () => {
    stopped = true;
    current.abort();
    clearTimeout(renewal);
    channel?.close();
    document.removeEventListener("visibilitychange", renewIfStale);
    window.removeEventListener("focus", renewIfStale);
  };
}
