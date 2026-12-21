import { api } from "../../convex/_generated/api";
import { signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

test("staff can open a searched guest in the quick view, then the full profile on a phone, and return to the same search", async ({ page }) => {
  const owner = await signedInBackend(page);
  const name = `Guest ${crypto.randomUUID()}`;
  const email = `${crypto.randomUUID()}@example.com`;
  await owner.mutation(api.pos.customers.createCustomer, { name, email });

  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/admin/customers");
  const search = page.getByPlaceholder("Search customers", { exact: true });
  await search.fill(email);
  const row = page.getByRole("link", { name, exact: true });

  // A plain click opens the quick view (a bottom sheet on a phone); Esc closes it and focus returns to the row.
  await row.click();
  const quick = page.getByTestId("customer-quick-view");
  await expect(quick).toHaveAccessibleName(name);
  await expect(page).toHaveURL(/[?&]qv=[a-z0-9]+/);
  await page.keyboard.press("Escape");
  await expect(quick).toBeHidden();
  await expect(row).toBeFocused();

  // Open full profile, switch tabs and reach Consent under Details.
  await row.click();
  await expect(quick).toHaveAccessibleName(name);
  await quick.getByRole("link", { name: "Open full profile" }).click();
  await expect(page).toHaveURL(/\/admin\/customers\/[a-z0-9]+$/);
  const tabs = page.getByRole("tablist", { name: "Customer profile" });
  await expect(tabs.getByRole("tab", { name: "Transactions" })).toHaveAttribute("aria-selected", "true");
  await tabs.getByRole("tab", { name: "Details" }).click();
  await expect(page).toHaveURL(/[?&]tab=details/);
  await expect(page.locator("#consent")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  const back = page.getByRole("link", { name: /search results/i }).first();
  await expect(back).toBeVisible();
  expect(await back.getAttribute("href")).not.toContain(email);
  await back.click();
  await expect(search).toHaveValue(email);
  await expect(row).toBeFocused();

  // On a wide screen the keyboard path is the same: Enter opens the panel, Esc closes it.
  await page.setViewportSize({ width: 1280, height: 800 });
  await row.press("Enter");
  await expect(quick).toHaveAccessibleName(name);
  await page.keyboard.press("Escape");
  await expect(quick).toBeHidden();
  await expect(row).toBeFocused();
});
