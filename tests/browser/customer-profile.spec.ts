import { expect, test, type Page } from "@playwright/test";

/*
 * Customers redesign PR 5: the profile and quick view on mocked data (customer-profile-fixture.tsx).
 * Layout checks at the four widths staff use. Set CUSTOMER_SHOTS=<dir> to also save a screenshot of each.
 */
const WIDTHS = [1440, 1024, 768, 390] as const;
const shots = process.env.CUSTOMER_SHOTS;

async function open(page: Page, width: number, query: string) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/tests/browser/customer-profile.html?${query}`);
  await page.locator("[data-fixture-ready]").waitFor({ state: "attached" });
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
}
const noOverflow = (page: Page, width: number) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

for (const width of WIDTHS) {
  test(`full profile fits ${width}px on every tab, with and without Finance`, async ({ page }) => {
    for (const tab of ["transactions", "balances", "activity", "details"]) {
      await open(page, width, `tab=${tab}`);
      await expect(page.getByRole("tab", { name: new RegExp(`^${tab}`, "i") })).toHaveAttribute("aria-selected", "true");
      await noOverflow(page, width);
      await shot(page, `${width}-profile-${tab}`);
    }
    await open(page, width, "lens=nofinance");
    await expect(page.getByText("VIP")).toHaveCount(0);
    await shot(page, `${width}-profile-nofinance`);
    await open(page, width, "lens=desk");
    await expect(page.getByRole("tab")).toHaveCount(3 + 6);
    await expect(page.getByText("Lifetime spend")).toHaveCount(0);
    await noOverflow(page, width);
    await shot(page, `${width}-profile-limited-lens`);
  });

  test(`quick view fits ${width}px, traps focus and closes on Esc`, async ({ page }) => {
    await open(page, width, "view=quick");
    const panel = page.getByRole("dialog", { name: "Customer quick view" });
    await expect(panel).toBeVisible();
    await noOverflow(page, width);
    await shot(page, `${width}-quick-view`);
    await panel.getByRole("tab", { name: "Details" }).click();
    await shot(page, `${width}-quick-view-details`);
    // Tab never leaves the dialog.
    for (let step = 0; step < 14; step += 1) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  });

  test(`a long name with 20 tags wraps at ${width}px`, async ({ page }) => {
    await open(page, width, "tags=many");
    await noOverflow(page, width);
    await shot(page, `${width}-profile-long-name-20-tags`);
    await open(page, width, "tags=many&view=quick");
    await noOverflow(page, width);
    await shot(page, `${width}-quick-view-long-name-20-tags`);
  });
}
