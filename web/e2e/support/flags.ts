import {
  createFlag,
  type FlagConfiguration,
  type FlagConfigurationPut,
  type FlagCreate,
  getFlag,
  getFlagConfiguration,
  putFlagConfiguration,
} from "@flagnetic/api";
import { expect, type Page } from "@playwright/test";

import { type Credentials, managementClient, must, signIn } from "./console";
import { admin } from "./instance";

/** A string flag with the variations control and treatment, as most flag specs need one. */
export function stringFlag(key: string, over: Partial<FlagCreate> = {}): FlagCreate {
  return {
    key,
    type: "string",
    name: key,
    variations: [
      { key: "control", value: "control" },
      { key: "treatment", value: "treatment" },
    ],
    ...over,
  };
}

/** Creates a flag through the management API, as the instance admin. */
export async function seedFlag(project: string, body: FlagCreate): Promise<void> {
  must(
    `creating ${body.key}`,
    await createFlag({ client: managementClient(), path: { project }, body }),
  );
}

export async function readFlag(project: string, flag: string) {
  return must(
    `reading ${flag}`,
    await getFlag({ client: managementClient(), path: { project, flag } }),
  );
}

export async function readConfiguration(
  project: string,
  flag: string,
  environment: string,
): Promise<FlagConfiguration> {
  return must(
    `reading ${flag} in ${environment}`,
    await getFlagConfiguration({
      client: managementClient(),
      path: { project, flag, environment },
    }),
  );
}

/**
 * Replaces a configuration through the management API, as someone else
 * saving while a page is open would, starting from what it is now.
 */
export async function writeConfiguration(
  project: string,
  flag: string,
  environment: string,
  change: (current: FlagConfiguration) => Partial<FlagConfigurationPut>,
): Promise<FlagConfiguration> {
  const current = await readConfiguration(project, flag, environment);
  const body: FlagConfigurationPut = {
    on: current.on,
    off_variation: current.off_variation,
    fallthrough: current.fallthrough,
    prerequisites: current.prerequisites,
    overrides: current.overrides.map(({ unit_type, unit_id, variation, note }) => ({
      unit_type,
      unit_id,
      variation,
      note,
    })),
    rules: current.rules,
    ...change(current),
  };
  return must(
    `writing ${flag} in ${environment}`,
    await putFlagConfiguration({
      client: managementClient(),
      path: { project, flag, environment },
      body,
      headers: { "If-Match": `"${current.version}"` },
    }),
  );
}

/** Signs in and opens a flag's page on its targeting, in the environment named when one is. */
export async function openFlag(
  page: Page,
  project: string,
  flag: string,
  { environment, who = admin }: { environment?: string; who?: Credentials } = {},
): Promise<void> {
  await signIn(page, who);
  const search = environment ? `?environment=${environment}` : "";
  await page.goto(`/projects/${project}/flags/${flag}${search}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

/** Picks an option of one of the console's selects. */
export async function choose(page: Page, field: string, option: string): Promise<void> {
  await page.getByRole("combobox", { name: field, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** The tabs of a flag's page: Targeting, Environments, Evaluations, History and Settings. */
export const flagTabs = (page: Page) => page.getByRole("navigation", { name: /^(Flag|Флаг)$/ });

/** One tab of a flag's page, by its name. */
export const flagTab = (page: Page, name: string) =>
  flagTabs(page).getByRole("link", { name, exact: true });

/** The environment bar above the targeting and the evaluations: one chip per environment, and More. */
export const environmentBar = (page: Page) =>
  page.getByRole("group", { name: /^(Environment|Окружение)$/ });

/** The chip of the environment shown, pressed in the environment bar. */
export const environmentPicker = (page: Page) =>
  environmentBar(page).getByRole("button", { pressed: true });

/** An environment's chip in the bar, or its choice in the bar's More list once open, by its name. */
export const environmentChoice = (page: Page, name: string) =>
  page
    .getByRole("radio", { name: new RegExp(`^${name}(\\s|$)`) })
    .or(environmentBar(page).getByRole("button", { name: new RegExp(`^${name}(\\s|$)`) }));

/** Shows the targeting of another environment: its chip in the bar, or its choice under More. */
export async function chooseEnvironment(page: Page, name: string): Promise<void> {
  const chip = environmentBar(page).getByRole("button", { name: new RegExp(`^${name}(\\s|$)`) });
  if (await chip.isVisible()) {
    await chip.click();
    return;
  }
  await environmentBar(page)
    .getByRole("button", { name: /^(More|Ещё)/ })
    .click();
  await page.getByRole("radio", { name: new RegExp(`^${name}(\\s|$)`) }).click();
}

/** The bar pinned above the targeting, naming the environment edited. */
export const editingBar = (page: Page, environment: string) =>
  page.getByRole("region", { name: `Editing ${environment}` });

/** Saves the targeting drafted in an environment, from the pinned bar. */
export async function saveTargeting(page: Page, environment: string): Promise<void> {
  await editingBar(page, environment).getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(`The configuration in ${environment} is saved.`)).toBeVisible();
}

/** Opens the page header's menu of rarer actions and picks one of its items. */
export async function chooseFromMore(page: Page, item: string): Promise<void> {
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
