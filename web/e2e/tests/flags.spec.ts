import { archiveFlag, createFlag, createGrant, type FlagCreate, getFlag } from "@flagnetic/api";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations, useTheme } from "../support/axe";
import {
  type Credentials,
  managementClient,
  must,
  seedMember,
  seedProject,
  signIn,
  unprotectProduction,
} from "../support/console";
import { writeConfiguration } from "../support/flags";
import { admin, seededProject, viewer } from "../support/instance";

async function openFlags(page: Page, projectKey: string, who: Credentials = admin) {
  await signIn(page, who);
  await page.goto(`/projects/${projectKey}/flags`);
  await expect(page.getByRole("heading", { name: "Flags", level: 1 })).toBeVisible();
}

/** Opens the dialog creating a flag over the project's flags list, as a link to it does. */
async function openNewFlag(page: Page, projectKey: string) {
  await signIn(page);
  await page.goto(`/projects/${projectKey}/flags?create=true`);
  await expect(page.getByRole("dialog", { name: "New flag" })).toBeVisible();
}

/** Chooses the new flag's type. */
async function chooseType(page: Page, type: string) {
  await page.getByRole("group", { name: "Type" }).getByRole("button", { name: type }).click();
}

/** The console has opened the page of the flag it just created. */
async function expectFlagPage(page: Page, projectKey: string, key: string, name: string) {
  await expect(page).toHaveURL(
    new RegExp(`/projects/${projectKey}/flags/${key.replace(".", "\\.")}/targeting(\\?|$)`),
  );
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

/** Picks an option of one of the console's selects. */
async function choose(page: Page, field: string, option: string) {
  await page.getByRole("combobox", { name: field }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** A facet's button in the list's toolbar, named by the facet and, once set, what it holds. */
const facet = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}($|\\W)`) });

/** Checks or unchecks options of a facet of the list's toolbar, then puts its options away. */
async function toggle(page: Page, name: string, ...options: string[]) {
  await facet(page, name).click();
  for (const option of options) {
    await page.getByRole("checkbox", { name: option, exact: true }).click();
  }
  await page.keyboard.press("Escape");
}

/** Chooses the environment the flags list shows. */
async function showEnvironment(page: Page, name: string) {
  await page.getByRole("button", { name: /^Environment:/ }).click();
  await page.getByRole("radio", { name, exact: true }).click();
}

const variation = (page: Page, n: number) => page.getByRole("group", { name: `Variation ${n}` });

const flagsTable = (page: Page) => page.getByRole("table", { name: "Flags" });

const rowFor = (page: Page, key: string): Locator =>
  flagsTable(page)
    .getByRole("row")
    .filter({ has: page.getByText(key, { exact: true }) });

/** Creates flags through the management API, as the instance admin. */
async function seedFlags(project: string, flags: FlagCreate[]): Promise<void> {
  const client = managementClient();
  for (const body of flags) {
    must(`creating ${body.key}`, await createFlag({ client, path: { project }, body }));
  }
}

async function readFlag(project: string, flag: string) {
  return must(
    `reading ${flag}`,
    await getFlag({ client: managementClient(), path: { project, flag } }),
  );
}

test.describe("creating a flag", () => {
  test("creates a JSON flag with two variations, correcting a value after its error, and lists it", async ({
    page,
  }) => {
    const projectKey = await seedProject("flags-json");
    await openNewFlag(page, projectKey);

    await page.getByLabel("Key").fill("checkout.limits");
    await chooseType(page, "JSON");
    await page.getByLabel("Name", { exact: true }).first().fill("Checkout limits");
    await expect(variation(page, 1)).toBeVisible();
    await expect(variation(page, 2)).toBeVisible();
    await variation(page, 1).getByLabel("Key").fill("small");
    await variation(page, 1).getByLabel("Value").fill('{"items": 3}');
    await variation(page, 2).getByLabel("Key").fill("large");
    await variation(page, 2).getByLabel("Value").fill('{"items": ');
    await page.getByRole("button", { name: "Create flag" }).click();

    await expect(variation(page, 2).getByLabel("Value")).toHaveAccessibleDescription(
      "Enter JSON other than null.",
    );
    await variation(page, 2).getByLabel("Value").fill('{"items": 30}');
    await page.getByRole("button", { name: "Create flag" }).click();

    await expectFlagPage(page, projectKey, "checkout.limits", "Checkout limits");
    await page.goto(`/projects/${projectKey}/flags`);
    await expect(rowFor(page, "checkout.limits")).toContainText("Checkout limits");
    await expect(rowFor(page, "checkout.limits")).toContainText("JSON");

    const flag = await readFlag(projectKey, "checkout.limits");
    expect(flag.variations.map(({ key, value }) => ({ key, value }))).toEqual([
      { key: "small", value: { items: 3 } },
      { key: "large", value: { items: 30 } },
    ]);
    // A new flag is off in every environment of its project.
    expect(flag.environments.length).toBeGreaterThan(0);
    expect(flag.environments.every((configuration) => !configuration.on)).toBe(true);
  });

  test("creates a boolean flag with no variations to edit, the server giving it true and false", async ({
    page,
  }) => {
    const projectKey = await seedProject("flags-bool");
    await openNewFlag(page, projectKey);

    await expect(
      page.getByText("A boolean flag always has exactly the variations true and false."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Add variation" })).toHaveCount(0);
    await page.getByLabel("Key").fill("newCheckout");
    await page.getByLabel("Name", { exact: true }).fill("New checkout");
    await page.getByRole("button", { name: "Create flag" }).click();

    await expectFlagPage(page, projectKey, "newCheckout", "New checkout");
    await page.goto(`/projects/${projectKey}/flags`);
    await expect(rowFor(page, "newCheckout")).toContainText("Boolean");
    const flag = await readFlag(projectKey, "newCheckout");
    expect(flag.variations.map((v) => v.key)).toEqual(["true", "false"]);
    expect(flag.lifetime).toBe("temporary");
    expect(flag.expected_removal_at).not.toBeNull();
  });

  test("lays out a JSON variation's value on request", async ({ page }) => {
    const projectKey = await seedProject("flags-format");
    await openNewFlag(page, projectKey);

    await chooseType(page, "JSON");
    await variation(page, 1).getByLabel("Value").fill('{"a":1,"b":[2]}');
    await variation(page, 1).getByRole("button", { name: "Format variation 1" }).click();
    await expect(variation(page, 1).getByLabel("Value")).toHaveValue(
      '{\n  "a": 1,\n  "b": [\n    2\n  ]\n}',
    );
  });

  test("adds and removes string variation rows, keeping at least one", async ({ page }) => {
    const projectKey = await seedProject("flags-rows");
    await openNewFlag(page, projectKey);

    await chooseType(page, "String");
    const rows = page.getByRole("group", { name: /^Variation \d+$/ });
    await expect(rows).toHaveCount(2);
    await page.getByRole("button", { name: "Add variation" }).click();
    await expect(rows).toHaveCount(3);
    await page.getByRole("button", { name: "Remove variation 3" }).click();
    await page.getByRole("button", { name: "Remove variation 2" }).click();
    await expect(rows).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Remove variation 1" })).toBeDisabled();
  });

  test("names another member as owner, with tags, and makes the flag permanent", async ({
    page,
  }) => {
    const projectKey = await seedProject("flags-owner");
    const grace = await seedMember("grace", "Grace Hopper", "harness-compiler-cobol-1959");
    must(
      "granting developer to Grace",
      await createGrant({
        client: managementClient(),
        path: { project: projectKey },
        body: { member: grace.id, role: "developer" },
      }),
    );
    await openNewFlag(page, projectKey);

    await page.getByLabel("Key").fill("search.ranking");
    await page.getByLabel("Name", { exact: true }).fill("Search ranking");
    await expect(page.getByRole("combobox", { name: "Owner" })).toHaveText(`Me (${admin.name})`);
    await choose(page, "Owner", grace.name);
    // The select hands the focus back to itself once closed; typing waits
    // for that, so the tags are typed where the member would type them.
    await expect(page.getByRole("combobox", { name: "Owner" })).toBeFocused();
    await page.getByLabel("Tags", { exact: true }).fill("search");
    await page.getByLabel("Tags", { exact: true }).press("Enter");
    await page.getByLabel("Tags", { exact: true }).fill("web");
    await page.getByLabel("Tags", { exact: true }).press("Enter");
    await expect(page.getByRole("button", { name: "Remove tag web" })).toBeVisible();
    await page.getByRole("button", { name: "Remove tag search" }).click();
    await page.getByLabel("Tags", { exact: true }).fill("ranking");
    await choose(page, "Lifetime", "Permanent");
    await expect(page.getByLabel("Expected removal")).toHaveCount(0);
    await page.getByRole("button", { name: "Create flag" }).click();

    await expectFlagPage(page, projectKey, "search.ranking", "Search ranking");
    await page.goto(`/projects/${projectKey}/flags`);
    await expect(rowFor(page, "search.ranking")).toContainText(grace.name);
    const flag = await readFlag(projectKey, "search.ranking");
    expect(flag.owner).toBe(grace.id);
    expect(flag.tags).toEqual(["web", "ranking"]);
    expect(flag.lifetime).toBe("permanent");
    expect(flag.expected_removal_at).toBeNull();
  });

  test("opens a flag keyed new at flags/new, the old create address opening the dialog", async ({
    page,
  }) => {
    const projectKey = await seedProject("flags-key-new");
    await seedFlags(projectKey, [{ key: "new", type: "boolean", name: "New checkout" }]);
    await signIn(page);

    await page.goto(`/projects/${projectKey}/flags/new`);
    await expectFlagPage(page, projectKey, "new", "New checkout");

    await page.goto(`/projects/${projectKey}/flags/-/new`);
    await expect(page.getByRole("dialog", { name: "New flag" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectKey}/flags\\?.*create=true`));

    // The dialog is in the address: Back from the list closes it.
    await page.goto(`/projects/${projectKey}/flags`);
    await page.getByRole("button", { name: "New flag", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "New flag" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("dialog", { name: "New flag" })).toHaveCount(0);
  });

  test("shows a key the project already has on the key field", async ({ page }) => {
    const projectKey = await seedProject("flags-taken");
    await seedFlags(projectKey, [{ key: "taken", type: "boolean", name: "Taken" }]);
    await openNewFlag(page, projectKey);

    await page.getByLabel("Key").fill("taken");
    await page.getByLabel("Name", { exact: true }).fill("Taken again");
    await page.getByRole("button", { name: "Create flag" }).click();

    await expect(page.getByLabel("Key")).toHaveAccessibleDescription(
      /This project already has a flag with that key\./,
    );
  });
});

