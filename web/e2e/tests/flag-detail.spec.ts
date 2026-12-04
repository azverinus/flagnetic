import { evaluate, updateFlag } from "@flagnetic/api";
import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations, useTheme } from "../support/axe";
import { managementClient, must, seedProject, unprotectProduction } from "../support/console";
import {
  choose,
  chooseEnvironment,
  chooseFromMore,
  editingBar,
  environmentPicker,
  flagTab,
  openFlag,
  readConfiguration,
  readFlag,
  saveTargeting,
  seedFlag,
  stringFlag,
  writeConfiguration,
} from "../support/flags";
import { seededProject, viewer } from "../support/instance";

const definition = (page: Page) => page.getByRole("region", { name: "Definition" });

/** Opens the flag's settings, where its definition is edited for every environment. */
async function openSettings(page: Page) {
  await flagTab(page, "Settings").click();
  await expect(definition(page)).toBeVisible();
}

test.describe("the flag's definition", () => {
  test("edits the name, a variation and the tags from the flag's settings", async ({ page }) => {
    const project = await seedProject("flag-definition");
    // A variation's value is what production serves, which protection guards.
    await unprotectProduction(project);
    await seedFlag(project, stringFlag("checkout_variant", { name: "Checkout variant" }));
    await openFlag(page, project, "checkout_variant");
    await expect(page.getByRole("heading", { name: "Checkout variant", level: 1 })).toBeVisible();

    // The header's Edit opens the settings, where the definition is.
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${project}/flags/checkout_variant/settings$`),
    );
    await expect(flagTab(page, "Settings")).toHaveAttribute("aria-current", "page");
    await definition(page).getByLabel("Name", { exact: true }).first().fill("Checkout experiment");
    const second = definition(page).getByRole("group", { name: "Variation 2" });
    await second.getByLabel("Value").fill("treatment-b");
    await definition(page).getByLabel("Tags", { exact: true }).fill("checkout");
    await definition(page).getByLabel("Tags", { exact: true }).press("Enter");
    await definition(page).getByRole("button", { name: "Save definition" }).click();

    await expect(page.getByText("The definition is saved.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Unsaved changes" })).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Checkout experiment", level: 1 }),
    ).toBeVisible();
    const flag = await readFlag(project, "checkout_variant");
    expect(flag.name).toBe("Checkout experiment");
    expect(flag.tags).toEqual(["checkout"]);
    expect(flag.variations.map((v) => v.value)).toEqual(["control", "treatment-b"]);
  });

  test("shows who changed the definition meanwhile, with their change, and keeps the member's edits", async ({
    page,
  }) => {
    const project = await seedProject("flag-definition-conflict");
    await seedFlag(project, stringFlag("checkout_variant", { name: "Checkout variant" }));
    await openFlag(page, project, "checkout_variant");
    await openSettings(page);
    await definition(page)
      .getByLabel("Description", { exact: true })
      .first()
      .fill("Which checkout a visitor sees.");

    const before = await readFlag(project, "checkout_variant");
    must(
      "renaming through the API",
      await updateFlag({
        client: managementClient(),
        path: { project, flag: "checkout_variant" },
        body: { name: "Renamed meanwhile" },
        headers: { "If-Match": `"${before.version}"` },
      }),
    );
    await definition(page).getByRole("button", { name: "Save definition" }).click();

    const banner = definition(page).getByRole("alert");
    // The suite's seeding token made the change, so the entry names it.
    await expect(banner).toContainText("bootstrap saved a change on");
    await expect(banner).toContainText(
      "Name changed from “Checkout variant” to “Renamed meanwhile”.",
    );
    await banner.getByRole("button", { name: "Keep my edits" }).click();

    await expect(page.getByText("The definition is saved.")).toBeVisible();
    await expect(banner).toHaveCount(0);
    const flag = await readFlag(project, "checkout_variant");
    expect(flag.name).toBe("Renamed meanwhile");
    expect(flag.description).toBe("Which checkout a visitor sees.");
  });

  test("reloads the definition, losing the member's edits, on request", async ({ page }) => {
    const project = await seedProject("flag-definition-reload");
    await seedFlag(project, stringFlag("checkout_variant", { name: "Checkout variant" }));
    await openFlag(page, project, "checkout_variant");
    await openSettings(page);
    await definition(page).getByLabel("Name", { exact: true }).first().fill("Mine");

    const before = await readFlag(project, "checkout_variant");
    must(
      "renaming through the API",
      await updateFlag({
        client: managementClient(),
        path: { project, flag: "checkout_variant" },
        body: { name: "Theirs" },
        headers: { "If-Match": `"${before.version}"` },
      }),
    );
    await definition(page).getByRole("button", { name: "Save definition" }).click();
    await definition(page).getByRole("button", { name: "Reload and lose my edits" }).click();

    await expect(definition(page).getByRole("alert")).toHaveCount(0);
    await expect(definition(page).getByLabel("Name", { exact: true }).first()).toHaveValue(
      "Theirs",
    );
    expect((await readFlag(project, "checkout_variant")).name).toBe("Theirs");
  });
});

test.describe("archiving and deleting", () => {
  test("archives, restores, archives again and deletes a flag, typing its key", async ({
    page,
  }) => {
    const project = await seedProject("flag-archive");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant");

    await chooseFromMore(page, "Archive");
    await page.getByRole("button", { name: "Archive flag" }).click();
    await expect(page.getByText("Archived", { exact: true })).toBeVisible();
    await expect(
      page.getByText("The flag is archived. Restore it to change its configurations."),
    ).toBeVisible();

    await chooseFromMore(page, "Restore");
    await page.getByRole("button", { name: "Restore flag" }).click();
    await expect(page.getByText("Archived", { exact: true })).toHaveCount(0);

    await chooseFromMore(page, "Archive");
    await page.getByRole("button", { name: "Archive flag" }).click();
    await chooseFromMore(page, "Delete");
    const confirm = page.getByRole("button", { name: "Delete flag" });
    await expect(confirm).toBeDisabled();
    await page.getByLabel("Type checkout_variant to confirm").fill("checkout_variant");
    await confirm.click();

    await expect(page).toHaveURL(
      new RegExp(`/projects/${project}/flags\\?environment=development$`),
    );
    await expect(page.getByText("The flag checkout_variant is deleted.")).toBeVisible();
  });

  test("refuses to archive a flag another flag requires, naming it", async ({ page }) => {
    const project = await seedProject("flag-archive-refused");
    await seedFlag(project, stringFlag("payments_v2"));
    await seedFlag(project, stringFlag("checkout_variant"));
    await writeConfiguration(project, "checkout_variant", "staging", () => ({
      prerequisites: [{ flag: "payments_v2", variation: "treatment" }],
    }));
    await openFlag(page, project, "payments_v2");

    await chooseFromMore(page, "Archive");
    await page.getByRole("button", { name: "Archive flag" }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "It is still in use by the flag checkout_variant in staging.",
    );
    expect((await readFlag(project, "payments_v2")).archived_at).toBeNull();
  });

  test("archives and deletes a flag from the danger zone of its settings", async ({ page }) => {
    const project = await seedProject("flag-danger-zone");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant");
    await openSettings(page);

    const zone = page.getByRole("region", { name: "Danger zone" });
    const remove = zone.getByRole("button", { name: "Delete flag" });
    await expect(remove).toHaveAttribute("aria-disabled", "true");
    await expect(remove).toHaveAccessibleDescription(/Archive the flag before deleting it./);

    await zone.getByRole("button", { name: "Archive flag" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Archive flag" }).click();
    await expect(page.getByText("Archived", { exact: true })).toBeVisible();
    await expect(zone.getByRole("button", { name: "Restore flag" })).toBeVisible();

    await remove.click();
    await page.getByLabel("Type checkout_variant to confirm").fill("checkout_variant");
    await page.getByRole("dialog").getByRole("button", { name: "Delete flag" }).click();
    await expect(page.getByText("The flag checkout_variant is deleted.")).toBeVisible();
  });
});

test.describe("a member who may only read", () => {
  test("sees every write control disabled, with why", async ({ page }) => {
    const key = `viewer_detail_${Date.now().toString(36)}`;
    await seedFlag(seededProject.key, stringFlag(key));
    await openFlag(page, seededProject.key, key, { who: viewer });

    await page.getByRole("button", { name: "More actions", exact: true }).click();
    const archive = page.getByRole("menuitem", { name: "Archive", exact: true });
    await expect(archive).toHaveAttribute("aria-disabled", "true");
    await expect(archive).toHaveAccessibleDescription(
      /Needs the permission to archive and delete flags/,
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("combobox", { name: "Fallthrough variation" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Add rule" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Unsaved changes" })).toHaveCount(0);

    await openSettings(page);
    await expect(definition(page).getByRole("status")).toContainText(
      "Needs the permission to edit flags",
    );
    await expect(definition(page).getByLabel("Name", { exact: true }).first()).toBeDisabled();
    await expect(definition(page).getByRole("button", { name: "Save definition" })).toBeDisabled();
    const archiveFlag = page
      .getByRole("region", { name: "Danger zone" })
      .getByRole("button", { name: "Archive flag" });
    await expect(archiveFlag).toHaveAttribute("aria-disabled", "true");
    await expect(archiveFlag).toHaveAccessibleDescription(
      /Needs the permission to archive and delete flags/,
    );
  });
});

const bar = (page: Page) => page.getByRole("region", { name: "Unsaved changes" });

/** Adds an override of a user to the draft, from the Overrides card's dialog. */
async function addOverride(page: Page, unit: string) {
  await page.getByRole("button", { name: "Add override" }).click();
  const dialog = page.getByRole("dialog", { name: "Add override" });
  await dialog.getByLabel("Unit ID").fill(unit);
  await dialog.getByRole("button", { name: "Add override" }).click();
  await expect(dialog).toHaveCount(0);
}

test.describe("the configuration draft", () => {
  test("switches a flag on and sets a new fallthrough in one draft, saved together", async ({
    page,
  }) => {
    const project = await seedProject("draft-save");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant", { environment: "development" });

    await page.getByRole("switch", { name: "checkout_variant on in Development" }).click();
    await choose(page, "Fallthrough variation", "treatment");
    await expect(bar(page)).toBeVisible();
    await expect(editingBar(page, "Development")).toContainText("2 unsaved changes");
    // Nothing is written before the draft is saved.
    expect((await readConfiguration(project, "checkout_variant", "development")).on).toBe(false);

    await saveTargeting(page, "Development");
    await expect(bar(page)).toHaveCount(0);
    const saved = await readConfiguration(project, "checkout_variant", "development");
    expect(saved).toMatchObject({ on: true, fallthrough: "treatment" });
    // The environment's ruleset serves what was saved.
    const evaluation = must(
      "evaluating checkout_variant",
      await evaluate({
        client: managementClient(),
        path: { project, environment: "development" },
        body: { context: { units: { user: "u-1" } }, flags: ["checkout_variant"] },
      }),
    );
    expect(evaluation.flags["checkout_variant"]).toMatchObject({
      variation: "treatment",
      reason: "fallthrough",
    });
  });

  test("discards a draft back to the configuration as loaded", async ({ page }) => {
    const project = await seedProject("draft-discard");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant");

    await choose(page, "Fallthrough variation", "treatment");
    await bar(page).getByRole("button", { name: "Discard" }).click();
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Fallthrough variation" })).toHaveText(
      "control",
    );
  });

  test("asks before leaving an environment with a draft", async ({ page }) => {
    const project = await seedProject("draft-leave");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant");

    await choose(page, "Fallthrough variation", "treatment");
    await chooseEnvironment(page, "Staging");
    const leave = page.getByRole("dialog", { name: /^Unsaved changes in / });
    await expect(leave).toBeVisible();
    await leave.getByRole("button", { name: "Discard changes" }).click();
    await expect(environmentPicker(page)).toContainText("Staging");
    await expect(page).toHaveURL(/environment=staging/);
    await expect(bar(page)).toHaveCount(0);
  });

  test("asks before a tab, a link or a reload leaves a draft, and Save and continue saves it", async ({
    page,
  }) => {
    const project = await seedProject("draft-leave-routes");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant", { environment: "development" });
    await choose(page, "Fallthrough variation", "treatment");
    const leave = page.getByRole("dialog", { name: "Unsaved changes in Development" });

    // A reload or a closed tab asks through the browser.
    const unloading = await page.evaluate(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
    expect(unloading, "the browser is asked to stay").toBe(false);

    await page
      .getByRole("navigation", { name: "Project" })
      .getByRole("link", { name: "Flags", exact: true })
      .click();
    await expect(leave).toBeVisible();
    await leave.getByRole("button", { name: "Keep editing" }).click();
    await expect(page).toHaveURL(/\/flags\/checkout_variant\/targeting/);
    await expect(bar(page)).toBeVisible();

    await flagTab(page, "History").click();
    await expect(leave).toContainText("Not saved yet: 1 change");
    await leave.getByRole("button", { name: "Save and continue" }).click();
    await expect(page).toHaveURL(/\/flags\/checkout_variant\/history$/);
    expect((await readConfiguration(project, "checkout_variant", "development")).fallthrough).toBe(
      "treatment",
    );
  });

  test("shows who saved meanwhile with their change, and reapplies the draft onto it", async ({
    page,
  }) => {
    const project = await seedProject("draft-conflict");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant", { environment: "development" });
    await choose(page, "Fallthrough variation", "treatment");

    await writeConfiguration(project, "checkout_variant", "development", () => ({
      on: true,
      rules: [
        {
          description: "Germany",
          conditions: [{ kind: "attribute", attribute: "country", op: "eq", value: "DE" }],
          serve: { kind: "variation", variation: "treatment" },
        },
      ],
    }));
    await bar(page).getByRole("button", { name: "Save" }).click();

    const banner = page.getByRole("alert").filter({ hasText: "saved this configuration" });
    await expect(banner).toContainText("bootstrap saved this configuration on");
    await expect(banner).toContainText("Switched on.");
    await expect(banner).toContainText("Rule 1 added: “Germany”.");
    await banner.getByRole("button", { name: "Reload and reapply my draft" }).click();
    await expect(banner).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Fallthrough variation" })).toHaveText(
      "treatment",
    );
    await expect(page.getByRole("region", { name: "Rule 1", exact: true })).toBeVisible();

    await bar(page).getByRole("button", { name: "Save" }).click();
    await expect(bar(page)).toHaveCount(0);
    const saved = await readConfiguration(project, "checkout_variant", "development");
    expect(saved).toMatchObject({ on: true, fallthrough: "treatment" });
    expect(saved.rules.map((rule) => rule.description)).toEqual(["Germany"]);
  });

  test("an own override after someone else's rule leaves Save a conflict, not an overwrite", async ({
    page,
  }) => {
    const project = await seedProject("draft-override-conflict");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant", { environment: "development" });
    await choose(page, "Fallthrough variation", "treatment");
    await writeConfiguration(project, "checkout_variant", "development", () => ({
      rules: [{ description: "theirs", serve: { kind: "variation", variation: "treatment" } }],
    }));

    await addOverride(page, "qa-7");
    await expect(page.getByRole("table", { name: "Overrides in this environment" })).toContainText(
      "qa-7",
    );
    await expect(bar(page)).toBeVisible();

    await bar(page).getByRole("button", { name: "Save" }).click();
    const banner = page.getByRole("alert").filter({ hasText: "saved this configuration" });
    await expect(banner).toBeVisible();
    expect((await readConfiguration(project, "checkout_variant", "development")).fallthrough).toBe(
      "control",
    );
    await banner.getByRole("button", { name: "Reload and reapply my draft" }).click();
    await bar(page).getByRole("button", { name: "Save" }).click();
    await expect(bar(page)).toHaveCount(0);

    const saved = await readConfiguration(project, "checkout_variant", "development");
    expect(saved.fallthrough).toBe("treatment");
    expect(saved.rules.map((rule) => rule.description)).toEqual(["theirs"]);
    expect(saved.overrides.map((override) => override.unit_id)).toEqual(["qa-7"]);
  });

  test("saves a draft after an own override with no one else's change in between", async ({
    page,
  }) => {
    const project = await seedProject("draft-override");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant", { environment: "development" });
    await choose(page, "Fallthrough variation", "treatment");

    await addOverride(page, "qa-7");
    await expect(page.getByRole("table", { name: "Overrides in this environment" })).toContainText(
      "qa-7",
    );

    await bar(page).getByRole("button", { name: "Save" }).click();
    await expect(bar(page)).toHaveCount(0);
    await expect(
      page.getByRole("alert").filter({ hasText: "saved this configuration" }),
    ).toHaveCount(0);
    const saved = await readConfiguration(project, "checkout_variant", "development");
    expect(saved.fallthrough).toBe("treatment");
    expect(saved.overrides.map((override) => override.unit_id)).toEqual(["qa-7"]);
  });
});

test.describe("tabs and environments", () => {
  test("opens an environment from the address and keeps it in the address", async ({ page }) => {
    const project = await seedProject("flag-tabs");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant", { environment: "production" });

    // The flag's own address opens its targeting, in the environment it names.
    await expect(page).toHaveURL(
      new RegExp(`/projects/${project}/flags/checkout_variant/targeting\\?environment=production$`),
    );
    await expect(flagTab(page, "Targeting")).toHaveAttribute("aria-current", "page");
    await expect(environmentPicker(page)).toContainText("Production");
    await chooseEnvironment(page, "Staging");
    await expect(page).toHaveURL(/targeting\?environment=staging$/);
    await expect(environmentPicker(page)).toContainText("Staging");

    await flagTab(page, "History").click();
    await expect(page).toHaveURL(/\/flags\/checkout_variant\/history$/);
    await expect(page.getByRole("table", { name: "History of the flag" })).toBeVisible();
    // The targeting opens again on the environment shown last.
    await flagTab(page, "Targeting").click();
    await expect(environmentPicker(page)).toContainText("Staging");
  });

  test("opens each tab at its own address", async ({ page }) => {
    const project = await seedProject("flag-tab-addresses");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant");

    await flagTab(page, "Environments").click();
    await expect(page).toHaveURL(/\/flags\/checkout_variant\/environments$/);
    await expect(page.getByRole("table", { name: "The flag in every environment" })).toBeVisible();
    await page.getByRole("link", { name: "Open Staging" }).click();
    await expect(page).toHaveURL(/\/flags\/checkout_variant\/targeting\?environment=staging$/);

    await flagTab(page, "Evaluations").click();
    await expect(page).toHaveURL(/\/flags\/checkout_variant\/evaluations/);
    await expect(page.getByRole("group", { name: "Environment" })).toBeVisible();

    await flagTab(page, "Settings").click();
    await expect(page).toHaveURL(/\/flags\/checkout_variant\/settings$/);
    await expect(definition(page)).toBeVisible();
  });

  test("opens an address from before the tabs had their own on the tab it meant", async ({
    page,
  }) => {
    const project = await seedProject("flag-old-addresses");
    await seedFlag(project, stringFlag("checkout_variant"));
    await openFlag(page, project, "checkout_variant");

    await page.goto(`/projects/${project}/flags/checkout_variant?tab=history`);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${project}/flags/checkout_variant/history$`),
    );
    await expect(page.getByRole("table", { name: "History of the flag" })).toBeVisible();
  });

  test("tells a missing flag from an error", async ({ page }) => {
    const project = await seedProject("flag-missing");
    await openFlag(page, project, "nothing_here");
    await expect(page.getByRole("heading", { name: "Flag not found" })).toBeVisible();
  });
});

test.describe("accessibility", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`the flag page and its settings have no serious violation in the ${theme} theme`, async ({
      page,
    }) => {
      await useTheme(page, theme);
      const project = await seedProject(`flag-axe-${theme}`);
      await seedFlag(project, stringFlag("checkout_variant", { tags: ["checkout"] }));
      await openFlag(page, project, "checkout_variant");
      await expect(environmentPicker(page)).toContainText("Development");
      await expectNoSeriousViolations(page, `flag page (${theme})`);

      await openSettings(page);
      await choose(page, "Lifetime", "Permanent");
      await expectNoSeriousViolations(page, `flag settings (${theme})`);
    });
  }
});
