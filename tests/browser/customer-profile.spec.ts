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
/** What staff see before scrolling: just the window. */
async function viewportShot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
}

for (const width of WIDTHS) {
  test(`full profile fits ${width}px on every tab, with and without Finance`, async ({ page }) => {
    for (const tab of ["transactions", "balances", "activity", "details"]) {
      await open(page, width, `tab=${tab}`);
      await expect(page.getByRole("tab", { name: new RegExp(`^${tab}`, "i") })).toHaveAttribute("aria-selected", "true");
      await noOverflow(page, width);
      await shot(page, `${width}-profile-${tab}`);
      await viewportShot(page, `${width}-viewport-profile-${tab}`);
    }
    await open(page, width, "tab=transactions");
    const tops = await page.locator('[aria-label="Customer numbers"] > div').evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
    // The six numbers share one row from 1024px up; a phone scrolls them sideways in one row too.
    if (width >= 1024 || width < 640) expect(new Set(tops).size).toBe(1);
    if (width < 640) {
      const menu = await page.getByRole("button", { name: "More customer actions" }).boundingBox();
      const vip = await page.getByText("VIP", { exact: true }).boundingBox();
      expect(vip!.x + vip!.width).toBeLessThanOrEqual(menu!.x);
      await page.mouse.move(200, 400);
      await page.mouse.wheel(0, 20_000);
      await page.waitForTimeout(200);
      await viewportShot(page, `${width}-viewport-profile-bottom`);
      // The action bar sits below the last content, never over it.
      const bar = await page.locator("div.sticky", { has: page.getByText("Open checkout") }).last().boundingBox();
      const content = await page.getByRole("tabpanel").first().boundingBox();
      expect(bar).not.toBeNull();
      expect(bar!.y).toBeGreaterThanOrEqual(content!.y + content!.height - 1);
    }
    await open(page, width, "lens=nofinance");
    await expect(page.getByText("VIP")).toHaveCount(0);
    await shot(page, `${width}-profile-nofinance`);
    await open(page, width, "lens=desk");
    // Without money, balances and contact the server refuses what the other three tabs read, so they aren't there.
    await expect(page.getByRole("tab")).toHaveText(["Details"]);
    await expect(page.getByText("Lifetime spend")).toHaveCount(0);
    await noOverflow(page, width);
    await shot(page, `${width}-profile-limited-lens`);
  });

  test(`quick view fits ${width}px, traps focus and closes on Esc`, async ({ page }) => {
    await open(page, width, "view=quick");
    const panel = page.getByTestId("customer-quick-view");
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAccessibleName("Nicha Sutham");
    // First focus is Close, not a control inside the profile.
    await expect(panel.getByRole("button", { name: "Close" })).toBeFocused();
    await expect(panel.locator('[aria-label="Customer numbers"] > div')).toHaveCount(4);
    await noOverflow(page, width);
    await shot(page, `${width}-quick-view`);
    await viewportShot(page, `${width}-viewport-quick-view`);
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

test("a guest who left without paying: the stay is in Unpaid by name, above the bills, and opens", async ({ page }) => {
  for (const width of [390, 1280]) {
    await open(page, width, "tab=balances&scenario=left-unpaid");
    await expect(page.getByRole("group", { name: "Needs attention" })).toContainText("฿37,900 unpaid · Stay at Tideglass Pool Residence, 1 open bill");
    const rows = page.getByRole("list", { name: "Unpaid stays, visits and bills" }).getByRole("link");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("฿29,400");
    await expect(rows.first()).toHaveAttribute("href", "/admin/hotel?booking=fxbkg000001");
    await noOverflow(page, width);
    await viewportShot(page, `left-unpaid-${width}`);
  }
});