test.describe("the flags list", () => {
  test("filters by text, type, tag and owner from the toolbar, through the address", async ({
    page,
  }) => {
    const projectKey = await seedProject("flags-filters");
    const linus = await seedMember("linus-flags", "Linus Flags", "harness-penguin-flags-1991");
    must(
      "granting developer to Linus",
      await createGrant({
        client: managementClient(),
        path: { project: projectKey },
        body: { member: linus.id, role: "developer" },
      }),
    );
    await seedFlags(projectKey, [
      { key: "checkout.button", type: "boolean", name: "Checkout button", tags: ["web"] },
      {
        key: "checkout.copy",
        type: "string",
        name: "Checkout copy",
        tags: ["web", "copy"],
        owner: linus.id,
        variations: [
          { key: "short", value: "Buy" },
          { key: "long", value: "Buy now" },
        ],
      },
      {
        key: "search.limit",
        type: "number",
        name: "Search limit",
        variations: [{ key: "ten", value: 10 }],
      },
      { key: "retired.banner", type: "boolean", name: "Retired banner" },
    ]);
    must(
      "archiving retired.banner",
      await archiveFlag({
        client: managementClient(),
        path: { project: projectKey, flag: "retired.banner" },
        headers: { "If-Match": '"1"' },
      }),
    );
    await openFlags(page, projectKey);
    const keys = flagsTable(page).locator("tbody code");

    await expect(keys).toHaveText(["checkout.button", "checkout.copy", "search.limit"]);
    await expect(page.getByText("1–3 of 3 flags")).toBeVisible();
    // The facets are in the toolbar; no panel holds them.
    await expect(page.getByRole("navigation", { name: "Views and filters" })).toHaveCount(0);

    await page.getByRole("searchbox", { name: "Search" }).fill("checkout");
    await expect(page).toHaveURL(/q=checkout/);
    await expect(keys).toHaveText(["checkout.button", "checkout.copy"]);

    await toggle(page, "Type", "String");
    await expect(page).toHaveURL(/type=string/);
    await expect(keys).toHaveText(["checkout.copy"]);
    await expect(facet(page, "Type")).toContainText("String");

    // A facet takes several values, any of them listing a flag.
    await toggle(page, "Type", "Boolean");
    await expect(keys).toHaveText(["checkout.button", "checkout.copy"]);
    await expect(facet(page, "Type")).toContainText("2 selected");
    await toggle(page, "Type", "Boolean", "String");
    await expect(page).not.toHaveURL(/type=/);

    await toggle(page, "Tag", "web");
    await expect(page).toHaveURL(/tag=web/);
    await toggle(page, "Owner", linus.name);
    await expect(keys).toHaveText(["checkout.copy"]);

    // The address holds the whole view: opening it again shows the same.
    await page.reload();
    await expect(keys).toHaveText(["checkout.copy"]);
    await expect(facet(page, "Tag")).toContainText("web");
    await expect(facet(page, "Owner")).toContainText(linus.name);

    await page.getByRole("button", { name: "Reset" }).click();
    await expect(page).not.toHaveURL(/tag=|owner=/);
    await expect(keys).toHaveText(["checkout.button", "checkout.copy"]);
    await page.getByRole("searchbox", { name: "Search" }).fill("");
    await expect(keys).toHaveText(["checkout.button", "checkout.copy", "search.limit"]);

    // The views: the archived flags, and back to all of them.
    const views = page.getByRole("group", { name: "View" });
    await views.getByRole("button", { name: "Archived" }).click();
    await expect(page).toHaveURL(/view=archived/);
    await expect(views.getByRole("button", { name: "Archived" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(keys).toHaveText(["retired.banner"]);
    await views.getByRole("button", { name: "All" }).click();
    await expect(page).not.toHaveURL(/view=/);
    await expect(keys).toHaveText(["checkout.button", "checkout.copy", "search.limit"]);
  });

  test("tells no match from no flag, and clears the filters", async ({ page }) => {
    const projectKey = await seedProject("flags-empty");
    await openFlags(page, projectKey);

    await expect(page.getByText("This project has no flag yet.")).toBeVisible();
    // The empty state carries the create action; the header has none.
    await expect(page.getByRole("button", { name: "New flag" })).toHaveCount(1);

    await page.goto(`/projects/${projectKey}/flags?type=json`);
    await expect(page.getByText("No flag matches these filters.")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.getByText("This project has no flag yet.")).toBeVisible();
    await expect(page).not.toHaveURL(/type=/);

    // The archived flags are a view: clearing the filters keeps it, and an
    // address written before the views still opens it.
    await page.goto(`/projects/${projectKey}/flags?archived=true&type=json`);
    await expect(page.getByText("No flag matches these filters.")).toBeVisible();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.getByText("No flag is archived.")).toBeVisible();
    await expect(page).toHaveURL(/view=archived/);
    await expect(page).not.toHaveURL(/type=/);
  });

  test("pages forward and back through 60 flags", async ({ page }) => {
    const projectKey = await seedProject("flags-pages");
    await seedFlags(
      projectKey,
      Array.from({ length: 60 }, (_, i) => ({
        key: `flag${String(i).padStart(2, "0")}`,
        type: "boolean" as const,
        name: `Flag ${i}`,
      })),
    );
    await openFlags(page, projectKey);
    const keys = flagsTable(page).locator("tbody code");
    const previous = page.getByRole("button", { name: "Previous" });
    const next = page.getByRole("button", { name: "Next" });

    await expect(keys).toHaveCount(50);
    await expect(keys.first()).toHaveText("flag00");
    await expect(page.getByText("1–50 of 60 flags")).toBeVisible();
    await expect(previous).toBeDisabled();

    await next.click();
    await expect(page).toHaveURL(/cursor=/);
    await expect(keys).toHaveCount(10);
    await expect(keys.first()).toHaveText("flag50");
    await expect(page.getByText("51–60 of 60 flags")).toBeVisible();
    await expect(next).toBeDisabled();

    await previous.click();
    await expect(keys).toHaveCount(50);
    await expect(keys.first()).toHaveText("flag00");
    await expect(page).not.toHaveURL(/cursor=/);
    await expect(previous).toBeDisabled();
  });

  test("shows each flag's state in the current environment and in all, filters by state and drift, and sorts", async ({
    page,
  }) => {
    const projectKey = await seedProject("flags-states");
    const two = (key: string, name: string): FlagCreate => ({
      key,
      type: "string",
      name,
      variations: [
        { key: "control", value: "control" },
        { key: "treatment", value: "treatment" },
      ],
    });
    await seedFlags(projectKey, [
      two("alpha", "Zeta banner"),
      two("beta", "Alpha banner"),
      two("gamma", "Middle banner"),
    ]);
    await writeConfiguration(projectKey, "beta", "staging", () => ({
      on: true,
      rules: [
        {
          conditions: [],
          serve: { kind: "rollout", variation: "treatment", unit_type: "user", percentage: 2500 },
        },
      ],
    }));
    await unprotectProduction(projectKey);
    await writeConfiguration(projectKey, "gamma", "production", () => ({ on: true }));
    await openFlags(page, projectKey);
    const keys = flagsTable(page).locator("tbody code");
    // Flag, type, then the state in the environment shown.
    const shown = (key: string) => rowFor(page, key).getByRole("cell").nth(2);

    await expect(keys).toHaveText(["alpha", "beta", "gamma"]);
    await showEnvironment(page, "Staging");
    await expect(page).toHaveURL(/environment=staging/);
    await expect(
      flagsTable(page).getByRole("columnheader", { name: "State in Staging" }),
    ).toBeVisible();
    await expect(shown("beta")).toContainText("On");
    await expect(shown("beta")).toContainText("Rules · Rollout");
    await expect(shown("alpha")).toContainText("Off");
    await expect(shown("alpha")).toContainText("No rules");
    // Every environment's state on one line, in the project's order.
    const strip = rowFor(page, "gamma").getByRole("list", { name: "All environments" });
    await expect(strip.getByRole("img")).toHaveCount(3);
    await expect(strip.getByRole("img").last()).toHaveAccessibleName(/^Production.* · On$/);
    await expect(rowFor(page, "alpha").getByRole("cell").last().locator("time")).toBeVisible();

    await toggle(page, "State", "Has a rollout");
    await expect(page).toHaveURL(/state=rollout/);
    await expect(keys).toHaveText(["beta"]);
    await toggle(page, "State", "Has a rollout", "Off");
    await expect(keys).toHaveText(["alpha", "gamma"]);

    // The same state judged in another environment.
    await showEnvironment(page, "Production");
    await expect(keys).toHaveText(["alpha", "beta"]);
    await toggle(page, "State", "Off");
    await expect(keys).toHaveText(["alpha", "beta", "gamma"]);

    // Configurations differing from the environment shown.
    await facet(page, "Differs from").click();
    await page.getByRole("radio", { name: "Staging", exact: true }).click();
    await expect(page).toHaveURL(
      /differs_between=production%2Cstaging|differs_between=production,staging/,
    );
    await expect(keys).toHaveText(["beta", "gamma"]);
    // Another environment shown drops the comparison, which was with the one before.
    await showEnvironment(page, "Development");
    await expect(page).not.toHaveURL(/differs_between=/);
    await facet(page, "Differs from").click();
    await page.getByRole("radio", { name: "Staging", exact: true }).click();
    await expect(keys).toHaveText(["beta"]);
    await page.getByRole("button", { name: "Reset" }).click();
    await expect(keys).toHaveText(["alpha", "beta", "gamma"]);

    // The order is chosen from the column headers.
    await flagsTable(page).getByRole("button", { name: "Flag" }).click();
    await page.getByRole("menuitemradio", { name: "Name" }).click();
    await expect(page).toHaveURL(/sort=name/);
    await expect(keys).toHaveText(["beta", "gamma", "alpha"]);
    // The latest change to a definition first: the flags were created in key order.
    await flagsTable(page).getByRole("button", { name: "Updated" }).click();
    await expect(page).toHaveURL(/sort=updated/);
    await expect(keys).toHaveText(["gamma", "beta", "alpha"]);
    await expect(flagsTable(page).getByRole("columnheader", { name: /Updated/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );

    // A flag opens in the environment the list shows.
    await rowFor(page, "beta").getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/flags/beta/targeting\\?environment=development$`));
  });

  test("keeps the environment chosen across a reload and a visit to another project", async ({
    page,
  }) => {
    const projectKey = await seedProject("flags-remembered");
    const otherKey = await seedProject("flags-remembered-other");
    await seedFlags(projectKey, [{ key: "checkout.enabled", type: "boolean", name: "Checkout" }]);
    await openFlags(page, projectKey);
    const picker = page.getByRole("button", { name: /^Environment:/ });

    await expect(picker).toContainText("Development");
    await showEnvironment(page, "Staging");
    await expect(page).toHaveURL(/environment=staging/);

    await page.reload();
    await expect(picker).toContainText("Staging");

    // Another project has its own environment; this one's is remembered.
    await page.goto(`/projects/${otherKey}/flags`);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${otherKey}/flags\\?environment=development`),
    );
    await expect(picker).toContainText("Development");
    await page.goto(`/projects/${projectKey}/flags`);
    await expect(page).toHaveURL(/environment=staging/);
    await expect(picker).toContainText("Staging");
  });

  test("lists the stale flags in their view, and the old stale flags address opens it", async ({
    page,
  }) => {
    const projectKey = await seedProject("flags-stale-view");
    const past = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    await seedFlags(projectKey, [
      { key: "fresh", type: "boolean", name: "Fresh", lifetime: "permanent" },
      {
        key: "overdue",
        type: "boolean",
        name: "Overdue",
        lifetime: "temporary",
        expected_removal_at: past,
      },
    ]);
    await openFlags(page, projectKey);
    const keys = flagsTable(page).locator("tbody code");

    await expect(keys).toHaveText(["fresh", "overdue"]);
    const badge = rowFor(page, "overdue").getByText("Stale", { exact: true });
    await expect(badge).toHaveAccessibleDescription("Stale for: Past expected removal");
    await expect(rowFor(page, "fresh").getByText("Stale", { exact: true })).toHaveCount(0);

    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Stale" }).click();
    await expect(page).toHaveURL(/view=stale/);
    await expect(keys).toHaveText(["overdue"]);
    await toggle(page, "Stale for", "Owner inactive");
    await expect(page.getByText("No flag matches these filters.")).toBeVisible();

    await page.goto(`/projects/${projectKey}/stale-flags?reason=lifetime_exceeded`);
    await expect(page).toHaveURL(new RegExp(`/projects/${projectKey}/flags\\?`));
    await expect(page).toHaveURL(/view=stale/);
    await expect(page).toHaveURL(/stale_reason=lifetime_exceeded/);
    await expect(keys).toHaveText(["overdue"]);
    await expect(facet(page, "Stale for")).toContainText("Past expected removal");
  });

  test("fits the toolbar and the list at 1100 px with no serious violation", async ({ page }) => {
    const projectKey = await seedProject("flags-toolbar");
    await seedFlags(projectKey, [
      {
        key: "checkout.copy",
        type: "string",
        name: "Checkout copy",
        variations: [{ key: "a", value: "a" }],
      },
      { key: "checkout.enabled", type: "boolean", name: "Checkout enabled", tags: ["web"] },
    ]);
    await page.setViewportSize({ width: 1100, height: 800 });
    await signIn(page);
    await page.goto(`/projects/${projectKey}/flags?type=string`);
    const keys = flagsTable(page).locator("tbody code");

    // A filtered address opened directly restores the facet and the list.
    await expect(keys).toHaveText(["checkout.copy"]);
    await expect(facet(page, "Type")).toContainText("String");
    await expect(page.getByRole("navigation", { name: "Views and filters" })).toHaveCount(0);
    await expectNoSeriousViolations(page, "the flags list with its toolbar");
  });

  test("shows a viewer the list with creating a flag disabled and why", async ({ page }) => {
    await openFlags(page, seededProject.key, viewer);

    const create = page.getByRole("button", { name: "New flag" }).first();
    await expect(create).toHaveAttribute("aria-disabled", "true");
    await expect(create).toHaveAccessibleDescription(/Needs the permission to edit flags/);
    await create.click({ force: true });
    await expect(page.getByRole("dialog", { name: "New flag" })).toHaveCount(0);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${seededProject.key}/flags\\?environment=development$`),
    );
  });
});

test.describe("accessibility", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`the new flag form has no serious violation in the ${theme} theme`, async ({ page }) => {
      await useTheme(page, theme);
      const projectKey = await seedProject(`flags-axe-${theme}`);
      await openNewFlag(page, projectKey);
      await chooseType(page, "String");
      await page.getByRole("button", { name: "Create flag" }).click();
      await expect(page.getByLabel("Name", { exact: true }).first()).toHaveAttribute(
        "aria-invalid",
        "true",
      );

      await expectNoSeriousViolations(page, `new flag form (${theme})`);
    });
  }
});
