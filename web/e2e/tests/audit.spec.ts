import {
  createEnvironment,
  createUnitType,
  deleteEnvironment,
  updateEnvironment,
} from "@flagnetic/api";
import { readFile } from "node:fs/promises";

import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/axe";
import {
  managementClient,
  must,
  openProjectSetting,
  seedProject,
  signIn,
} from "../support/console";
import { admin, seededProject, viewer } from "../support/instance";

/**
 * A project with a history: staging renamed, an environment created and
 * deleted, and enough unit types declared to fill more than one page.
 */
async function seedHistory(): Promise<string> {
  const client = managementClient();
  const project = await seedProject("audit");
  must(
    "renaming staging",
    await updateEnvironment({
      client,
      path: { project, environment: "staging" },
      body: { name: "Pre-production" },
      headers: { "If-Match": '"1"' },
    }),
  );
  must(
    "creating sandbox",
    await createEnvironment({
      client,
      path: { project },
      body: { key: "sandbox", name: "Sandbox" },
    }),
  );
  must(
    "deleting sandbox",
    await deleteEnvironment({
      client,
      path: { project, environment: "sandbox" },
      headers: { "If-Match": '"1"' },
    }),
  );
  for (let i = 0; i < 50; i++) {
    must(
      `declaring kind_${i}`,
      await createUnitType({
        client,
        path: { project },
        body: { key: `kind_${i}`, name: `Kind ${i}` },
      }),
    );
  }
  return project;
}

const entries = (page: Page) =>
  page.getByRole("table", { name: "Audit entries, newest first" }).getByRole("row");

/**
 * A toolbar facet's button, named by the facet and, once set, what is in
 * force. It is looked for in the page's main region, since the sidebar's
 * project switcher is a button whose name also starts "Project:".
 */
const facetButton = (page: Page, name: RegExp) =>
  page.getByRole("main").getByRole("button", { name });

/**
 * Checks one option of a toolbar facet: its button opens a checklist,
 * which closes again with Escape.
 */
async function choose(page: Page, label: string, option: string) {
  await facetButton(page, new RegExp(`^${label}(\\s*:|$)`)).click();
  await page
    .getByRole("group", { name: label, exact: true })
    .getByRole("checkbox", { name: option, exact: true })
    .check();
  await page.keyboard.press("Escape");
}

/** A facet's button names the one option in force. */
async function expectChosen(page: Page, label: string, option: string) {
  await expect(facetButton(page, new RegExp(`^${label}\\s*:\\s*${option}$`))).toBeVisible();
}

const clearFilters = (page: Page) => page.getByRole("button", { name: "Reset" });

