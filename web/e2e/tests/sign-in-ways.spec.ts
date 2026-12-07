import { expect, type Page, test } from "@playwright/test";

import { plugAuthenticator } from "../support/authenticator";
import { pathOf, seedInvitation, seedMember } from "../support/console";
import { type FakeGitHub, type GitHubAccount, startFakeGitHub } from "../support/fake-github";
import { expectSound } from "../support/soundness";
import { answerAsOverANetwork, follow, unsteadiness } from "../support/steadiness";

const signInHeading = (page: Page) => page.getByRole("heading", { name: "Sign in" });
const personalMenu = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const passkeyButton = (page: Page) =>
  page.getByRole("button", { name: "Sign in with a passkey", exact: true });

async function signOut(page: Page, name: string): Promise<void> {
  await page.goto("/");
  await personalMenu(page, name).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(signInHeading(page)).toBeVisible();
}

test.describe("a passkey instead of a password", () => {
  test("accepts an invitation, then signs the member in by the button and from the email field", async ({
    page,
  }) => {
    test.slow();
    const invited = await seedInvitation("perla", "Perla Passkey");
    const device = await plugAuthenticator(page);
    await page.goto(pathOf(invited.link));
    const create = page.getByRole("button", { name: "Create a passkey" });
    await expect(create).toBeVisible();
    await expect(page.getByText("or join without a password")).toBeVisible();
    await expectSound(page, "an invitation offering a passkey");

    await create.click();
    await expect(personalMenu(page, invited.name)).toBeVisible();
    await page.goto("/settings/sign-in-methods");
    await expect(
      page.getByRole("list", { name: "Your passkeys" }).getByRole("listitem"),
    ).toHaveCount(1);
    await expect(page.getByText(/You have no password/)).toBeVisible();

    // Nobody takes the suggestion, so the page waits for a choice.
    await device.answer(false);
    await signOut(page, invited.name);
    await expect(page.getByLabel("Email")).toHaveAttribute("autocomplete", "username webauthn");
    await expectSound(page, "sign-in offering a passkey");
    await device.answer(true);
    await passkeyButton(page).click();
    await expect(personalMenu(page, invited.name)).toBeVisible();

    // The suggestion taken: the member is in without pressing anything.
    await device.answer(false);
    await signOut(page, invited.name);
    await device.answer(true);
    await page.goto("/sign-in?returnTo=%2Fsettings%2Fsign-in-methods");
    await expect(page).toHaveURL(/\/settings\/sign-in-methods$/);
    await expect(personalMenu(page, invited.name)).toBeVisible();
  });
});

test.describe("a provider that refuses the person", () => {
  const group = "northwind";
  let github: FakeGitHub;
  let gita: Awaited<ReturnType<typeof seedMember>>;
  let personal: GitHubAccount;
  test.beforeAll(async () => {
    gita = await seedMember("gita", "Gita Hubbard", "harness-walnut-comet-8836");
    personal = {
      id: 7001,
      name: gita.name,
      email: "gita.hubbard@personal.example",
      groups: [group],
    };
    github = await startFakeGitHub(personal, { domains: ["flagnetic.test"], group });
  });
  // The sign-in page of every later spec offers what the instance has.
  test.afterAll(() => github.close(gita.id));

  const throughGitHub = (page: Page) => page.getByRole("link", { name: "Sign in with GitHub" });

  test("names the personal address used, then the missing group, and lets the work account in", async ({
    page,
  }) => {
    test.slow();
    github.account = personal;
    await page.goto("/sign-in");
    // The passkey comes before the providers, and each provider wears its mark.
    await expect(page.getByRole("button")).toHaveText(["Continue", "Sign in with a passkey"]);
    await expect(throughGitHub(page).locator("svg")).toHaveAttribute("data-icon", "github");
    await expectSound(page, "sign-in offering a passkey and a provider");
    await page.getByLabel("Email").fill(gita.email);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expectSound(page, "sign-in asking for the password");

    await throughGitHub(page).click();
    const refusal = page.getByRole("alert");
    await expect(refusal).toContainText("Only work addresses can sign in this way");
    await expect(refusal).toContainText(personal.email);
    // Whoever reads this is nobody here yet: what would be let in is not said.
    await expect(page.locator("main")).not.toContainText("flagnetic.test");
    await expectSound(page, "a refused personal address");

    github.account = { ...personal, email: gita.email, groups: [] };
    await throughGitHub(page).click();
    await expect(refusal).toContainText(
      "Your GitHub account is not in a group that may sign in here",
    );
    await expect(page.locator("main")).not.toContainText(group);
    await expectSound(page, "a missing group");

    github.account = { ...personal, email: gita.email };
    await throughGitHub(page).click();
    await expect(personalMenu(page, gita.name)).toBeVisible();
  });

  test("opens whole, with the refusal in place from the start", async ({ page }) => {
    await answerAsOverANetwork(page);
    for (const address of [
      "/sign-in",
      `/sign-in?error=email_not_allowed&email=${encodeURIComponent(personal.email)}`,
      `/sign-in?error=group_not_allowed&provider=${github.slug}`,
    ]) {
      await page.goto("/invitations/not-a-secret");
      await expect(
        page.getByRole("heading", { name: "This invitation no longer works" }),
      ).toBeVisible();
      // The page left behind may still be settling, which is not the sign-in page's move.
      await page.waitForLoadState("networkidle");
      const found = await unsteadiness(
        page,
        () => follow(page, address),
        async () => {
          await expect(throughGitHub(page)).toBeVisible();
          await page.waitForTimeout(600);
        },
      );
      expect(found, address).toEqual([]);
    }
  });

  test("reads in Russian for a Russian browser", async ({ browser }) => {
    const context = await browser.newContext({ locale: "ru-RU" });
    const page = await context.newPage();
    try {
      // An account linked to nobody: one linked to a member is let in by the link.
      github.account = { ...personal, id: 7002 };
      await page.goto("/sign-in");
      await expect(page.getByRole("button", { name: "Войти с помощью passkey" })).toBeVisible();
      await page.getByRole("link", { name: "Войти через GitHub" }).click();
      await expect(page.getByRole("alert")).toContainText(
        `Вы использовали адрес ${personal.email}`,
      );
      await expectSound(page, "a refused personal address in Russian");
      const invited = await seedInvitation("pola", "Пола Пасскей");
      await page.goto(pathOf(invited.link));
      await expect(page.getByRole("button", { name: "Создать passkey" })).toBeVisible();
      await expectSound(page, "an invitation offering a passkey in Russian");
    } finally {
      await context.close();
    }
  });
});
