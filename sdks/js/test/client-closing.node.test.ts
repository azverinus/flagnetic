// A browser may stop a closing page's script wherever it is: Firefox ends
// the `pagehide` handler midway, without running a `catch` or a `finally`,
// and then delivers `visibilitychange`. Node's `vm` stops a script the same
// way when its time is up, which no exception thrown by a test could stand
// in for.
import { runInThisContext } from "node:vm";
import { expect, test } from "vitest";
import { createClientWith, type FlagneticClient } from "../src/client/client.js";
import type { PageHandlers } from "../src/client/page.js";
import { MemoryStore, StoreKeys } from "../src/client/storage.js";
import type { ClientStore } from "../src/client/types.js";

const key = "fn_cli_0123456789abcdefghijklmnopqrstuvwxyzABCD";

/** Runs fn and stops it for good once it has run for 100 ms; returns whether it was stopped. */
function stopped(fn: () => void): boolean {
  const global = globalThis as { closingPage?: () => void };
  global.closingPage = fn;
  try {
    runInThisContext("closingPage()", { timeout: 100 });
    return false;
  } catch (e) {
    if ((e as { code?: string }).code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw e;
    return true;
  } finally {
    delete global.closingPage;
  }
}

interface SentEvent {
  readonly from_unit_id: string;
}

// What still runs after the stopped `pagehide` listener: the client's own
// `visibilitychange` listener, or a `pagehide` listener of the application.
const next: Record<"hide" | "flush" | "close", (client: FlagneticClient, hide: () => void) => Promise<void>> = {
  hide: (_client, hide) => {
    hide();
    return Promise.resolve();
  },
  flush: (client) => client.flush(),
  close: (client) => client.close(),
};

test.each([
  ["before", "hide"],
  ["after", "hide"],
  ["before", "flush"],
  ["after", "flush"],
  ["before", "close"],
  ["after", "close"],
] as const)("a hide the browser stops %s any store call or in its beacon leaves the next %s to send each event once", async (when, then) => {
  let points = 0;
  for (let at = 1; ; ) {
    let calls = 0;
    let hiding = false;
    const hang = (): void => {
      for (;;);
    };
    const during = <T>(call: () => T): T => {
      const here = hiding && ++calls === at;
      if (here && when === "before") hang();
      const result = call();
      if (here && when === "after") hang();
      return result;
    };
    const memory = new MemoryStore();
    const store: ClientStore = {
      getItem: (k) => during(() => memory.getItem(k)),
      setItem: (k, v) => { during(() => { memory.setItem(k, v); }); },
      removeItem: (k) => { during(() => { memory.removeItem(k); }); },
    };
    const sent: SentEvent[] = [];
    const take = (body: string): void => { sent.push(...(JSON.parse(body) as { events: SentEvent[] }).events); };
    let page: PageHandlers | undefined;
    const client = createClientWith(
      key,
      "https://flags.example.com",
      { context: { units: { anonymous: "d-1" } }, store, sendSummaries: false, logger: () => undefined },
      {
        fetch: (url, init) => {
          if (!(url as string).endsWith("/events")) return new Promise<Response>(() => undefined);
          take(init?.body as string);
          return Promise.resolve(new Response("{}", { status: 202 }));
        },
        page: {
          visible: () => true,
          listen: (handlers) => {
            page = handlers;
            return () => undefined;
          },
        },
        // Stopped once the browser has the batch: the client runs no code of
        // its own between noting the batch and calling the browser.
        beacon: (_url, body) => {
          take(body);
          return during(() => true);
        },
      },
    );
    client.alias({ fromUnitType: "anonymous", fromUnitId: "d-1", toUnitType: "user", toUnitId: "u-1001" });

    hiding = true;
    const cut = stopped(() => { page?.hidden(); });
    hiding = false;
    // A busy machine can use the time up before the hide reaches the store
    // call: that run says nothing about this point, so it is made again.
    if (cut && calls < at) {
      await client.close();
      continue;
    }
    await next[then](client, () => { page?.hidden(); });

    const where = `stopped ${when} call ${at}: ${JSON.stringify(sent)}`;
    expect(sent.map((e) => e.from_unit_id), where).toStrictEqual(["d-1"]);
    expect(memory.getItem(new StoreKeys(key).events), "nothing is left for the next load to send again").toBeNull();
    await client.close();
    if (!cut) break;
    points++;
    at++;
  }
  expect(points, "the hide was stopped on either side of the beacon").toBeGreaterThan(2);
}, 60_000);
