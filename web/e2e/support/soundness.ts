import { expect, type Locator, type Page } from "@playwright/test";

import { expectNoSeriousViolations } from "./axe";
import { overlappingControls, sidewaysOverflow } from "./layout";

/** A toast of the step before lies under a dialog's overlay until it leaves, paler as it fades. */
export async function toastsGone(page: Page): Promise<void> {
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
}

/** The dialog or page in front is clean for axe in both themes, and nothing on it overlaps or scrolls sideways. */
export async function expectSound(page: Page, name: string, dialog?: Locator): Promise<void> {
  if (dialog) await expect(dialog).toHaveCSS("pointer-events", "auto");
  await toastsGone(page);
  // The theme follows the system's until the member chooses one.
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveClass(colorScheme === "dark" ? /dark/ : /^(?!.*dark)/);
    // Colours fade from one theme to the other, and halfway they lack contrast.
    await page.evaluate(() =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter((animation) => animation instanceof CSSTransition)
          .map((transition) => transition.finished),
      ),
    );
    await expectNoSeriousViolations(page, `${name} (${colorScheme})`);
  }
  const size = page.viewportSize();
  for (const width of [768, 390]) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 1024 });
    // Until the sidebar has folded away, the page is narrower than it will be.
    await expect
      .poll(() => sidewaysOverflow(page), { message: `${name} at ${width} px` })
      .toBeLessThanOrEqual(0);
    await expect
      .poll(() => overlappingControls(page), { message: `${name} at ${width} px` })
      .toEqual([]);
  }
  if (size) await page.setViewportSize(size);
}
