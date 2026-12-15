import { expect, test, type Page } from "@playwright/test";

/*
 * Stock › Counts: the phone count sheet at 380 px. Every target 44 × 44 px, no sideways scroll, a total
 * typed on the keyboard saves (Enter moves on), and a blind round shows no system number.
 */

test.use({ viewport: { width: 380, height: 780 }, hasTouch: true, isMobile: true });

async function open(page: Page, query = "") {
  await page.goto(`/tests/browser/stock-count-sheet.html?path=/admin/stock/counts/fxsession${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByRole("heading", { name: "Count · Koh Samui" })).toBeVisible();
}

/** Visible controls in `scope` narrower or shorter than 44 px (a 0.5 px rounding allowance). */
const smallTargets = (page: Page, scope: string) => page.evaluate((selector) => [...document.querySelectorAll<HTMLElement>(
  `${selector} button, ${selector} a[href], ${selector} input:not([type="hidden"])`,
)]
  .filter((el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== "hidden"; })
  .filter((el) => { const box = el.getBoundingClientRect(); return box.width < 43.5 || box.height < 43.5; })
  .map((el) => `${el.getAttribute("aria-label") ?? el.textContent?.trim()} ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`), scope);

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const saves = (page: Page) => page.evaluate(() => (window as unknown as { countSaves: { lineId: string; quantity: number }[] }).countSaves);

test("fits a phone: 44 px targets and no sideways scroll", async ({ page }) => {
  await open(page);
  expect(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);
  expect(await smallTargets(page, '[data-testid="count-sheet"]'), "targets under 44 × 44 px").toEqual([]);
  await expect(page.getByText("Not counted · new stock")).toBeVisible();
  await expect(page.getByText("New stock arrived after the count started: 1 not counted yet.", { exact: false })).toBeVisible();

  await page.getByRole("button", { name: /Vitamin C serum 30 ml/ }).click();
  const lots = page.getByTestId("count-lots");
  await expect(lots).toBeVisible();
  expect(await smallTargets(page, '[role="dialog"]'), "lot screen targets under 44 × 44 px").toEqual([]);
  expect(await overflowX(page), "lot screen sideways scroll").toBeLessThanOrEqual(0);
});

test("saves a total typed on the keyboard; Enter moves to the next box", async ({ page }) => {
  await open(page);
  const robe = page.getByRole("textbox", { name: "Count of Spa robe · White / M" });
  const oil = page.getByRole("textbox", { name: "Count of Lemongrass massage oil 250 ml" });
  await robe.click();
  await page.keyboard.type("12");
  await page.keyboard.press("Enter");
  await expect(oil).toBeFocused();
  await expect.poll(() => saves(page)).toEqual([expect.objectContaining({ lineId: "fxline-robe", quantity: 12 })]);
  await expect(page.getByTestId("count-save-status")).toHaveText(/^Saved \d{2}:\d{2}$/);

  // No Enter: the total saves about a second after the last key.
  await page.keyboard.type("0");
  await expect.poll(() => saves(page), { timeout: 3000 }).toHaveLength(2);
  expect((await saves(page))[1]).toMatchObject({ lineId: "fxline-oil", quantity: 0 });
  await expect(page.getByTestId("count-progress")).toHaveText("2 of 5 counted · 40%");
  await expect(robe).toHaveValue("12");
});

test("a blind round shows no system number or All lots match", async ({ page }) => {
  await open(page);
  expect(await page.locator("body").innerText()).not.toMatch(/System \d/);
  await page.getByRole("button", { name: /Vitamin C serum 30 ml/ }).click();
  await expect(page.getByTestId("count-lots")).toBeVisible();
  await expect(page.getByRole("button", { name: "All lots match the system" })).toHaveCount(0);
  expect(await page.locator("body").innerText()).not.toMatch(/System \d/);
});

test("an open round fills every lot from All lots match", async ({ page }) => {
  await open(page, "&open");
  await expect(page.getByText("System 12")).toBeVisible();
  await page.getByRole("button", { name: /Vitamin C serum 30 ml/ }).click();
  await page.getByRole("button", { name: "All lots match the system" }).click();
  await expect(page.getByRole("textbox", { name: "Count of Vitamin C serum 30 ml · L-0412" })).toHaveValue("2");
  await expect(page.getByRole("textbox", { name: "Count of Vitamin C serum 30 ml · L-0440" })).toHaveValue("9");
  await expect.poll(() => saves(page), { timeout: 3000 }).toHaveLength(2);
});
