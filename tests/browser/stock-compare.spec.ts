import { expect, test, type Page } from "@playwright/test";

/*
 * Stock › Balances › All branches on a phone: the item column stays pinned while the branches scroll sideways, the page itself
 * doesn't scroll sideways, a cell opens its item at that branch with the transfer shortcut (only for people who may send),
 * and nothing on screen is money.
 */

test.use({ viewport: { width: 380, height: 780 }, hasTouch: true, isMobile: true });

async function open(page: Page, query = "") {
  await page.goto(`/tests/browser/stock-compare.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByRole("columnheader", { name: "Item & SKU" })).toBeVisible();
}

const box = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!;

test("the item column stays pinned while the branches scroll sideways", async ({ page }) => {
  await open(page);
  const scroller = page.getByTestId("compare-scroll");
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await overflow(), "the page scrolls sideways").toBeLessThanOrEqual(0);
  expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth), "the grid has branches to scroll to").toBeGreaterThan(200);

  const itemHeader = page.getByRole("columnheader", { name: "Item & SKU" });
  const itemCell = page.getByRole("rowheader", { name: /Aloe gel/ });
  const lastBranch = page.getByRole("columnheader", { name: /Long Beach Resort/ });
  const [pinnedBefore, cellBefore, branchBefore, edge] = [await box(itemHeader), await box(itemCell), await box(lastBranch), await box(scroller)];
  expect(Math.round(pinnedBefore.x)).toBe(Math.round(edge.x));

  await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  await expect.poll(async () => Math.round((await box(lastBranch)).x)).toBeLessThan(Math.round(branchBefore.x) - 100);
  const [pinnedAfter, cellAfter] = [await box(itemHeader), await box(itemCell)];
  expect(Math.round(pinnedAfter.x), "the item header moved").toBe(Math.round(pinnedBefore.x));
  expect(Math.round(cellAfter.x), "the item name moved").toBe(Math.round(cellBefore.x));
  // The pinned column is opaque: the branch cells scroll behind it, not through it.
  expect(await itemCell.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  expect(await overflow(), "the page scrolls sideways after the grid does").toBeLessThanOrEqual(0);
});

test("a cell opens the item at that branch and offers a transfer from a branch with spare stock", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /^Aloe gel · 120 mL at Hilltop: 1 on hand, 9 incoming/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("At Hilltop")).toBeVisible();
  await expect(sheet.getByText("Low", { exact: true })).toBeVisible();
  await expect(sheet.getByText("On open orders").locator("xpath=following-sibling::dd")).toHaveText("6");
  await expect(sheet.getByText("In transit here").locator("xpath=following-sibling::dd")).toHaveText("3");
  await expect(sheet.getByText("9 incoming here")).toBeVisible();
  await expect(sheet.getByRole("link", { name: "Open in Hilltop Balances" })).toHaveAttribute("href", /q=SPA-ALOE-120.*branch=fxbranch-hilltop|branch=fxbranch-hilltop.*q=SPA-ALOE-120/);
  // Koh Samui has 14 against a reorder point of 4: 10 spare. Long Beach has 8 and no point. Night market has none.
  const requests = sheet.getByRole("button", { name: /^From / });
  await expect(requests).toHaveText(["From Koh Samui · 10 spare", "From Long Beach Resort and Spa branch with a very long name · 8 spare"]);
  expect((await requests.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))).every((height) => height >= 43.5)).toBe(true);

  await sheet.getByRole("button", { name: /^From Koh Samui/ }).click();
  await expect(page.getByText("Sending from Koh Samui.", { exact: false })).toBeVisible();
  await expect(page.locator("#transfer-dest")).toContainText("Hilltop");
  // Hilltop has 1 on hand and 9 incoming against a reorder point of 5, so nothing is lacking: the draft starts at 1.
  await expect(page.locator("#transfer-line-qty-fxvariant-aloe")).toHaveValue("1");
});

test("nobody who may not send sees the transfer shortcut", async ({ page }) => {
  await open(page, "?cannotSend");
  await page.getByRole("button", { name: /^Aloe gel · 120 mL at Hilltop/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("At Hilltop")).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Request a transfer" })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: /^From / })).toHaveCount(0);
});

test("shows no money, and says when in-transit transfers are past what is counted", async ({ page }) => {
  await open(page);
  await expect(page.getByText("Some branches have many transfers in transit", { exact: false })).toBeVisible();
  await expect(page.getByText("+40 incoming or more")).toBeVisible();
  const grid = await page.locator("body").innerText();
  expect(grid).not.toMatch(/฿|THB|baht/i);
  await page.getByRole("button", { name: /^Spa robe · White \/ M at Hilltop/ }).click();
  await expect(page.getByRole("dialog").getByText("Recount", { exact: true })).toBeVisible();
  expect(await page.locator("body").innerText()).not.toMatch(/฿|THB|baht/i);
});

test("every cell is a 44 px touch target", async ({ page }) => {
  await open(page);
  const small = await page.locator("[data-testid=compare-scroll] button").evaluateAll((els) => els
    .map((el) => el.getBoundingClientRect())
    .filter((rect) => rect.width < 43.5 || rect.height < 43.5).length);
  expect(small).toBe(0);
});
