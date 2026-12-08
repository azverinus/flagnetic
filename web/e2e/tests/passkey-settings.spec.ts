import { type AuthSettings, deactivateMember, updateMember } from "@flagnetic/api";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import { plugAuthenticator } from "../support/authenticator";
import { managementClient, must, seedMember, signIn } from "../support/console";
import { expectSound } from "../support/soundness";
import { answerAsOverANetwork, follow, unsteadiness } from "../support/steadiness";

const screen = "/admin/auth-settings";
const card = (page: Page) => page.getByRole("region", { name: "Passkeys", exact: true });
const requirement = (page: Page, name: RegExp) => card(page).getByRole("radio", { name });
const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true }).click();
const saved = (page: Page) => page.getByText("The auth settings are saved.");

test.describe("the passkeys card of the auth settings", () => {
  test.describe.configure({ mode: "serial", timeout: 90_000 });

  // The instance is shared, and while instance admins must hold a passkey the
  // harness's own cannot sign in. So an instance admin of this spec's own
  // makes every change and undoes it, in a session that outlasts the tests.
  let context: BrowserContext;
  let page: Page;
  let pia: Awaited<ReturnType<typeof seedMember>>;

  async function settings(): Promise<AuthSettings> {
    return (await (
      await page.request.get("/api/v1/instance/auth-settings")
    ).json()) as AuthSettings;
  }

  async function put(path: string, data: object): Promise<void> {
    const answer = await page.request.put(`/api/v1/instance/${path}`, { data });
    expect(answer.status(), await answer.text()).toBe(200);
  }

  const switchPasskeys = (enabled: boolean) => put("experimental-features/passkeys", { enabled });

  test.beforeAll(async ({ browser }) => {
    pia = await seedMember("pia", "Pia Policy", "harness-walnut-meadow-3306");
    must(
      "making Pia an instance admin",
      await updateMember({
        client: managementClient(),
        path: { member: pia.id },
        body: { instance_admin: true },
      }),
    );
    context = await browser.newContext();
    page = await context.newPage();
    await signIn(page, pia);
  });
  test.afterAll(async () => {
    await switchPasskeys(true);
    await put("auth-settings", { ...(await settings()), passkey_required: "off" });
    await context.close();
    must(
      "deactivating Pia",
      await deactivateMember({ client: managementClient(), path: { member: pia.id } }),
    );
  });

  test("requires a passkey of instance admins only once the one who asks holds one", async () => {
    await page.goto(screen);
    await expect(card(page).getByText("Experimental", { exact: true })).toBeVisible();
    await expect(card(page).getByRole("switch", { name: "Passkey sign-in" })).toBeChecked();
    await expect(requirement(page, /^Off/)).toBeChecked();
    await expectSound(page, "the auth settings with passkeys");

    // On a phone Save is a screen below the card.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 600 });
    await requirement(page, /^Instance admins/).check();
    await save(page);
    const refusal = card(page).getByRole("alert");
    await expect(refusal).toContainText("Not saved: you hold no passkey yourself");
    await expect(refusal).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(desktop);
    expect((await settings()).passkey_required).toBe("off");
    await expectSound(page, "a passkey requirement refused");

    const opened = context.waitForEvent("page");
    await refusal.getByRole("link", { name: "Add a passkey" }).click();
    const beside = await opened;
    await plugAuthenticator(beside);
    await beside.getByRole("button", { name: "Add a passkey", exact: true }).click();
    const adding = beside.getByRole("dialog", { name: "Add a passkey", exact: true });
    await adding.getByRole("button", { name: "Continue" }).click();
    await expect(
      beside.getByRole("list", { name: "Your passkeys" }).getByRole("listitem"),
    ).toHaveCount(1);
    await beside.close();

    // What was chosen is still there, to be saved again.
    await expect(requirement(page, /^Instance admins/)).toBeChecked();
    await save(page);
    await expect(saved(page)).toBeVisible();
    await expect(refusal).toHaveCount(0);
    expect((await settings()).passkey_required).toBe("instance_admins");
  });

  test("is absent while passkeys are off, and saving then leaves its settings alone", async () => {
    await switchPasskeys(false);
    await page.goto(screen);
    const length = page.getByLabel("Password minimum length");
    await expect(length).toHaveValue("12");
    await expect(page.getByText(/passkey/i)).toHaveCount(0);
    await expectSound(page, "the auth settings without passkeys");

    await length.fill("13");
    await save(page);
    await expect(saved(page)).toBeVisible();
    expect(await settings()).toMatchObject({
      password_min_length: 13,
      passkey_sign_in_enabled: true,
      passkey_required: "instance_admins",
    });

    await switchPasskeys(true);
    await page.goto("/admin/members");
    await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeVisible();
    await answerAsOverANetwork(page);
    const found = await unsteadiness(
      page,
      async () => {
        await follow(page, screen);
        await expect(card(page)).toBeVisible();
      },
      () => page.waitForTimeout(600),
    );
    expect(found).toEqual([]);
    await expect(requirement(page, /^Instance admins/)).toBeChecked();
    await requirement(page, /^Off/).check();
    await length.fill("12");
    await save(page);
    await expect(saved(page)).toBeVisible();
    expect(await settings()).toMatchObject({ password_min_length: 12, passkey_required: "off" });
  });

  test("reads in Russian, with the refusal and without an address for passkeys", async ({
    browser,
  }) => {
    const russian = await browser.newContext({ locale: "ru-RU" });
    const page = await russian.newPage();
    try {
      // The harness's instance admin holds no passkey.
      await signIn(page, undefined, {
        email: "Почта",
        password: "Пароль",
        submit: "Войти",
        next: "Продолжить",
      });
      await page.goto(screen);
      await expect(card(page).getByText("Экспериментально", { exact: true })).toBeVisible();
      await requirement(page, /^Администраторы инстанса/).check();
      await page.getByRole("button", { name: "Сохранить", exact: true }).click();
      await expect(card(page).getByRole("alert")).toContainText("у вас самих нет passkey");
      await expectSound(page, "a passkey requirement refused in Russian");
      await requirement(page, /^Не требовать/).check();

      // The instance of the suite has an address, and is not restarted without one.
      await page.route("**/api/v1/me/passkeys", (route) =>
        route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "about:blank",
            title: "Conflict",
            status: 409,
            code: "passkeys_unavailable",
          }),
        }),
      );
      await page.goto(screen);
      await expect(
        card(page).getByRole("region", { name: "Passkeys недоступны", exact: true }),
      ).toBeVisible();
      await expect(card(page).getByRole("switch", { name: "Вход по passkey" })).toBeDisabled();
      await expectSound(page, "the auth settings without an address for passkeys, in Russian");
    } finally {
      await russian.close();
    }
  });
});
