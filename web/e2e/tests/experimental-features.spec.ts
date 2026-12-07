import {
  deactivateMember,
  listExperimentalFeatures,
  switchExperimentalFeature,
  updateMember,
} from "@flagnetic/api";
import { expect, type Page, test } from "@playwright/test";

import { plugAuthenticator } from "../support/authenticator";
import {
  managementClient,
  must,
  openInstanceScreen,
  pathOf,
  seedInvitation,
  seedMember,
  signIn,
} from "../support/console";
import { advanceClock } from "../support/instance";
import { expectSound, toastsGone } from "../support/soundness";
import { answerAsOverANetwork, follow, unsteadiness } from "../support/steadiness";

const signInMethods = "/settings/sign-in-methods";
const screen = "/admin/experimental-features";
const passkeysCard = (page: Page) => page.getByRole("heading", { name: "Passkeys", level: 2 });
const passkeysSwitch = (page: Page) => page.getByRole("switch", { name: "Passkeys", exact: true });

async function switchPasskeys(enabled: boolean): Promise<void> {
  must(
    `switching passkeys ${enabled ? "on" : "off"}`,
    await switchExperimentalFeature({
      client: managementClient(),
      path: { feature: "passkeys" },
      body: { enabled },
    }),
  );
}

/** Follows an address of the console without a reload, and waits until its page is there. */
async function followToPassword(page: Page, path: string): Promise<void> {
  await follow(page, path);
  await expect(page.getByRole("heading", { name: "Password", level: 2 })).toBeVisible();
}

