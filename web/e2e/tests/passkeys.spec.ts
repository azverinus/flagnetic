import { expect, type Locator, type Page, test } from "@playwright/test";

import { plugAuthenticator } from "../support/authenticator";
import { expectNoSeriousViolations, useTheme } from "../support/axe";
import { seedMember, signIn } from "../support/console";
import { disableDexProvider, dexUsers, enableDexProvider, signInAtDex } from "../support/dex";
import { advanceClock } from "../support/instance";
import { overlappingControls, sidewaysOverflow } from "../support/layout";
import { answerAsOverANetwork, unsteadiness } from "../support/steadiness";

const signInMethods = "/settings/sign-in-methods";
const myPasskeys = (page: Page) =>
  page.getByRole("list", { name: "Your passkeys" }).getByRole("listitem");
const dialogNamed = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });

/** Presses "Add a passkey", which asks the member to confirm who they are after a stale sign-in. */
const startAdding = (page: Page) =>
  page.getByRole("button", { name: "Add a passkey", exact: true }).click();

/** Names the new passkey in the open dialog and has the browser create it. */
async function nameAndCreate(page: Page, name: string): Promise<void> {
  const dialog = dialogNamed(page, "Add a passkey");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(myPasskeys(page).filter({ hasText: name })).toBeVisible();
}

/** Opens one of the actions in a passkey's menu. */
async function choose(page: Page, passkey: string, action: "Rename" | "Remove"): Promise<void> {
  await myPasskeys(page).filter({ hasText: passkey }).getByRole("button").click();
  await page.getByRole("menuitem", { name: `${action} ${passkey}` }).click();
}

/** A toast of the step before lies under a dialog's overlay until it leaves, paler as it fades. */
async function toastsGone(page: Page): Promise<void> {
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
}