test("project audit log: filters, the entry with its before and after, and paging", async ({
  page,
}) => {
  const project = await seedHistory();
  await signIn(page);
  await page.goto(`/projects/${project}/audit`);
  await expect(page.getByRole("heading", { name: "Audit log", level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Audit log");

  // A full page, newest first, and the way to the older ones.
  await expect(entries(page)).toHaveCount(51);
  await expect(entries(page).nth(1)).toContainText("unit_type.created");
  await expectNoSeriousViolations(page, "project audit log");
  await page.getByRole("button", { name: "Older entries" }).click();
  await expect(page).toHaveURL(/cursor=/);
  await expect(entries(page).filter({ hasText: "project.created" })).toHaveCount(1);
  // Each page is a history entry: going back returns to the newest one.
  await page.goBack();
  await expect(page).not.toHaveURL(/cursor=/);
  await expect(entries(page).nth(1)).toContainText("unit_type.created");
  await page.goForward();
  await expect(page).toHaveURL(/cursor=/);
  await page.getByRole("button", { name: "Newest entries" }).click();
  await expect(page).not.toHaveURL(/cursor=/);

  // The action filter, applied to the address.
  await choose(page, "Action", "Environment updated");
  await expect(page).toHaveURL(/action=environment\.updated/);
  await expect(entries(page)).toHaveCount(2);

  await entries(page)
    .getByRole("link", { name: /Environment updated/ })
    .click();
  const sheet = page.getByRole("dialog", { name: "Audit entry" });
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/projects/${project}/audit/[0-9a-f-]{36}\\?`));
  await expect(sheet).toContainText("Environment updated");
  await expect(sheet).toContainText("environment.updated");
  // The history was written through the bootstrap token, which the entry names.
  await expect(sheet).toContainText("bootstrap (API token)");
  const name = sheet.getByRole("row", { name: /^name/ });
  await expect(name).toContainText("changed");
  await expect(name).toContainText('"Staging"');
  await expect(name).toContainText('"Pre-production"');
  // The environment still exists, so the entry leads to it.
  await expect(sheet.getByRole("link", { name: "Open the environment" })).toHaveAttribute(
    "href",
    `/projects/${project}/environments/staging`,
  );
  await expectNoSeriousViolations(page, "audit entry");

  // A click anywhere in the row opens the entry, not only one on its link.
  await page.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
  await entries(page).nth(1).getByRole("cell").last().click();
  await expect(sheet).toContainText('"Pre-production"');

  // The entry's address is shareable: a reload opens it again, filters kept.
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Audit entry" })).toContainText('"Pre-production"');
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project}/audit\\?action=`));
  await expectChosen(page, "Action", "Environment updated");

  // A second action of the same facet lists the entries of either.
  await choose(page, "Action", "Environment deleted");
  await expect(page).toHaveURL(/action=environment\.updated&action=environment\.deleted/);
  await expect(entries(page)).toHaveCount(3);

  // Free text over the action, the entity's key and the actor's name.
  await clearFilters(page).click();
  await expect(page).not.toHaveURL(/action=/);
  await page.getByLabel("Search").fill("sandbox");
  await expect(page).toHaveURL(/q=sandbox/);
  await expect(entries(page)).toHaveCount(3);
  await expect(entries(page).nth(1)).toContainText("Environment deleted");
  await expect(entries(page).nth(2)).toContainText("Environment created");
});

test("project audit log: the Dates picker, and a custom range applied on Enter or blur", async ({
  page,
}) => {
  const project = await seedHistory();
  await signIn(page);
  await page.goto(`/projects/${project}/audit`);
  await expect(entries(page)).toHaveCount(51);
  const dates = page.getByRole("button", { name: /^Dates:/ });
  await expect(dates).toContainText("All time");

  // The last days move with the day the log is read.
  await dates.click();
  await page.getByRole("menuitemradio", { name: "Last 7 days" }).click();
  await expect(page).toHaveURL(/days=7/);
  await expect(entries(page)).toHaveCount(51);

  // A custom range starts from the days in force; nothing is written to
  // the address while a day is being typed.
  await dates.click();
  await page.getByRole("menuitemradio", { name: "Custom range…" }).click();
  await expect(page).toHaveURL(/from=\d{4}-\d{2}-\d{2}/);
  await expect(page).not.toHaveURL(/days=/);
  const from = page.getByLabel("From", { exact: true });
  await from.fill("2999-01-01");
  await expect(page).not.toHaveURL(/from=2999-01-01/);
  await from.press("Enter");
  await expect(page).toHaveURL(/from=2999-01-01/);
  await expect(page.getByText("No entry matches these filters.")).toBeVisible();

  // Blur applies too.
  await from.fill("2020-01-01");
  const to = page.getByLabel("To", { exact: true });
  await to.fill("2999-12-31");
  await page.getByRole("heading", { name: "Audit log", level: 1 }).click();
  await expect(page).toHaveURL(/to=2999-12-31/);
  await expect(page).toHaveURL(/from=2020-01-01/);
  await expect(entries(page)).toHaveCount(51);
  await expectNoSeriousViolations(page, "the audit log filtered by dates");

  await dates.click();
  await page.getByRole("menuitemradio", { name: "All time" }).click();
  await expect(page).not.toHaveURL(/from=|to=|days=/);
  await expect(from).toHaveCount(0);
});

test("the actor filters: an instance admin with no grant, and the kind of actor", async ({
  page,
}) => {
  const project = await seedHistory();
  await signIn(page);
  await page.goto(`/projects/${project}/audit`);
  await expect(entries(page)).toHaveCount(51);

  // The history was written by the instance admin's token; the admin holds
  // no grant in the project and is still there to filter by.
  await choose(page, "Actor", admin.name);
  await expect(page).toHaveURL(/actor=[0-9a-f-]{36}/);
  await expectChosen(page, "Actor", admin.name);
  await expect(entries(page)).toHaveCount(51);
  await expect(entries(page).nth(1)).toContainText("bootstrap");

  await clearFilters(page).click();
  await choose(page, "Actor kind", "API token");
  await expect(page).toHaveURL(/actor_kind=token/);
  await expect(entries(page).nth(1)).toContainText("API token");

  // Several kinds list the entries of any of them.
  await choose(page, "Actor kind", "Command line");
  await expect(page).toHaveURL(/actor_kind=token&actor_kind=cli/);
  await expect(entries(page).nth(1)).toContainText("API token");
  await page.getByRole("button", { name: /^Actor kind\s*:/ }).click();
  await page
    .getByRole("group", { name: "Actor kind", exact: true })
    .getByRole("checkbox", { name: "API token", exact: true })
    .uncheck();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/actor_kind=cli$/);
  await expect(page.getByText("No entry matches these filters.")).toBeVisible();
});

