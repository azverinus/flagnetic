import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations, useTheme } from "../support/axe";
import { seedProject } from "../support/console";
import {
  chooseFromMore,
  flagTab,
  openFlag,
  readConfiguration,
  seedFlag,
  stringFlag,
  writeConfiguration,
} from "../support/flags";
import { seededProject, viewer } from "../support/instance";

const flagKey = "banner";

/**
 * A flag whose staging configuration was switched on with a rollout to
 * a quarter of users (version 2), then left serving treatment to all
 * without it (version 3).
 */
async function seed(project: string, key = flagKey) {
  await seedFlag(project, stringFlag(key));
  const rolledOut = await writeConfiguration(project, key, "staging", () => ({
    on: true,
    rules: [
      {
        description: "A quarter of users",
        conditions: [],
        serve: { kind: "rollout", variation: "treatment", unit_type: "user", percentage: 2500 },
      },
    ],
  }));
  await writeConfiguration(project, key, "staging", () => ({
    fallthrough: "treatment",
    rules: [],
  }));
  return rolledOut;
}

const history = (page: Page) => page.getByRole("table", { name: "History of the flag" });

async function openHistory(page: Page) {
  await flagTab(page, "History").click();
  await expect(page).toHaveURL(/\/flags\/[^/]+\/history$/);
  await expect(history(page).getByRole("row")).toHaveCount(4);
}

/**
 * Opens the changes of the history's row at the index, counting the
 * header, and returns the row under it that shows them.
 */
async function expandEntry(page: Page, row: number) {
  const toggle = history(page)
    .getByRole("row")
    .nth(row)
    .getByRole("button", { name: /^Changes of / });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const panel = await toggle.getAttribute("aria-controls");
  return page.locator(`[id="${panel}"]`);
}

test.describe("a flag's history", () => {
  test("lists every change newest first and shows what one changed", async ({ page }) => {
    const project = await seedProject("history");
    await seed(project);
    await openFlag(page, project, flagKey);

    await openHistory(page);
    const rows = history(page).getByRole("row");
    await expect(rows.nth(1)).toContainText("Configuration updated");
    await expect(rows.nth(1)).toContainText("Staging");
    await expect(rows.nth(3)).toContainText("Flag created");

    const entry = await expandEntry(page, 1);
    const changes = entry.getByRole("list", { name: "Changes to the configuration" });
    await expect(changes).toContainText("treatment");
    await expect(changes).toContainText("A quarter of users");
    await expect(entry).toContainText("The configuration in Staging is at this version now.");

    // Each entry opens in the project's audit log, as a shared link does.
    const audit = rows.nth(1).getByRole("link", { name: "Open the audit entry" });
    const href = await audit.getAttribute("href");
    await audit.click();
    await expect(page).toHaveURL(new RegExp(`/projects/${project}/audit/[^/?]+$`));
    // An address of the entry from before the history had a tab of its own opens it there too.
    const id = href?.split("/").at(-1) ?? "";
    await page.goto(`/projects/${project}/flags/${flagKey}?tab=history&entry=${id}`);
    await expect(page).toHaveURL(new RegExp(`/projects/${project}/audit/${id}$`));
  });

  test("reverts a configuration to an earlier version with its rule identifiers and salts", async ({
    page,
  }) => {
    const project = await seedProject("revert");
    const rolledOut = await seed(project);
    await openFlag(page, project, flagKey);
    // Revert… opens the history narrowed to the changes of configurations.
    await chooseFromMore(page, "Revert…");
    await expect(page).toHaveURL(/\/history\?.*action=/);
    await expect(history(page).getByRole("row")).toHaveCount(3);

    await (
      await expandEntry(page, 2)
    )
      .getByRole("button", { name: "Revert to this version" })
      .click();
    const confirm = page.getByRole("dialog", { name: "Revert to version 2" });
    await expect(confirm).toContainText("now at version 3");
    await confirm.getByRole("button", { name: "Revert", exact: true }).click();

    await expect(
      page.getByText("The configuration in Staging is back to version 2."),
    ).toBeVisible();
    const reverted = await readConfiguration(project, flagKey, "staging");
    expect(reverted.version).toBe(4);
    expect(reverted.fallthrough).toBe("control");
    expect(reverted.rules).toHaveLength(1);
    expect(reverted.rules[0]?.id).toBe(rolledOut.rules[0]?.id);
    expect(reverted.rules[0]?.serve.salt).toBe(rolledOut.rules[0]?.serve.salt);
    await expect(history(page).getByRole("row").nth(1)).toContainText("Configuration reverted");
  });

  test("reverts a configuration to the version it started at", async ({ page }) => {
    const project = await seedProject("revert-first");
    await seed(project);
    await openFlag(page, project, flagKey);
    await openHistory(page);

    await (
      await expandEntry(page, 2)
    )
      .getByRole("button", { name: "Revert to the version before" })
      .click();
    await page
      .getByRole("dialog", { name: "Revert to version 1" })
      .getByRole("button", { name: "Revert", exact: true })
      .click();

    await expect(
      page.getByText("The configuration in Staging is back to version 1."),
    ).toBeVisible();
    const reverted = await readConfiguration(project, flagKey, "staging");
    expect(reverted.on).toBe(false);
    expect(reverted.rules).toEqual([]);
  });

  test("refuses a revert based on a version someone changed meanwhile, and reverts on it", async ({
    page,
  }) => {
    const project = await seedProject("revert-stale");
    await seed(project);
    // Without the project's change stream the page keeps what it read, as
    // a page does whose stream is down, so the change is met at the action.
    await page.route("**/projects/*/stream", (route) => route.abort());
    await openFlag(page, project, flagKey);
    await openHistory(page);
    await (
      await expandEntry(page, 2)
    )
      .getByRole("button", { name: "Revert to this version" })
      .click();

    await writeConfiguration(project, flagKey, "staging", () => ({ off_variation: "treatment" }));
    const confirm = page.getByRole("dialog", { name: "Revert to version 2" });
    await confirm.getByRole("button", { name: "Revert", exact: true }).click();
    await expect(confirm.getByRole("alert")).toContainText("Someone else changed this");
    await expect(confirm).toContainText("now at version 4");

    await confirm.getByRole("button", { name: "Revert", exact: true }).click();
    await expect(
      page.getByText("The configuration in Staging is back to version 2."),
    ).toBeVisible();
    expect((await readConfiguration(project, flagKey, "staging")).version).toBe(5);
  });

  test("shows a viewer the history with reverting disabled and why", async ({ page }) => {
    const key = `history_viewer_${Date.now().toString(36)}`;
    await seed(seededProject.key, key);
    await openFlag(page, seededProject.key, key, { who: viewer });
    await openHistory(page);

    const revert = (await expandEntry(page, 2)).getByRole("button", {
      name: "Revert to this version",
    });
    await expect(revert).toHaveAttribute("aria-disabled", "true");
    await expect(revert).toHaveAccessibleDescription(
      /Needs the permission to revert flag configurations to earlier versions/,
    );
  });
});

test.describe("accessibility", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`the history and an entry's changes have no serious violation in the ${theme} theme`, async ({
      page,
    }) => {
      const project = await seedProject(`history-axe-${theme}`);
      await seed(project);
      await useTheme(page, theme);
      await openFlag(page, project, flagKey);
      await openHistory(page);
      await expectNoSeriousViolations(page, `the flag's history (${theme})`);

      await expect(
        (await expandEntry(page, 2)).getByRole("button", { name: "Revert to this version" }),
      ).toBeVisible();
      await expectNoSeriousViolations(page, `a history entry (${theme})`);
    });
  }
});