/** The dialog or page in front is clean for axe in both themes, and nothing on it overlaps or scrolls sideways. */
async function expectSound(page: Page, name: string, dialog?: Locator): Promise<void> {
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

test.describe("passkeys", () => {
  // The tests of one member follow each other, and the last hook leaves the
  // shared provider and the shared clock as it found them.
  test.describe.configure({ mode: "serial", timeout: 60_000 });

  let petra: Awaited<ReturnType<typeof seedMember>>;
  test.beforeAll(enableDexProvider);
  test.afterEach(() => advanceClock("0s"));
  test.afterAll(disableDexProvider);

  test("adds one after a stale sign-in, renames it and removes it with itself", async ({
    page,
  }) => {
    const pia = await seedMember("pia", "Pia Passkey", "harness-amber-trellis-6602");
    const laptop = await plugAuthenticator(page);
    await signIn(page, pia);
    await page.goto(signInMethods);
    await expect(page.getByText(/You have no passkey yet/)).toBeVisible();

    // Signed in too long ago: the password confirms it is her, since she
    // holds no passkey, and adding then goes on by itself.
    advanceClock("11m");
    await startAdding(page);
    const confirmation = dialogNamed(page, "Confirm it is you");
    await expect(confirmation.getByRole("button", { name: "Confirm with a passkey" })).toHaveCount(
      0,
    );
    await expectSound(page, "confirming with the password", confirmation);
    await confirmation.getByLabel("Password").fill("not-it-at-all-99");
    await confirmation.getByRole("button", { name: "Confirm" }).click();
    await expect(confirmation.getByLabel("Password")).toHaveAttribute("aria-invalid", "true");
    await confirmation.getByLabel("Password").fill(pia.password);
    await confirmation.getByRole("button", { name: "Confirm" }).click();
    await expect(confirmation).toHaveCount(0);
    await expectSound(page, "naming a passkey", dialogNamed(page, "Add a passkey"));
    await nameAndCreate(page, "Laptop");
    await expect(myPasskeys(page)).toContainText(["On one device only"]);
    await expect(myPasskeys(page)).toContainText(["Never used"]);

    await expectSound(page, "the passkeys");

    await choose(page, "Laptop", "Rename");
    const renaming = dialogNamed(page, "Rename passkey");
    await expectSound(page, "renaming a passkey", renaming);
    await renaming.getByLabel("Name").fill("Work laptop");
    await renaming.getByRole("button", { name: "Save" }).click();
    await expect(myPasskeys(page)).toContainText(["Work laptop"]);

    // The same device keeps one passkey of hers, and the dialog says so.
    await startAdding(page);
    const again = dialogNamed(page, "Add a passkey");
    await again.getByRole("button", { name: "Continue" }).click();
    await expect(again.getByRole("alert")).toContainText("holds a passkey of yours already");
    await again.getByRole("button", { name: "Cancel" }).click();

    // Stale again: now the passkey confirms it, and the password may not.
    advanceClock("22m");
    await choose(page, "Work laptop", "Remove");
    const removal = dialogNamed(page, "Remove “Work laptop”");
    await expectSound(page, "removing a passkey", removal);
    await removal.getByRole("button", { name: "Remove passkey" }).click();
    await expect(confirmation.getByText(/your password alone is not enough/)).toBeVisible();
    await expect(confirmation.getByLabel("Password")).toHaveCount(0);
    await expectSound(page, "confirming with a passkey", confirmation);
    await confirmation.getByRole("button", { name: "Confirm with a passkey" }).click();
    await expect(page.getByText("The passkey is removed.")).toBeVisible();
    await expect(removal).toHaveCount(0);
    await expect(page.getByText(/You have no passkey yet/)).toBeVisible();
    await laptop.remove();
  });

  test("goes on with what a provider's confirmation interrupted, and explains a failed one", async ({
    page,
  }) => {
    petra = await seedMember("petra", dexUsers.petra.name, "harness-walnut-beacon-7751");
    await signIn(page, petra);
    await page.goto(signInMethods);
    await page.getByRole("button", { name: "Link Dex", exact: true }).click();
    await signInAtDex(page, dexUsers.petra);
    await expect(page.getByRole("button", { name: "Unlink Dex" })).toBeVisible();

    // Somebody else's account at the provider confirms nothing.
    advanceClock("11m");
    await startAdding(page);
    await dialogNamed(page, "Confirm it is you")
      .getByRole("link", { name: "Continue with Dex" })
      .click();
    await signInAtDex(page, dexUsers.stranger);
    await expect(page.getByRole("alert")).toContainText("as somebody else");
    await expect(page.getByRole("alert")).toContainText("nothing was changed");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectNoSeriousViolations(page, "a failed confirmation");

    await startAdding(page);
    await dialogNamed(page, "Confirm it is you")
      .getByRole("link", { name: "Continue with Dex" })
      .click();
    await signInAtDex(page, dexUsers.petra);
    // The page opens on the step she was at, and a reload does not.
    await expect(dialogNamed(page, "Add a passkey")).toBeVisible();
    await expect(page).toHaveURL(/\/settings\/sign-in-methods$/);
    await plugAuthenticator(page, { synced: true });
    await nameAndCreate(page, "Phone");
    await expect(myPasskeys(page)).toContainText(["Synced between devices"]);
    await page.reload();
    await expect(myPasskeys(page)).toHaveCount(1);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // While she holds it, her password alone signs her in nowhere.
    await choose(page, "Phone", "Remove");
    await dialogNamed(page, "Remove “Phone”")
      .getByRole("button", { name: "Remove passkey" })
      .click();
    await expect(myPasskeys(page)).toHaveCount(0);
  });

  test("lets an instance admin remove every passkey of a member", async ({ page, browser }) => {
    const paul = await seedMember("paul", "Paul Passkey", "harness-copper-lattice-9043");
    const theirs = await browser.newContext();
    const paulPage = await theirs.newPage();
    await signIn(paulPage, paul);
    await paulPage.goto(signInMethods);
    // One on each of two devices, since a device keeps one.
    for (const name of ["Laptop", "Security key"]) {
      const device = await plugAuthenticator(paulPage);
      await startAdding(paulPage);
      await nameAndCreate(paulPage, name);
      await device.remove();
    }
    await theirs.close();

    await signIn(page);
    await page.goto(`/admin/members/${paul.id}/sign-in-methods`);
    const list = page.getByRole("list", { name: "The passkeys of Paul Passkey" });
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await expectSound(page, "a member's passkeys");

    await list.getByRole("button", { name: "Remove Laptop" }).click();
    const one = dialogNamed(page, "Remove “Laptop”");
    await expectSound(page, "removing a member's passkey", one);
    await one.getByRole("button", { name: "Cancel" }).click();

    await page.getByRole("button", { name: "Remove all" }).click();
    const all = dialogNamed(page, "Remove every passkey of Paul Passkey");
    // He holds a password, so they are not his only way in.
    await expect(all.getByText("This is their only way in")).toHaveCount(0);
    await expectSound(page, "removing every passkey of a member", all);
    await all.getByRole("button", { name: "Remove 2 passkeys" }).click();
    await expect(page.getByText("The passkeys are removed.")).toBeVisible();
    await expect(page.getByText("Paul Passkey holds no passkey.")).toBeVisible();
    await expect(page.getByText("Paul Passkey has no way to sign in now")).toHaveCount(0);
  });

  test("advises a reset link when the passkeys were a member's last way in", async ({
    page,
    browser,
  }) => {
    // Petra drops her password while Dex is a way in; once the provider is
    // disabled, the passkey is all she has. She signed in with the password,
    // since disabling a provider ends the sessions opened through it.
    const theirs = await browser.newContext();
    const petraPage = await theirs.newPage();
    await signIn(petraPage, petra);
    await petraPage.goto(signInMethods);
    await plugAuthenticator(petraPage, { synced: true });
    await startAdding(petraPage);
    await nameAndCreate(petraPage, "Phone");
    await petraPage.getByRole("button", { name: "Remove password" }).click();
    await dialogNamed(petraPage, "Remove your password")
      .getByRole("button", { name: "Remove password" })
      .click();
    await expect(petraPage.getByText(/You have no password/)).toBeVisible();
    await disableDexProvider();

    // Her own last way in stays.
    await choose(petraPage, "Phone", "Remove");
    const own = dialogNamed(petraPage, "Remove “Phone”");
    await own.getByRole("button", { name: "Remove passkey" }).click();
    await expect(own.getByRole("alert")).toContainText("it is your last way in");
    await expectSound(petraPage, "a refused removal", own);
    await theirs.close();

    await signIn(page);
    await page.goto(`/admin/members/${petra.id}/sign-in-methods`);
    await page.getByRole("button", { name: "Remove Phone" }).click();
    const removal = dialogNamed(page, "Remove “Phone”");
    await expect(removal.getByText("This is their only way in")).toBeVisible();
    await expectSound(page, "removing a member's last way in", removal);
    await removal.getByRole("button", { name: "Remove passkey" }).click();
    const advice = page.getByRole("status").filter({ hasText: "has no way to sign in now" });
    await expect(advice).toBeVisible();
    await expectSound(page, "a member with no way in");

    await advice.getByRole("button", { name: "Issue a password reset link" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /Issue/ }).click();
    await expect(
      dialogNamed(page, `A password reset link for ${petra.name}`).getByText(/\/password-reset\//),
    ).toBeVisible();
  });

  for (const theme of ["light", "dark"] as const) {
    test(`is accessible, and opens the confirmation whole, in the ${theme} theme`, async ({
      page,
    }) => {
      await useTheme(page, theme);
      const name = `Pam ${theme}`;
      const pam = await seedMember(`pam-${theme}`, name, "harness-violet-anchor-3390");
      await plugAuthenticator(page);
      await signIn(page, pam);
      await page.goto(signInMethods);
      await startAdding(page);
      await nameAndCreate(page, "Laptop");
      await toastsGone(page);
      await expectNoSeriousViolations(page, `the passkeys (${theme})`);

      await answerAsOverANetwork(page);
      await page.reload();
      await expect(myPasskeys(page)).toHaveCount(1);
      await page.waitForLoadState("networkidle");
      advanceClock("11m");
      const confirmation = dialogNamed(page, "Confirm it is you");
      const found = await unsteadiness(
        page,
        () => startAdding(page),
        async () => {
          await expect(confirmation).toBeVisible();
          await page.waitForTimeout(600);
        },
      );
      expect(found).toEqual([]);
      await expectNoSeriousViolations(page, `confirming it is you (${theme})`);
      advanceClock("0s");

      await page.context().clearCookies();
      await signIn(page);
      await page.goto(`/admin/members/${pam.id}/sign-in-methods`);
      await expect(page.getByRole("button", { name: "Remove Laptop" })).toBeVisible();
      await expectNoSeriousViolations(page, `a member's passkeys (${theme})`);
    });
  }

  test("reads in Russian for a Russian browser", async ({ browser }) => {
    const pasha = await seedMember("pasha", "Паша Пасскей", "harness-birch-harbour-1178");
    const context = await browser.newContext({ locale: "ru-RU" });
    const page = await context.newPage();
    try {
      await plugAuthenticator(page);
      await signIn(page, pasha, {
        email: "Почта",
        password: "Пароль",
        submit: "Войти",
        next: "Продолжить",
      });
      await page.goto(signInMethods);
      advanceClock("11m");
      await page.getByRole("button", { name: "Добавить passkey", exact: true }).click();
      const confirmation = dialogNamed(page, "Подтвердите, что это вы");
      await confirmation.getByLabel("Пароль").fill(pasha.password);
      await confirmation.getByRole("button", { name: "Подтвердить" }).click();
      const adding = dialogNamed(page, "Добавить passkey");
      await adding.getByLabel("Название").fill("Ноутбук");
      await adding.getByRole("button", { name: "Продолжить" }).click();
      const list = page.getByRole("list", { name: "Ваши passkeys" });
      await expect(list.getByRole("listitem")).toContainText(["Только на одном устройстве"]);
      await expectSound(page, "the passkeys in Russian");
    } finally {
      await context.close();
    }
  });
});