test("a viewer reads the project's audit log and filters by whoever acted in it", async ({
  page,
}) => {
  await signIn(page, viewer);
  await page.goto(`/projects/${seededProject.key}/audit`);

  await expect(entries(page).filter({ hasText: "project.created" })).toHaveCount(1);

  // The viewer may not read the instance's members; the instance admin
  // acted here, by the harness's bootstrap token and, to grant the viewer,
  // signed in, so they are offered all the same, by the name they acted under.
  await choose(page, "Actor", admin.name);
  await expect(page).toHaveURL(/actor=[0-9a-f-]{36}/);
  await expect(entries(page).filter({ hasText: "project.created" })).toHaveCount(1);
});

test("the overview shows a change made in the console, without a reload", async ({ page }) => {
  const project = await seedProject("overview-change");
  await signIn(page);
  await page.goto(`/projects/${project}`);
  const environments = page.getByRole("list", { name: "Environments" });
  await expect(environments).toContainText("Staging");
  await expect(environments).not.toContainText("Pre-production");
  // A reload would drop this mark.
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));

  await openProjectSetting(page, "Environments");
  const staging = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "staging", exact: true }) });
  await staging.getByRole("button", { name: "Actions for staging" }).click();
  await page.getByRole("menuitem", { name: "Rename staging" }).click();
  const rename = page.getByRole("dialog", { name: "Rename staging" });
  await rename.getByLabel("Name").fill("Pre-production");
  await rename.getByRole("button", { name: "Save" }).click();
  await expect(rename).toBeHidden();
  await page
    .getByRole("navigation", { name: "Project" })
    .getByRole("link", { name: "Overview" })
    .click();

  await expect(environments).toContainText("Pre-production");
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
});

test("instance audit log: entries of no project and the project filter", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/audit");
  await expect(page.getByRole("heading", { name: "Audit log", level: 1 })).toBeVisible();

  // The facets are the toolbar's; the instance's screens are the
  // sidebar's, its group open on its own audit log.
  await expect(page.getByRole("button", { name: "Project", exact: true })).toBeVisible();
  const instance = page.getByRole("navigation", { name: "Instance", exact: true });
  await expect(instance.getByRole("link", { name: "Audit log" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(instance.getByRole("combobox")).toHaveCount(0);

  // Sign-ins belong to no project.
  await choose(page, "Action", "Signed in");
  const signedIn = entries(page).nth(1);
  await expect(signedIn).toContainText("auth.signed_in");
  await expect(signedIn).toContainText("Instance");
  await signedIn.getByRole("link").click();
  await expect(page.getByRole("dialog", { name: "Audit entry" })).toContainText("Signed in");
  await expectNoSeriousViolations(page, "instance audit entry");
  await page.keyboard.press("Escape");

  await clearFilters(page).click();
  await choose(page, "Project", seededProject.name);
  await expect(page).toHaveURL(/project=/);
  const created = entries(page).filter({ hasText: "project.created" });
  await expect(created).toHaveCount(1);
  for (const row of await entries(page).all()) {
    if ((await row.getByRole("cell").count()) > 0) {
      await expect(row).toContainText(seededProject.name);
    }
  }
  await expectNoSeriousViolations(page, "instance audit log");

  // An entry of a project is read on its own: a shared link to it opens it
  // whatever page of the log it is on now.
  const listings: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/audit") listings.push(request.url());
  });
  await created.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`project_key=${seededProject.key}`));
  await expect(page.getByRole("dialog", { name: "Audit entry" })).toContainText("Project created");
  // The open entry's project key is no filter: the log is not read again
  // for it.
  expect(listings).toEqual([]);
  const id = new URL(page.url()).pathname.split("/").pop() ?? "";
  await page.goto(`/admin/audit/${id}?project_key=${seededProject.key}`);
  const sheet = page.getByRole("dialog", { name: "Audit entry" });
  await expect(sheet).toContainText("Project created");
  await expect(sheet).toContainText(seededProject.name);
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(/\/admin\/audit$/);
});

