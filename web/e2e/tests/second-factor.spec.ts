import {
  type AuthSettings,
  issuePasswordReset,
  switchExperimentalFeature,
  updateMember,
} from "@flagnetic/api";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { type Authenticator, plugAuthenticator } from "../support/authenticator";
import {
  type Credentials,
  managementClient,
  must,
  pathOf,
  seedInvitation,
  seedMember,
  signIn,
  submitSignIn,
} from "../support/console";
import { advanceClock } from "../support/instance";
import { expectSound } from "../support/soundness";
import { answerAsOverANetwork, unsteadiness } from "../support/steadiness";

type Member = Credentials & { id: string; name: string };

const password = "harness-juniper-compass-4417";
const newPassword = "harness-saffron-glacier-9920";

const inRussian = { email: "Почта", password: "Пароль", submit: "Войти", next: "Продолжить" };

const confirming = (page: Page) =>
  page.getByRole("heading", { name: "Confirm with your passkey", exact: true });
const enrolling = (page: Page) =>
  page.getByRole("heading", { name: "Add a passkey to continue", exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const cancelled = (page: Page) =>
  page.getByRole("status").filter({ hasText: "That sign-in was cancelled" });

/**
 * Signs a member in and gives them a passkey on a device of the page's. The
 * device then answers only when told to, or it would take the sign-in page's
 * suggestion before the password is typed.
 */
async function givePasskey(page: Page, member: Member): Promise<Authenticator> {
  const device = await plugAuthenticator(page);
  await signIn(page, member);
  await page.goto("/settings/sign-in-methods");
  await button(page, "Add a passkey").click();
  const dialog = page.getByRole("dialog", { name: "Add a passkey", exact: true });
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("list", { name: "Your passkeys" }).getByRole("listitem")).toHaveCount(
    1,
  );
  await device.answer(false);
  return device;
}

/** The console is open as the member, whose session names the password and the passkey. */
async function expectSignedInWithBoth(page: Page, member: { name: string }): Promise<void> {
  await expect(button(page, member.name)).toBeVisible();
  await page.goto("/settings/sessions");
  await expect(
    page
      .getByRole("row", { name: /This device/ })
      .getByRole("cell", { name: "Password and passkey", exact: true }),
  ).toBeVisible();
}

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

test.describe("a password of a member who holds a passkey", () => {
  test.describe.configure({ timeout: 60_000 });
  test.afterEach(() => advanceClock("0s"));

  test("signs in once the passkey confirms it, or goes back for another way", async ({ page }) => {
    const sena = await seedMember("sena", "Sena Second", password);
    const device = await givePasskey(page, sena);
    await page.context().clearCookies();

    await submitSignIn(page, sena);
    await expect(confirming(page)).toBeVisible();
    await expect(button(page, "Confirm with your passkey")).toBeFocused();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expectSound(page, "confirming a password with a passkey");
    // The password alone opened nothing.
    expect((await page.request.get("/api/v1/me")).status()).toBe(401);

    await button(page, "Use another way to sign in").click();
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveValue("");
    await expect(cancelled(page)).toHaveCount(0);

    await submitSignIn(page, sena);
    await expect(confirming(page)).toBeVisible();
    // The device does not recognise whoever holds it, then does.
    await device.answer(true);
    await device.recognise(false);
    await button(page, "Confirm with your passkey").click();
    await expect(page.getByRole("alert")).toContainText("The passkey was not confirmed.");
    await expectSound(page, "a passkey that was not confirmed");
    await device.recognise(true);
    await button(page, "Try again").click();
    await expectSignedInWithBoth(page, sena);
    await expectSound(page, "the sessions of a member with a second factor");
  });

  test("starts over, whole and with the reason, when the passkey comes too late", async ({
    page,
  }) => {
    const lars = await seedMember("lars", "Lars Late", password);
    const device = await givePasskey(page, lars);
    await page.context().clearCookies();
    await submitSignIn(page, lars);
    await expect(confirming(page)).toBeVisible();

    advanceClock("6m");
    await answerAsOverANetwork(page);
    const found = await unsteadiness(
      page,
      () => button(page, "Confirm with your passkey").click(),
      async () => {
        await expect(cancelled(page)).toBeVisible();
        await page.waitForTimeout(600);
      },
    );
    expect(found).toEqual([]);
    await expect(page.getByLabel("Email")).toBeVisible();
    await expectSound(page, "sign-in after a cancelled one");
    await device.remove();
  });

  test("starts over when passkeys are switched off meanwhile, and the password is then enough", async ({
    page,
  }) => {
    const odil = await seedMember("odil", "Odil Off", password);
    const device = await givePasskey(page, odil);
    await page.context().clearCookies();
    await submitSignIn(page, odil);
    await expect(confirming(page)).toBeVisible();
    // Every later spec finds passkeys on.
    try {
      await switchPasskeys(false);
      await button(page, "Confirm with your passkey").click();
      await expect(cancelled(page)).toBeVisible();
      // The ways in are those there are now.
      await expect(button(page, "Sign in with a passkey")).toHaveCount(0);
      await signIn(page, odil);
      await expect(button(page, odil.name)).toBeVisible();
    } finally {
      await switchPasskeys(true);
    }
    await device.remove();
  });

  test("is still to be confirmed after a password reset", async ({ page }) => {
    const rosa = await seedMember("rosa", "Rosa Reset", password);
    const device = await givePasskey(page, rosa);
    await page.context().clearCookies();
    const issued = must(
      "issuing a password reset",
      await issuePasswordReset({ client: managementClient(), path: { member: rosa.id } }),
    );

    await page.goto(pathOf(issued.url));
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirm the new password").fill(newPassword);
    await button(page, "Set password").click();
    await expect(confirming(page)).toBeVisible();
    await expect(page.getByText(/Your new password is set/)).toBeVisible();
    await expectSound(page, "confirming a password reset with a passkey");
    expect((await page.request.get("/api/v1/me")).status()).toBe(401);

    await device.answer(true);
    await button(page, "Confirm with your passkey").click();
    await expectSignedInWithBoth(page, rosa);
  });

  test("starts over on the sign-in page when the passkey comes too late after a reset", async ({
    page,
  }) => {
    const rhea = await seedMember("rhea", "Rhea Reset", password);
    const device = await givePasskey(page, rhea);
    await page.context().clearCookies();
    const issued = must(
      "issuing a password reset",
      await issuePasswordReset({ client: managementClient(), path: { member: rhea.id } }),
    );
    await page.goto(pathOf(issued.url));
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirm the new password").fill(newPassword);
    await button(page, "Set password").click();
    await expect(confirming(page)).toBeVisible();

    advanceClock("6m");
    await button(page, "Confirm with your passkey").click();
    await expect(cancelled(page)).toBeVisible();
    await expect(page).toHaveURL(/\/sign-in\?error=sign_in_expired$/);
    // The link is used up, and the password it set is the one asked for now.
    await submitSignIn(page, { ...rhea, password: newPassword });
    await expect(confirming(page)).toBeVisible();
    await device.remove();
  });

  test("reads in Russian for a Russian browser", async ({ page, browser }) => {
    const rita = await seedMember("rita", "Рита Вторая", password);
    await givePasskey(page, rita);
    const context = await browser.newContext({ locale: "ru-RU" });
    const russian = await context.newPage();
    try {
      await submitSignIn(russian, rita, inRussian);
      await expect(
        russian.getByRole("heading", { name: "Подтвердите вход с помощью passkey" }),
      ).toBeVisible();
      await expect(button(russian, "Подтвердить с помощью passkey")).toBeFocused();
      await expectSound(russian, "confirming a password with a passkey in Russian");
    } finally {
      await context.close();
    }
  });
});

test.describe("an instance that requires a passkey with the password", () => {
  test.describe.configure({ mode: "serial", timeout: 60_000 });

  // Whoever requires a passkey of everybody must hold one. That is an
  // instance admin of this spec's own: the harness signs the other one in
  // with the password alone, also while the requirement is on.
  let adminContext: BrowserContext;
  let adminPage: Page;
  let boss: Member;
  let enid: Member;
  let zoya: Member;
  let invited: Awaited<ReturnType<typeof seedInvitation>>;

  async function requirePasskeys(required: AuthSettings["passkey_required"]): Promise<void> {
    const settings = (await (
      await adminPage.request.get("/api/v1/instance/auth-settings")
    ).json()) as AuthSettings;
    const saved = await adminPage.request.put("/api/v1/instance/auth-settings", {
      data: { ...settings, passkey_required: required },
    });
    expect(saved.status(), await saved.text()).toBe(200);
  }

  test.beforeAll(async ({ browser }) => {
    boss = await seedMember("boss", "Bo Boss", password);
    enid = await seedMember("enid", "Enid Enrols", password);
    zoya = await seedMember("zoya", "Зоя Первая", password);
    invited = await seedInvitation("ivo", "Ivo Invited");
    must(
      "making the instance admin",
      await updateMember({
        client: managementClient(),
        path: { member: boss.id },
        body: { instance_admin: true },
      }),
    );
    adminContext = await browser.newContext();
    adminPage = await adminContext.newPage();
    await givePasskey(adminPage, boss);
    await requirePasskeys("everyone");
  });
  test.afterAll(async () => {
    await requirePasskeys("off");
    await adminContext.close();
    must(
      "demoting the instance admin",
      await updateMember({
        client: managementClient(),
        path: { member: boss.id },
        body: { instance_admin: false },
      }),
    );
  });

  test("has a member without one add it after the password, and lets them in", async ({ page }) => {
    const device = await plugAuthenticator(page);
    await submitSignIn(page, enid);
    await expect(enrolling(page)).toBeVisible();
    await expect(button(page, "Add a passkey")).toBeFocused();
    await expectSound(page, "adding the passkey a sign-in requires");

    await button(page, "Add a passkey").click();
    await expectSignedInWithBoth(page, enid);
    await page.goto("/settings/sign-in-methods");
    await expect(
      page.getByRole("list", { name: "Your passkeys" }).getByRole("listitem"),
    ).toHaveCount(1);

    // From now on that passkey confirms the password.
    await device.answer(false);
    await page.context().clearCookies();
    await submitSignIn(page, enid);
    await expect(confirming(page)).toBeVisible();
  });

  test("asks for the first one in Russian in a Russian browser", async ({ browser }) => {
    const context = await browser.newContext({ locale: "ru-RU" });
    const russian = await context.newPage();
    try {
      await submitSignIn(russian, zoya, inRussian);
      await expect(
        russian.getByRole("heading", { name: "Чтобы продолжить, добавьте passkey" }),
      ).toBeVisible();
      await expectSound(russian, "adding the passkey a sign-in requires in Russian");
    } finally {
      await context.close();
    }
  });

  test("has an invited person add one to finish joining with a password", async ({ page }) => {
    await plugAuthenticator(page);
    await page.goto(pathOf(invited.link));
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByLabel("Confirm the password").fill(password);
    await button(page, "Accept invitation").click();
    await expect(enrolling(page)).toBeVisible();
    await expect(page.getByText(/add one to finish joining/)).toBeVisible();
    await expectSound(page, "adding the passkey an invitation requires");

    await button(page, "Add a passkey").click();
    await expectSignedInWithBoth(page, invited);
  });
});
