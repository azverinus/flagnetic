import {
  createAuthProvider,
  createProject,
  deleteAuthProvider,
  getAuthProvider,
  listMembers,
  updateAuthProvider,
} from "@flagnetic/api";
import { expect, type Page, test } from "@playwright/test";

import { managementClient, must, signIn } from "../support/console";
import { dexTestedSlug, dexTestersGroup, dexUsers, readDex, signInAtDex } from "../support/dex";
import { guideStep, openStep } from "../support/providers";
import { expectSound } from "../support/soundness";

const { theo } = dexUsers;
const name = "Tested directory";
const stamp = Date.now().toString(36);
const project = { key: `tested-${stamp}`, name: `Tested ${stamp}` };
const providerPage = `/admin/auth-providers/${dexTestedSlug}`;

const outcome = (page: Page) => page.getByRole("region", { name: "Result of the test sign-in" });
/** A value of the result by its term, which is all that names it to Playwright. */
const fact = (page: Page, term: string) =>
  outcome(page)
    .locator("dl > div")
    .filter({ has: page.getByRole("term").getByText(term, { exact: true }) })
    .getByRole("definition");

/** Goes through Dex as Theo, and waits for the provider's page with the result. */
async function comeBackAsTheo(page: Page): Promise<void> {
  await signInAtDex(page, theo);
  await expect(page).toHaveURL(new RegExp(`${providerPage}\\?test=[0-9a-f-]{36}$`));
  await expect(outcome(page)).toBeInViewport();
}

/** Whether anybody holds Theo's address, whom no test may make a member. */
async function theoIsMember(): Promise<boolean> {
  const { items } = must("listing the members", await listMembers({ client: managementClient() }));
  return items.some((member) => member.email === theo.email);
}

test.describe("a test sign-in through Dex", () => {
  // One draft, whose settings change from one test to the next.
  test.describe.configure({ mode: "serial", timeout: 90_000 });

  test.beforeAll(async () => {
    const client = managementClient();
    must("adding the project", await createProject({ client, body: project }));
    const dex = readDex();
    must(
      "adding a draft that is connected to Dex and has no domains",
      await createAuthProvider({
        client,
        body: {
          slug: dexTestedSlug,
          kind: "oidc",
          display_name: name,
          enabled: false,
          auto_provision: true,
          issuer: dex.issuer,
          client_id: dex.clientId,
          client_secret: dex.clientSecret,
          scopes: ["openid", "email", "profile", "groups"],
        },
      }),
    );
  });
  test.afterAll(async () => {
    await deleteAuthProvider({ client: managementClient(), path: { provider: dexTestedSlug } });
  });

  test("runs on a draft that is connected, and says that its domains are missing", async ({
    page,
  }) => {
    await signIn(page);
    await page.goto(providerPage);
    const last = await openStep(page, "Test and enable");
    await expectSound(page, "the last step of a connected draft");
    await last.getByRole("button", { name: "Test sign-in" }).click();
    await comeBackAsTheo(page);

    await expect(
      outcome(page).getByRole("heading", {
        name: "Would be refused: no email domain is set yet",
      }),
    ).toBeVisible();
    await expect(fact(page, "Email")).toHaveText(theo.email);
    await outcome(page).getByRole("button", { name: "step 3" }).click();

    // The result was of the settings before the save, so it goes with it.
    const admission = guideStep(page, "Who may sign in");
    await admission.getByLabel("Email domains").fill("flagnetic.test");
    await admission.getByRole("button", { name: "Save and continue" }).click();
    await expect(page).toHaveURL(new RegExp(`${providerPage}$`));
    await expect(outcome(page)).toHaveCount(0);
  });

  test("tells whom a sign-in would create and with which role, creating nobody", async ({
    page,
  }) => {
    await signIn(page);
    await page.goto(providerPage);
    const access = await openStep(page, "Access");
    await access.getByRole("button", { name: "Add a group" }).click();
    const row = access.getByRole("listitem", { name: "Row 1", exact: true });
    await row.getByRole("textbox").fill(dexTestersGroup);
    await row.getByRole("combobox", { name: "Role" }).click();
    await page.getByRole("option", { name: "Developer", exact: true }).click();
    await row.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: project.name, exact: true }).click();
    await access.getByRole("button", { name: "Save and continue" }).click();

    // Nothing is missing, so the page itself offers the test.
    await page
      .getByRole("region", { name: "Nothing is missing" })
      .getByRole("button", { name: "Test sign-in" })
      .click();
    await comeBackAsTheo(page);

    await expect(
      outcome(page).getByRole("heading", {
        name: `Would create the member ${theo.name} (${theo.email})`,
      }),
    ).toBeVisible();
    await expect(outcome(page)).toContainText(`and give them Developer in ${project.name}`);
    await expect(fact(page, "Email domain")).toHaveText("Matches flagnetic.test");
    await expect(fact(page, "Roles")).toHaveText(
      `Developer in ${project.name} · ${dexTestersGroup}`,
    );
    await expect(fact(page, "Email verified")).toHaveText("Yes");
    await expect(fact(page, "Name")).toHaveText(theo.name);
    await expect(fact(page, "Groups")).toHaveText(dexTestersGroup);
    expect(await theoIsMember()).toBe(false);
    await expectSound(page, "a test sign-in that would create a member");

    // The result outlives a reload, and the admin is still who they were.
    await page.reload();
    await expect(outcome(page)).toBeInViewport();
  });

  test("tells a person outside the required groups apart, creating nobody", async ({ page }) => {
    const client = managementClient();
    const path = { provider: dexTestedSlug };
    const { version } = must("reading the draft", await getAuthProvider({ client, path }));
    must(
      "requiring a group",
      await updateAuthProvider({
        client,
        path,
        headers: { "If-Match": `"${version}"` },
        body: { required_groups: ["operations"] },
      }),
    );
    await signIn(page);
    await page.goto(providerPage);
    const last = await openStep(page, "Test and enable");
    await last.getByRole("button", { name: "Test sign-in" }).click();
    await comeBackAsTheo(page);

    await expect(
      outcome(page).getByRole("heading", { name: "Would be refused: not in operations" }),
    ).toBeVisible();
    await expect(outcome(page)).toContainText(
      `The sign-in page would say: “Your ${name} account is not in a group that may sign in here”`,
    );
    await expect(fact(page, "Required groups")).toHaveText("In none of operations");
    await expect(fact(page, "Roles")).toHaveCount(0);
    expect(await theoIsMember()).toBe(false);
    await expectSound(page, "a test sign-in refused by the required groups");

    // Another try goes through Dex again and comes back with a result of its own.
    const first = page.url();
    await outcome(page).getByRole("button", { name: "Try again" }).click();
    await comeBackAsTheo(page);
    expect(page.url()).not.toBe(first);
  });

  test("says that a result is gone", async ({ page }) => {
    await signIn(page);
    await page.goto(`${providerPage}?test=0192f0c4-0000-7000-8000-00000000000a`);
    await expect(page.getByText("The result of this test is gone")).toBeVisible();
    await expectSound(page, "a test sign-in whose result is gone");
  });
});
