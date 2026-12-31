import { expect, type Page } from "@playwright/test";

/** The visit's steps and how each stands. On a phone the list is for screen readers: the bars are one button, "All steps". */
export const steps = (page: Page) => page.getByRole("list", { name: "Steps" });
export const step = (page: Page, name: RegExp) => steps(page).getByRole("listitem").filter({ hasText: name });

/** Goes to a step out of its turn: its own button, on a phone from the list the bars open. */
export async function goToStep(page: Page, name: RegExp) {
  await steps(page).waitFor({ timeout: 30_000 });
  const all = page.getByRole("button", { name: "All steps" });
  if (await all.isVisible()) await all.click();
  await step(page, name).getByRole("button").click();
  // The page is under the sheet until it is gone.
  await expect(page.getByRole("dialog", { name: "All steps" })).toHaveCount(0);
}
