import { expect, test, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";

/* The Stock sheets' code arrives when it is wanted: on a slow or broken connection, on a phone. */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
});
test.afterEach(() => { expect(errors).toEqual([]); });

/** The chunk that holds the count and write-off sheets. */
const SHEETS = /\/assets\/StockBalanceSheets-[\w-]+\.js$/;

async function open(page: Page, path: string, as: StockPerson) {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as })}`);
  await page.locator(`[data-signed-in=${as}]`).waitFor();
}
/** Holds the sheets' code until `arrive` is called. */
async function hold(page: Page) {
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => { arrive = resolve; });
  await page.route(SHEETS, async (route) => {
    await arrived;
    await route.continue();
  });
  return () => arrive();
}

test("a job link shows the sheet frame at once, then the count with its first box in focus", async ({ page }) => {
  const arrive = await hold(page);
  await open(page, "/admin/stock/balances?view=recount&job=count", "receiver");
  const frame = page.getByRole("dialog", { name: "Opening…" });
  await expect(frame).toBeVisible();
  await expect(frame.getByRole("button", { name: "Close" })).toBeVisible();
  arrive();
  await expect(page.getByRole("dialog", { name: /^Count stock/ })).toBeVisible();
  await expect(page.locator("input[id^=count-qty-]").first()).toBeFocused();
});

test("a tap before the code is here opens a frame that closes, and focus goes back to the button", async ({ page }) => {
  await hold(page);
  await open(page, "/admin/stock/balances?q=RET-DIF-100", "lead");
  const writeOff = page.getByRole("row").filter({ hasText: "RET-DIF-100" }).getByRole("button", { name: "Write off" });
  await writeOff.tap();
  const frame = page.getByRole("dialog", { name: "Opening…" });
  await expect(frame).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(writeOff).toBeFocused();
});

test("a failed load says so, and the sheet opens once the connection is back", async ({ page }) => {
  await page.route(SHEETS, (route) => route.abort());
  await open(page, "/admin/stock/balances?q=RET-DIF-100", "lead");
  await page.getByRole("row").filter({ hasText: "RET-DIF-100" }).getByRole("button", { name: "Write off" }).tap();
  const failed = page.getByRole("dialog", { name: "This didn't open" });
  await expect(failed).toBeVisible();
  await page.unroute(SHEETS);
  await failed.getByRole("button", { name: "Try again" }).tap();
  // A browser that keeps the failed download offers a reload, which starts clean.
  const reload = page.getByRole("button", { name: "Reload page" });
  const sheet = page.getByRole("dialog", { name: /^Write off/ });
  await expect(sheet.or(reload)).toBeVisible();
  if (await reload.isVisible()) {
    await reload.tap();
    await page.locator("[data-signed-in=lead]").waitFor();
    await page.getByRole("row").filter({ hasText: "RET-DIF-100" }).getByRole("button", { name: "Write off" }).tap();
  }
  await expect(sheet).toContainText("RET-DIF-100");
});

test.describe("what a page fetches ahead", () => {
  /** Every sheet chunk the page has asked for, by the module's name. */
  const sheetsAsked = (page: Page) => page.evaluate(() => performance.getEntriesByType("resource")
    .flatMap((entry) => /\/assets\/(StockBalanceSheets|StockCountMode|OpeningStockSheet|PurchasingEditorSheets|ReceiveDeliverySheet|BranchStockAccessSheet|ExpiredLotsReviewSheet|MovementInspectSheet)-[\w-]+\.js$/.exec(entry.name)?.[1] ?? [])
    .sort()).then((names) => [...new Set(names)]);

  test.describe("with a mouse", () => {
    test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false });

    test("nothing until the pointer reaches a sheet's own button", async ({ page }) => {
      await open(page, "/admin/stock/balances?q=RET-DIF-100", "lead");
      const writeOff = page.getByRole("row").filter({ hasText: "RET-DIF-100" }).getByRole("button", { name: "Write off" });
      await expect(writeOff).toBeVisible();
      await page.getByRole("heading", { name: "Balances" }).click();
      await page.getByRole("row").filter({ hasText: "RET-DIF-100" }).getByText("RET-DIF-100").hover();
      expect(await sheetsAsked(page)).toEqual([]);
      await writeOff.hover();
      await expect.poll(() => sheetsAsked(page)).toEqual(["StockBalanceSheets"]);
    });
  });

  test("on a phone, a receiver's two count sheets come without a touch, so a tap keeps the keyboard", async ({ page }) => {
    await open(page, "/admin/stock/balances?q=RET-DIF-100", "receiver");
    await expect.poll(() => sheetsAsked(page)).toEqual(["StockBalanceSheets", "StockCountMode"]);
  });
});
