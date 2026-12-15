import { expect, test, type Page } from "@playwright/test";

/*
 * Stock › Counts: the phone count sheet at 380 px. Every target 44 × 44 px, no sideways scroll, a total
 * typed on the keyboard saves (Enter moves on), a blind round shows no system number, and the send bar
 * stays inside the page column (so on a wide screen it never covers the admin sidebar).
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

test("an open round shows stock now and saves All lots match as matching the system", async ({ page }) => {
  await open(page, "&open");
  await expect(page.getByText("System 12")).toBeVisible();
  // The oil sold one since the start: System shows 6, not the start's 7.
  await expect(page.getByText("System 6")).toBeVisible();
  await expect(page.getByText("System 7")).toHaveCount(0);
  await page.getByRole("button", { name: /Vitamin C serum 30 ml/ }).click();
  await page.getByRole("button", { name: "All lots match the system" }).click();
  await expect(page.getByRole("textbox", { name: "Count of Vitamin C serum 30 ml · L-0412" })).toHaveValue("2");
  await expect(page.getByRole("textbox", { name: "Count of Vitamin C serum 30 ml · L-0440" })).toHaveValue("9");
  await expect.poll(() => saves(page), { timeout: 3000 }).toEqual([
    expect.objectContaining({ lineId: "fxline-serum-1", matchSystem: true }), expect.objectContaining({ lineId: "fxline-serum-2", matchSystem: true }),
  ]);
});

test("keeps counts typed offline on the phone after the page closes, and sends each once when back online", async ({ page, context }) => {
  await open(page);
  await context.setOffline(true);
  await expect(page.getByText("No connection. Counts you enter are kept on this phone, even if you leave. They send when you're back online with this count open.")).toBeVisible();
  await page.getByRole("textbox", { name: "Count of Spa robe · White / M" }).fill("12");
  await page.getByRole("textbox", { name: "Count of Lemongrass massage oil 250 ml" }).fill("5");
  await expect(page.getByText("No connection. 2 counts are kept on this phone, even if you leave. They send when you're back online with this count open.")).toBeVisible();
  await expect(page.getByTestId("count-row-waiting")).toHaveCount(2);
  await expect(page.getByTestId("count-save-status")).toHaveText("Offline · 2 waiting to send");
  await expect(page.getByRole("button", { name: "Review and send" })).toBeDisabled();
  await expect(page.getByText("Connect to send your counts first.")).toBeVisible();
  // Well past the autosave pause, nothing has gone out.
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (window as unknown as { countSent: unknown[] }).countSent)).toEqual([]);
  const keys = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("stock.countOutbox:"))
    .flatMap(([, value]) => (JSON.parse(value) as { entries: { key: string }[] }).entries.map((entry) => entry.key)));
  expect(keys).toHaveLength(2);

  // The page goes away with no signal and opens again once the phone is back online: that is the reload a
  // phone can do, since a page can't load offline (page.reload() fails with ERR_INTERNET_DISCONNECTED).
  await page.close();
  await context.setOffline(false);
  const again = await context.newPage();
  await open(again);
  // This page opened online, so it says plainly how many of the kept counts went in.
  await expect(again.getByTestId("toast")).toHaveText("2 counts sent");
  await expect(again.getByTestId("count-progress")).toHaveText("2 of 5 counted · 40%");
  await expect(again.getByRole("textbox", { name: "Count of Spa robe · White / M" })).toHaveValue("12");
  expect(await saves(again)).toEqual([
    expect.objectContaining({ lineId: "fxline-robe", quantity: 12, clientKey: keys[0] }),
    expect.objectContaining({ lineId: "fxline-oil", quantity: 5, clientKey: keys[1] }),
  ]);
  // Nothing is left on the phone; the open sheet keeps only its claim on the round.
  expect(await again.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("stock.countOutbox:"))
    .flatMap(([, value]) => (JSON.parse(value) as { entries: unknown[] }).entries))).toEqual([]);
  await expect(again.getByRole("button", { name: "Review and send" })).toBeEnabled();
});

test("keeps one sheet per round on the phone: another tab says so, and Use it here brings the count there", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await other.goto("/tests/browser/stock-count-sheet.html?path=/admin/stock/counts/fxsession");
  await other.locator("[data-fixture-ready]").waitFor();
  await expect(other.getByTestId("count-elsewhere")).toContainText("This count is open in another tab.");
  await expect(other.getByRole("textbox", { name: "Count of Spa robe · White / M" })).toHaveCount(0);
  expect(await smallTargets(other, '[data-testid="count-elsewhere"]')).toEqual([]);
  expect(await overflowX(other)).toBe(0);

  await other.getByRole("button", { name: "Use it here" }).click();
  await expect(other.getByRole("heading", { name: "Count · Koh Samui" })).toBeVisible();
  await expect(page.getByTestId("count-elsewhere")).toContainText("This count is open in another tab.");
  await other.getByRole("textbox", { name: "Count of Spa robe · White / M" }).fill("3");
  await expect.poll(() => saves(other)).toEqual([expect.objectContaining({ lineId: "fxline-robe", quantity: 3 })]);
  // The tab that lost the count sent nothing.
  expect(await page.evaluate(() => (window as unknown as { countSent: unknown[] }).countSent)).toEqual([]);
});

/** How far the send bar reaches past the count sheet's column, left and right (0 = inside it). */
const sendBarOverhang = (page: Page) => page.evaluate(() => {
  const sheet = document.querySelector('[data-testid="count-sheet"]')!.getBoundingClientRect();
  const bar = document.querySelector('[data-testid="count-send-bar"]')!.getBoundingClientRect();
  return { left: Math.max(0, sheet.left - bar.left), right: Math.max(0, bar.right - sheet.right) };
});

test("keeps the send bar inside the page column on a phone", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("button", { name: "Review and send" })).toBeVisible();
  expect(await sendBarOverhang(page)).toEqual({ left: 0, right: 0 });
});

test.describe("on a wide screen", () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

  test("keeps the send bar inside the page column, clear of a sidebar", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Review and send" })).toBeVisible();
    expect(await sendBarOverhang(page)).toEqual({ left: 0, right: 0 });
  });
});