test("instance audit log: a project's entries are not linked while the projects cannot be read", async ({
  page,
}) => {
  let refuse = true;
  await page.route("**/api/v1/projects", async (route) => {
    if (!refuse || route.request().method() !== "GET") return route.continue();
    return route.fulfill({
      status: 500,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "about:blank",
        title: "Internal Server Error",
        status: 500,
        code: "internal",
        request_id: "req-e2e-3",
      }),
    });
  });
  await signIn(page);
  await page.goto("/admin/audit");
  await choose(page, "Action", "Project created");

  // Without the projects' keys a project's entry would open without one.
  const failure = page.getByRole("alert").filter({ hasText: "req-e2e-3" }).first();
  await expect(failure).toBeVisible({ timeout: 15_000 });
  const created = entries(page).nth(1);
  await expect(created).toContainText("project.created");
  await expect(created.getByRole("link")).toHaveCount(0);

  refuse = false;
  await failure.getByRole("button", { name: "Try again" }).click();

  await expect(created.getByRole("link")).toHaveCount(1);
  await expect(page.getByRole("alert").filter({ hasText: "req-e2e-3" })).toHaveCount(0);
});

test("the instance audit log is closed to a member who is not an instance admin", async ({
  page,
}) => {
  await signIn(page, viewer);
  await page.goto("/admin/audit");

  await expect(page.getByText("You cannot open this screen")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});

/** The documented header row of the CSV audit download (`api/management.yaml`). */
const csvHeader =
  "id,occurred_at,project_id,environment_id,actor_kind,actor_id,actor_name,actor_member_id,request_id,change_request_id,kill_switch,action,entity_kind,entity_id,entity_key,before,after";

async function saveDownload(page: Page, name: string) {
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  await page.getByRole("menuitem", { name }).click();
  const download = await downloading;
  return { download, text: await readFile((await download.path())!, "utf8") };
}

test("project audit log: downloads the entries the filters match, in the format chosen", async ({
  page,
}) => {
  const project = await seedHistory();
  await signIn(page);
  await page.goto(`/projects/${project}/audit?action=environment.updated`);
  await expect(entries(page)).toHaveCount(2);
  await expectNoSeriousViolations(page, "the audit log with its download menu");

  // CSV: the documented header, then the filtered entries only.
  const csv = await saveDownload(page, "Download CSV");
  expect(csv.download.suggestedFilename()).toMatch(new RegExp(`^audit-${project}-.*\\.csv$`));
  const rows = csv.text.trimEnd().split(/\r?\n/);
  expect(rows[0]).toBe(csvHeader);
  expect(rows).toHaveLength(2);
  expect(rows[1]).toContain("environment.updated");

  // JSON Lines: one entry per line, all of the filter and not only the page.
  const jsonl = await saveDownload(page, "Download JSON Lines");
  expect(jsonl.download.suggestedFilename()).toMatch(new RegExp(`^audit-${project}-.*\\.jsonl$`));
  const lines = jsonl.text.trimEnd().split("\n");
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0]!)).toMatchObject({ action: "environment.updated" });

  // Without the filter the download holds more than the page of 50 shows.
  await page.goto(`/projects/${project}/audit`);
  await expect(entries(page)).toHaveCount(51);
  const all = await saveDownload(page, "Download JSON Lines");
  expect(all.text.trimEnd().split("\n").length).toBeGreaterThan(50);
});

test("project audit log: explains a download the server refuses as too large", async ({ page }) => {
  const project = await seedHistory();
  await page.route(`**/api/v1/projects/${project}/audit/export*`, (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "about:blank",
        title: "Unprocessable Entity",
        status: 422,
        code: "export_too_large",
        request_id: "req-e2e-4",
      }),
    }),
  );
  await signIn(page);
  await page.goto(`/projects/${project}/audit`);

  await page.getByRole("button", { name: "Download", exact: true }).click();
  await page.getByRole("menuitem", { name: "Download CSV" }).click();

  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "Too many entries match these filters" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Download", exact: true })).toBeEnabled();
});

test("instance audit log: downloads the entries of one project", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/audit");
  await choose(page, "Project", seededProject.name);
  await expect(page).toHaveURL(/project=/);

  const csv = await saveDownload(page, "Download CSV");
  expect(csv.download.suggestedFilename()).toMatch(/^audit-instance-.*\.csv$/);
  const rows = csv.text.trimEnd().split(/\r?\n/);
  expect(rows[0]).toBe(csvHeader);
  expect(rows.length).toBeGreaterThan(1);
});
