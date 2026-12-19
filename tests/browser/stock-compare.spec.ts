import { expect, test, type Page } from "@playwright/test";

/*
 * Stock › Balances › All branches on a phone: the item column stays pinned while the branches scroll sideways, the page itself
 * doesn't scroll sideways, the filters stay in the URL, a cell opens its item at that branch with the transfer shortcut (only for people who may send),
 * and nothing on screen is money.
 */

/** The smallest comfortable touch target, less half a pixel of rounding. */
const TOUCH_TARGET_PX = 44;
const ROUNDING_PX = 0.5;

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
  expect((await requests.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))).every((height) => height >= TOUCH_TARGET_PX - ROUNDING_PX)).toBe(true);
  // The long branch name wraps inside the sheet: nothing runs past its edge.
  expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth), "the sheet scrolls sideways").toBeLessThanOrEqual(0);
  expect(await requests.evaluateAll((els, edge) => els.every((el) => el.getBoundingClientRect().right <= edge + 1), (await box(sheet)).x + (await box(sheet)).width)).toBe(true);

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
  await expect(page.getByText("+40+ incoming")).toBeVisible();
  const grid = await page.locator("body").innerText();
  expect(grid).not.toMatch(/฿|THB|baht/i);
  await page.getByRole("button", { name: /^Spa robe · White \/ M at Hilltop/ }).click();
  await expect(page.getByRole("dialog").getByText("Needs recount", { exact: true })).toBeVisible();
  expect(await page.locator("body").innerText()).not.toMatch(/฿|THB|baht/i);
});

test("every cell is a 44 px touch target", async ({ page }) => {
  await open(page);
  const small = await page.locator("[data-testid=compare-scroll] button").evaluateAll((els, limit) => els
    .map((el) => el.getBoundingClientRect())
    .filter((rect) => rect.width < limit || rect.height < limit).length, TOUCH_TARGET_PX - ROUNDING_PX);
  expect(small).toBe(0);
});

test("the filter and the search stay in the page's URL", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("rowheader")).toHaveCount(3);
  await page.getByRole("tab", { name: "Low or out" }).click();
  await expect(page.getByRole("rowheader")).toHaveCount(1);
  await expect(page.getByRole("rowheader", { name: /Aloe gel/ })).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-navigation", /filter=low/);
  await page.getByRole("tab", { name: "All items" }).click();
  await page.getByRole("searchbox", { name: "Search all branches by name or SKU" }).fill("robe");
  await expect(page.locator("body")).toHaveAttribute("data-navigation", /q=robe/);
  // Back from an item opens the page again on its URL: the filter is still chosen.
  await open(page, "?filter=out");
  await expect(page.getByRole("tab", { name: "Out of stock" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("rowheader")).toHaveCount(1);
});

test("the search box keeps every keystroke while the URL commits late", async ({ page }) => {
  await open(page, "?commitDelay=400");
  const searchbox = page.getByRole("searchbox", { name: "Search all branches by name or SKU" });
  // Keys 120 ms apart, with each URL change landing 400 ms after it was asked for: the URL is behind the box for the whole word.
  await searchbox.pressSequentially("robe", { delay: 120 });
  await expect(searchbox).toHaveValue("robe");
  await page.waitForTimeout(1200);
  await expect(searchbox).toHaveValue("robe");
  await expect(page.locator("body")).toHaveAttribute("data-navigation", /q=robe/);
  // Cleared and retyped, with the commits still late.
  await searchbox.fill("");
  await searchbox.pressSequentially("al", { delay: 120 });
  await page.waitForTimeout(1200);
  await expect(searchbox).toHaveValue("al");
});

test("a link with a filter and a search keeps only the filter in the URL", async ({ page }) => {
  await open(page, "?filter=low&q=robe");
  await expect(page.locator("body")).toHaveAttribute("data-navigation", /^(?!.*q=robe).*filter=low/);
});

test("in the dark theme the pinned column covers the branches that scroll under it", async ({ page }) => {
  await open(page, "?theme=dark");
  expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
  const scroller = page.getByTestId("compare-scroll");
  await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  const itemCell = page.getByRole("rowheader", { name: /Aloe gel/ });
  await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
  for (const cell of [itemCell, page.getByRole("columnheader", { name: "Item & SKU" })]) {
    expect(await cell.evaluate((el) => getComputedStyle(el).backgroundColor), "the pinned column is see-through").toMatch(/^(rgb\(|oklch\(|lab\(|color\()(?!.*\/)/);
  }
  // Whatever is at the pinned column's middle is the column itself, not a branch cell scrolled beneath.
  const { x, y, width, height } = await box(itemCell);
  expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest("th")?.getAttribute("scope"), [x + width / 2, y + height / 2])).toBe("row");
});
