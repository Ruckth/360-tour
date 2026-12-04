import { clerk } from "@clerk/testing/playwright";
import { api } from "../../convex/_generated/api";
import { signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

test.afterEach(async ({ page }) => {
  await clerk.signOut({ page }).catch(() => undefined);
});

test("staff can return to the searched guest after using the mobile profile section links", async ({ page }) => {
  const owner = await signedInBackend(page);
  const name = `Guest ${crypto.randomUUID()}`;
  const email = `${crypto.randomUUID()}@example.com`;
  await owner.mutation(api.pos.customers.createCustomer, { name, email });

  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/admin/customers");
  const search = page.getByPlaceholder("Search customers", { exact: true });
  await search.fill(email);
  const row = page.getByRole("link", { name, exact: true });
  await row.click();
  const sections = page.getByRole("navigation", { name: "Profile sections" });
  await sections.getByRole("link", { name: "Consent", exact: true }).press("Enter");
  await expect(page.locator("#consent")).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  const back = page.getByRole("link", { name: /search results/i }).first();
  await expect(back).toBeVisible();
  expect(await back.getAttribute("href")).not.toContain(email);
  await back.click();
  await expect(search).toHaveValue(email);
  await expect(row).toBeFocused();

  await page.setViewportSize({ width: 1280, height: 800 });
  await row.press("Enter");
  await expect(sections).toBeVisible();
  await page.goBack();
  await expect(row).toBeFocused();
});