test.describe("the experimental features", () => {
  // The instance is shared: whatever happens here, passkeys are on and the
  // clock is right for the specs after it.
  test.describe.configure({ mode: "serial", timeout: 90_000 });

  // An instance admin of the spec's own, since one who holds a passkey
  // could not be signed in with the password alone by the other specs.
  let eva: Awaited<ReturnType<typeof seedMember>>;
  test.beforeAll(async () => {
    eva = await seedMember("eva", "Eva Experimental", "harness-cedar-lagoon-5518");
    must(
      "making Eva an instance admin",
      await updateMember({
        client: managementClient(),
        path: { member: eva.id },
        body: { instance_admin: true },
      }),
    );
  });
  test.afterAll(async () => {
    advanceClock("0s");
    await switchPasskeys(true);
    must(
      "deactivating Eva",
      await deactivateMember({ client: managementClient(), path: { member: eva.id } }),
    );
  });

  test("passkeys appear once switched on and go once switched off, without a reload", async ({
    page,
    browser,
  }) => {
    await switchPasskeys(false);
    await plugAuthenticator(page);
    await signIn(page, eva);
    await page.goto(signInMethods);
    await expect(page.getByRole("heading", { name: "Password", level: 2 })).toBeVisible();
    await expect(page.getByText(/passkey/i)).toHaveCount(0);
    await expectSound(page, "the sign-in methods without passkeys");

    await openInstanceScreen(page, "Experimental features");
    await expect(page.getByRole("switch")).toHaveCount(5);
    await expect(passkeysSwitch(page)).not.toBeChecked();
    await passkeysSwitch(page).click();
    await expect(page.getByText("Passkeys are on.")).toBeVisible();
    await expect(passkeysSwitch(page)).toBeChecked();
    await expectSound(page, "the experimental features");

    // That looked at narrow widths last, and the sidebar slides back in.
    await page.waitForTimeout(600);
    await answerAsOverANetwork(page);
    const opened = await unsteadiness(
      page,
      () => followToPassword(page, signInMethods),
      () => page.waitForTimeout(600),
    );
    expect(opened).toEqual([]);
    await expect(passkeysCard(page)).toBeVisible();
    await expect(page.getByText("Experimental", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add a passkey", exact: true }).click();
    const adding = page.getByRole("dialog", { name: "Add a passkey", exact: true });
    await adding.getByLabel("Name").fill("Laptop");
    await adding.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("list", { name: "Your passkeys" })).toContainText("Laptop");

    // A member whom nothing but a passkey signs in.
    const otto = await seedInvitation("otto", "Otto Only");
    const theirs = await browser.newContext();
    const ottoPage = await theirs.newPage();
    await plugAuthenticator(ottoPage);
    await ottoPage.goto(pathOf(otto.link));
    await ottoPage.getByRole("button", { name: "Create a passkey" }).click();
    await expect(ottoPage.getByRole("button", { name: otto.name, exact: true })).toBeVisible();

    // Other specs leave members with passkeys behind, so the server counts.
    const { items } = must(
      "reading the experimental features",
      await listExperimentalFeatures({ client: managementClient() }),
    );
    const { members, members_without_other_way_in: stranded } = items.find(
      ({ feature }) => feature === "passkeys",
    )!;
    expect(members).toBeGreaterThanOrEqual(2);
    expect(stranded).toBeGreaterThanOrEqual(1);

    await toastsGone(page);
    await follow(page, screen);
    await expect(passkeysSwitch(page)).toBeChecked();
    advanceClock("11m");
    const asking = page.getByRole("dialog", { name: "Switch passkeys off", exact: true });
    const asked = await unsteadiness(
      page,
      () => passkeysSwitch(page).click(),
      async () => {
        await expect(asking).toBeVisible();
        await page.waitForTimeout(600);
      },
    );
    expect(asked).toEqual([]);
    await expect(asking).toContainText(`${members} members hold a passkey.`);
    await expect(asking).toContainText(
      stranded === 1
        ? "1 member is left without a way in"
        : `${stranded} members are left without a way in`,
    );
    await expectSound(page, "switching passkeys off", asking);

    // It takes a recent sign-in, and hers is 11 minutes old.
    await asking.getByRole("button", { name: "Switch off" }).click();
    const confirmation = page.getByRole("dialog", { name: "Confirm it is you", exact: true });
    await expect(confirmation).toContainText("a password alone signs members in again");
    await expectSound(page, "confirming before passkeys go off", confirmation);
    await confirmation.getByRole("button", { name: "Confirm with a passkey" }).click();
    await expect(page.getByText("Passkeys are off.")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(passkeysSwitch(page)).not.toBeChecked();

    const closed = await unsteadiness(
      page,
      () => followToPassword(page, signInMethods),
      () => page.waitForTimeout(600),
    );
    expect(closed).toEqual([]);
    await expect(passkeysCard(page)).toHaveCount(0);

    // The member's page says how to let Otto in, and shows no passkeys either.
    await followToPassword(page, `/admin/members/${otto.id}/sign-in-methods`);
    await expect(passkeysCard(page)).toHaveCount(0);
    const advice = page.getByRole("status").filter({ hasText: "has no way to sign in now" });
    await expect(advice.getByRole("button", { name: "Issue a password reset link" })).toBeVisible();
    await toastsGone(page);
    await expectSound(page, "a member without passkeys");

    // His session was opened with the passkey, so it has ended.
    await ottoPage.goto(signInMethods);
    await expect(ottoPage).toHaveURL(/\/sign-in/);
    await theirs.close();
  });

  test("read in Russian for a Russian browser", async ({ browser }) => {
    advanceClock("0s");
    await switchPasskeys(true);
    const context = await browser.newContext({ locale: "ru-RU" });
    const page = await context.newPage();
    try {
      await signIn(page, undefined, {
        email: "Почта",
        password: "Пароль",
        submit: "Войти",
        next: "Продолжить",
      });
      await page.goto(screen);
      await expect(
        page.getByRole("heading", { name: "Экспериментальные функции", level: 1 }),
      ).toBeVisible();
      await expectSound(page, "the experimental features in Russian");
      await passkeysSwitch(page).click();
      const asking = page.getByRole("dialog", { name: "Выключить passkeys", exact: true });
      await expect(asking).toContainText("снова хватит одного пароля");
      await expectSound(page, "switching passkeys off in Russian", asking);
      await asking.getByRole("button", { name: "Отмена" }).click();
      await page.goto(signInMethods);
      await expect(page.getByText("Экспериментально", { exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
