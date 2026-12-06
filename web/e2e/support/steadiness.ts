import type { Page } from "@playwright/test";

/**
 * Whether opening something shows it once: the API answers as slowly as it
 * does over a network, each request after a wait of its own, so a screen
 * that renders before its data is seen filling in and moving.
 */

/** The shortest and the longest an answer takes, in milliseconds. */
const fastest = 40;
const slowest = 160;

/** Makes every answer of the management API take a while, the same one for the same address. */
export async function answerAsOverANetwork(page: Page): Promise<void> {
  await page.route("**/api/v1/**", async (route) => {
    const { pathname, search } = new URL(route.request().url());
    let hash = 0;
    for (const char of pathname + search) hash = (hash * 31 + char.charCodeAt(0)) % 9973;
    await new Promise((done) => setTimeout(done, fastest + (hash % (slowest - fastest))));
    await route.continue().catch(() => undefined);
  });
}

type Watch = { stop: () => string[] };

/**
 * What went wrong on screen while `open` ran and until the page settled:
 * a placeholder shown for something that was about to arrive, and what
 * moved after it was first painted, each once.
 */
export async function unsteadiness(
  page: Page,
  open: () => Promise<void>,
  settled: () => Promise<void>,
): Promise<string[]> {
  await page.evaluate(() => {
    const seen = new Set<string>();
    const describe = (node: Node | null | undefined) => {
      const el = node instanceof Element ? node : node?.parentElement;
      if (!el) return "something gone";
      const text = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
      return `${el.tagName.toLowerCase()} "${text}"`;
    };
    const shifts = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const { sources } = entry as PerformanceEntry & {
          sources: { node: Node | null; previousRect: DOMRect; currentRect: DOMRect }[];
        };
        for (const { node, previousRect: from, currentRect: to } of sources) {
          seen.add(
            `${describe(node)} moved by ${Math.round(to.x - from.x)},${Math.round(to.y - from.y)}`,
          );
        }
      }
    });
    shifts.observe({ type: "layout-shift" });
    let frame = 0;
    const look = () => {
      for (const skeleton of document.querySelectorAll('[data-slot="skeleton"]')) {
        if (skeleton.checkVisibility({ opacityProperty: true })) {
          const place = skeleton.closest("[role=dialog], main, aside, table");
          seen.add(
            `a placeholder in ${place?.getAttribute("role") ?? place?.tagName.toLowerCase()}`,
          );
        }
      }
      frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    (window as unknown as { steadiness: Watch }).steadiness = {
      stop: () => {
        cancelAnimationFrame(frame);
        shifts.disconnect();
        return [...seen];
      },
    };
  });
  await open();
  await settled();
  return page.evaluate(() => (window as unknown as { steadiness: Watch }).steadiness.stop());
}

/** Follows an address inside the console, without loading the page again. */
export async function follow(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => window.history.pushState({}, "", to), path);
}
