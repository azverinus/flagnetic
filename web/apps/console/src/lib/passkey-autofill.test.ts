import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestOptions, stubAuthenticator } from "@/test/passkeys";

import { announcePasskeyOptions, offerPasskeysInAutofill } from "./passkey-autofill";

/** Every channel there is, delivering at once to the others of its name, as a browser's tabs hear each other. */
class Channel {
  static all = new Set<Channel>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    Channel.all.add(this);
  }
  postMessage(data: unknown) {
    for (const other of Channel.all) {
      if (other !== this && other.name === this.name) other.onmessage?.({ data });
    }
  }
  close() {
    Channel.all.delete(this);
  }
}

const settled = () => vi.advanceTimersByTimeAsync(0);
const comeBack = async () => {
  window.dispatchEvent(new Event("focus"));
  await settled();
};

let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  Channel.all.clear();
  vi.stubGlobal("BroadcastChannel", Channel);
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function offer(begin = vi.fn(async (_: AbortSignal) => requestOptions)) {
  const onChosen = vi.fn();
  stop = offerPasskeysInAutofill(begin, onChosen);
  await settled();
  return { begin, onChosen };
}

describe("offering passkeys among the suggestions of a field", () => {
  it("hands over the passkey the person chooses", async () => {
    const device = stubAuthenticator({ autofill: true });
    const { begin, onChosen } = await offer();
    expect(device.suggests()).toBe(true);
    expect(onChosen).not.toHaveBeenCalled();

    device.choose();
    await settled();

    expect(onChosen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "AQID" }));
    expect(begin).toHaveBeenCalledOnce();
  });

  it("asks the server for nothing in a browser that suggests none", async () => {
    stubAuthenticator();
    const { begin } = await offer();

    expect(begin).not.toHaveBeenCalled();
  });

  it("stops when told to", async () => {
    const device = stubAuthenticator({ autofill: true });
    const { begin } = await offer();

    stop?.();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await comeBack();

    expect(device.suggests()).toBe(false);
    expect(begin).toHaveBeenCalledOnce();
  });

  it("renews the options before the server forgets them", async () => {
    const device = stubAuthenticator({ autofill: true });
    const { begin } = await offer();

    await vi.advanceTimersByTimeAsync(4 * 60_000);

    expect(begin).toHaveBeenCalledTimes(2);
    expect(device.suggests()).toBe(true);
  });

  it("renews those another tab made void once the person comes back, and not before", async () => {
    stubAuthenticator({ autofill: true });
    const { begin } = await offer();
    await comeBack();
    expect(begin).toHaveBeenCalledOnce();

    announcePasskeyOptions();
    await settled();
    expect(begin).toHaveBeenCalledOnce();

    await comeBack();
    expect(begin).toHaveBeenCalledTimes(2);
  });

  it("offers them again after the person closed the device's window", async () => {
    const device = stubAuthenticator({ autofill: true });
    const { begin, onChosen } = await offer();

    await vi.advanceTimersByTimeAsync(3_000);
    device.close();
    await settled();

    expect(begin).toHaveBeenCalledTimes(2);
    expect(onChosen).not.toHaveBeenCalled();
  });

  it("does not ask without end in a browser that refuses at once", async () => {
    const device = stubAuthenticator({ autofill: true });
    device.get.mockRejectedValue(new DOMException("no", "NotAllowedError"));
    const { begin } = await offer();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(begin).toHaveBeenCalledOnce();

    await comeBack();
    expect(begin).toHaveBeenCalledTimes(2);
  });

  it("is silent when the server gives no options, and asks again once the person comes back", async () => {
    const device = stubAuthenticator({ autofill: true });
    const begin = vi.fn(async (_: AbortSignal): Promise<typeof requestOptions> => {
      throw new Error("offline");
    });
    const { onChosen } = await offer(begin);
    expect(device.suggests()).toBe(false);

    begin.mockResolvedValue(requestOptions);
    await comeBack();

    expect(device.suggests()).toBe(true);
    expect(onChosen).not.toHaveBeenCalled();
  });
});
