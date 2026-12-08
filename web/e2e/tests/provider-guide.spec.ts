import { deleteAuthProvider, switchExperimentalFeature } from "@flagnetic/api";
import { expect, type Page, test } from "@playwright/test";

import { managementClient, must, signIn } from "../support/console";
import { readState } from "../support/instance";
import { createDraft, guideStep, openStep } from "../support/providers";
import { expectSound } from "../support/soundness";

const list = "/admin/auth-providers";
const stamp = Date.now().toString(36);
const github = { slug: `guide-github-${stamp}`, name: `Forge ${stamp}` };
const oidc = { slug: `guide-oidc-${stamp}`, name: `Directory ${stamp}` };

async function switchGitHub(enabled: boolean): Promise<void> {
  must(
    `switching GitHub ${enabled ? "on" : "off"}`,
    await switchExperimentalFeature({
      client: managementClient(),
      path: { feature: "github" },
      body: { enabled },
    }),
  );
}

const providerRow = (page: Page, name: string) =>
  page.getByRole("table", { name: "Auth providers" }).getByRole("row", { name: new RegExp(name) });

test.describe("the guide that sets a provider up", () => {
  // The instance is shared: whatever happens here, GitHub is off and the
  // drafts are gone for the specs after it.
  test.describe.configure({ mode: "serial", timeout: 90_000 });
  test.beforeAll(() => switchGitHub(true));
  test.afterAll(async () => {
    const client = managementClient();
    for (const { slug } of [github, oidc]) {
      await deleteAuthProvider({ client, path: { provider: slug } });
    }
    await switchGitHub(false);
  });

  test("offers the ready-made providers whose feature is on beside the protocols", async ({
    page,
  }) => {
    await signIn(page);
    await page.goto(list);
    await page.getByRole("button", { name: "New provider" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New auth provider" });

    const ready = dialog.getByRole("group", { name: "Ready-made" });
    await expect(ready.getByRole("radio")).toHaveCount(1);
    await expect(ready.getByRole("radio", { name: /^GitHub/ })).toBeChecked();
    await expect(ready.getByText("Experimental")).toBeVisible();
    const protocols = dialog.getByRole("group", { name: "Any other, by the protocol it speaks" });
    await expect(protocols.getByRole("radio")).toHaveCount(3);
    // A ready-made provider brings its name and its slug.
    await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("GitHub");
    await expect(dialog.getByLabel("Slug")).toHaveValue("github");
    await expectSound(page, "the new provider dialog", dialog);
  });

  test("takes a GitHub draft from its registration to the sign-in page", async ({ page }) => {
    await signIn(page);
    await createDraft(page, { type: "GitHub", ...github });

    const checklist = page.getByRole("region", { name: /before you can enable/ });
    await expect(checklist).toContainText("Client ID");
    await expect(checklist).toContainText("Client secret");
    await expect(checklist).toContainText("Email domains");
    const register = guideStep(page, "Register");
    await expect(register.getByRole("link", { name: /New OAuth app at GitHub/ })).toHaveAttribute(
      "href",
      /^https:\/\/github\.com\//,
    );
    await expect(
      register.getByText(`${readState().baseURL}/sso/${github.slug}/callback`),
    ).toBeVisible();
    await expectSound(page, "the registration step of a draft");
    await register.getByRole("button", { name: "I have the client ID and secret" }).click();

    // The preset knows the rest: the ID and the secret are all it asks for.
    const connection = guideStep(page, "Connection");
    await expect(connection.getByRole("textbox")).toHaveCount(2);
    await connection.getByLabel("Client ID").fill("guide-client");
    await connection.getByLabel("Client secret").fill("guide-secret");
    await expectSound(page, "the connection step of a draft");
    await connection.getByRole("button", { name: "Save and continue" }).click();

    const admission = guideStep(page, "Who may sign in");
    const admits = admission.getByRole("region", { name: "As set now" });
    await expect(admits).toContainText("Nobody new yet");
    await admission.getByLabel("Email domains").fill("guide.test, *.guide.test");
    await admission.getByLabel("Email domains").press("Enter");
    await admission.getByLabel("Only these organizations or teams").fill("acme/backend");
    await admission.getByLabel("Only these organizations or teams").press("Enter");
    await expect(admits).toContainText("guide.test");
    await expect(admits).toContainText("acme/backend");
    await expect(admission.getByRole("switch", { name: "Require a verified email" })).toHaveCount(
      0,
    );
    await expectSound(page, "the admission step of a draft");

    // What was saved is kept: the admin leaves before the domains are, and
    // comes back to the first step that lacks something.
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto(list);
    const row = providerRow(page, github.name);
    await expect(row).toContainText("Draft");
    await expect(row).toContainText("Experimental");
    await page.getByRole("button", { name: `Actions for ${github.name}` }).click();
    await page.getByRole("menuitem", { name: `Continue setup of ${github.name}` }).click();
    await expect(guideStep(page, "Connection")).toContainText("Client guide-client, secret stored");
    await expect(page.getByRole("button", { name: "Who may sign in" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await admission.getByLabel("Email domains").fill("guide.test");
    await admission.getByRole("button", { name: "Save and continue" }).click();

    const access = guideStep(page, "Access");
    await access.getByRole("button", { name: "Add a role for every member" }).click();
    const everyone = access.getByRole("listitem", { name: "Row 1", exact: true });
    await everyone.getByRole("combobox", { name: "Role" }).click();
    await expect(page.getByRole("option", { name: "Instance admin" })).toHaveCount(0);
    await page.getByRole("option", { name: "Viewer", exact: true }).click();
    await everyone.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option").first().click();
    await expectSound(page, "the access step of a draft");
    await access.getByRole("button", { name: "Save and continue" }).click();

    await expect(page.getByRole("region", { name: "Nothing is missing" })).toBeVisible();
    const last = guideStep(page, "Test and enable");
    await expectSound(page, "the last step of a draft");
    await last.getByRole("button", { name: "Enable", exact: true }).click();
    await expect(page.getByRole("button", { name: "Disable", exact: true })).toBeVisible();

    // An enabled provider opens with every step folded to what is set.
    await page.reload();
    await expect(guideStep(page, "Who may sign in")).toContainText("guide.test");
    await expect(page.locator("main").getByRole("button", { expanded: true })).toHaveCount(0);
    await expectSound(page, "an enabled provider");
    const visitor = await page.context().browser()!.newContext();
    try {
      const signInPage = await visitor.newPage();
      await signInPage.goto("/sign-in");
      await expect(
        signInPage.getByRole("link", { name: `Sign in with ${github.name}` }),
      ).toBeVisible();
    } finally {
      await visitor.close();
    }
  });

  test("keeps a provider whose feature is off, with the switch and its deletion", async ({
    page,
  }) => {
    await switchGitHub(false);
    await signIn(page);
    await page.goto(list);
    const row = providerRow(page, github.name);
    await expect(row).toContainText("Feature off");
    await expect(row.getByRole("link", { name: "Switch it on" })).toHaveAttribute(
      "href",
      "/admin/experimental-features",
    );
    await expectSound(page, "the list with a provider whose feature is off");

    await page.getByRole("button", { name: "New provider" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New auth provider" });
    await expect(dialog.getByRole("radio", { name: /^OpenID Connect/ })).toBeChecked();
    await expect(dialog.getByRole("radio", { name: /^GitHub/ })).toHaveCount(0);
    await expect(dialog.getByText("Ready-made")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await row.getByRole("link", { name: github.name }).click();
    await expect(page.getByText("The experimental feature GitHub is off")).toBeVisible();
    await expect(guideStep(page, "Connection")).toHaveCount(0);
    await expect(guideStep(page, "Access")).toContainText("Every member: Viewer");
    await expectSound(page, "a provider whose feature is off");
    await page.getByRole("button", { name: "Delete provider" }).click();
    await page
      .getByRole("dialog", { name: `Delete ${github.name}` })
      .getByRole("button", { name: "Delete provider" })
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Auth providers" })).toBeVisible();
    await expect(providerRow(page, github.name)).toHaveCount(0);
  });

  test("says what a draft lacks instead of enabling it, and changes its button", async ({
    page,
  }) => {
    await signIn(page);
    await createDraft(page, { type: "OpenID Connect", ...oidc });

    const last = await openStep(page, "Test and enable");
    const enable = last.getByRole("button", { name: "Enable", exact: true });
    await expect(enable).toBeDisabled();
    await expect(last).toContainText("Still missing:");
    await expect(last.getByRole("button", { name: "Test connection" })).toBeDisabled();

    // The checklist leads to the step that asks for what is missing.
    await page
      .getByRole("region", { name: /before you can enable/ })
      .getByRole("button", { name: /Email domains/ })
      .click();
    await expect(guideStep(page, "Who may sign in").getByLabel("Email domains")).toBeVisible();

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Name and icon" }).click();
    const dialog = page.getByRole("dialog", { name: "Name and icon" });
    await dialog.getByRole("radio", { name: "Okta" }).check();
    await expect(dialog.getByRole("figure")).toContainText(`Sign in with ${oidc.name}`);
    await expectSound(page, "the name and icon dialog", dialog);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
  });
});
