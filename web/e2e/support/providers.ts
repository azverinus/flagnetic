import { expect, type Locator, type Page } from "@playwright/test";

/** One step of a provider's guide, folded or open. */
export const guideStep = (page: Page, title: string): Locator =>
  page.getByRole("region", { name: new RegExp(`^${title}`) });

/** Opens a step of a provider's guide, unless it is open already. */
export async function openStep(page: Page, title: string): Promise<Locator> {
  const heading = page.getByRole("button", { name: title, exact: true });
  await expect(heading).toBeVisible();
  if ((await heading.getAttribute("aria-expanded")) === "false") await heading.click();
  await expect(heading).toHaveAttribute("aria-expanded", "true");
  return guideStep(page, title);
}

/** Creates a draft from the list's dialog, and waits for the page that sets it up. */
export async function createDraft(
  page: Page,
  { type, name, slug }: { type: string; name: string; slug: string },
): Promise<void> {
  await page.goto("/admin/auth-providers");
  await page.getByRole("button", { name: "New provider" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New auth provider" });
  await dialog.getByRole("radio", { name: new RegExp(`^${type}`) }).check();
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Slug").fill(slug);
  await dialog.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}
