import { expect, test, type Locator, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";

/*
 * Stock where staff already are, on a phone: Today's Stock line, items in admin Search, and "Needs recount" at
 * Checkout, on the app's own Convex functions (stock-fixture.tsx).
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});
test.afterEach(() => { expect(errors).toEqual([]); });

async function open(page: Page, path: string, as: StockPerson) {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as })}`);
  await page.locator(`[data-signed-in=${as}]`).waitFor();
}
const address = (page: Page) => new URL(new URL(page.url()).searchParams.get("path") ?? "/", "http://fixture");
const stockLine = (page: Page) => page.getByRole("navigation", { name: "Stock to do" });
/** A finger needs 44 px. */
async function expectTarget(target: Locator) {
  expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
}
const noSideways = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

test("Today names a receiver's jobs, and a tap opens the job", async ({ page }) => {
  await open(page, "/admin/today", "receiver");
  const line = stockLine(page);
  await expect(line.getByRole("link")).toHaveText(["2 deliveries due", "1 transfer arriving", "4 items to recount"]);
  for (const link of await line.getByRole("link").all()) await expectTarget(link);
  await noSideways(page);
  // Several deliveries open the due list, with Receive on each row (one alone opens its receive sheet: unit test).
  await line.getByRole("link", { name: "2 deliveries due" }).tap();
  await expect(page.getByRole("button", { name: /^Receive PO-/ })).toHaveCount(2);
});

test("Today shows each role only its own jobs, and nothing without one", async ({ page }) => {
  await open(page, "/admin/today", "approver");
  await expect(stockLine(page).getByRole("link")).toHaveText([/requests? to approve/]);
  await open(page, "/admin/today", "none");
  await expect(page.getByText("Bangkok business date")).toBeVisible();
  await expect(stockLine(page)).toHaveCount(0);
});

for (const [as, jobs] of [["none", 0], ["receiver", 3], ["lead", 1]] as const) {
  test(`Today's tiles don't move when the stock jobs arrive, on a first visit (${as})`, async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let asked = false;
    await page.route("**/*", async (route) => {
      if (!route.request().postData()?.includes("commerce/stockToday:summary")) return route.continue();
      asked = true;
      await held;
      await route.continue();
    });
    await open(page, "/admin/today", as);
    await expect.poll(() => asked).toBe(true);
    const tile = page.getByRole("region", { name: "Hotel" });
    const top = async () => (await tile.boundingBox())!.y - (await page.getByText("Bangkok business date").boundingBox())!.y;
    const before = await top();
    const answered = page.waitForResponse((response) => !!response.request().postData()?.includes("commerce/stockToday:summary"));
    release();
    await answered;
    const links = stockLine(page).getByRole("link");
    if (jobs) await expect.poll(() => links.count()).toBeGreaterThanOrEqual(jobs);
    else await page.waitForTimeout(300);
    expect(await top()).toBe(before);
    await noSideways(page);
  });
}

test("Search finds an item with its units, and opens Balances on it", async ({ page }) => {
  await open(page, "/admin/today", "lead");
  await page.getByRole("button", { name: "Menu", exact: true }).tap();
  await page.getByRole("searchbox").fill("aloe");
  const result = page.getByRole("region", { name: "Stock" }).getByRole("link", { name: /Aloe vera gel/ }).first();
  await expect(result).toContainText("on hand");
  await expectTarget(result);
  await result.tap();
  await expect.poll(() => address(page).pathname).toBe("/admin/stock/balances");
  expect(address(page).searchParams.get("q")).toBeTruthy();
  await expect(page.locator("main").getByText("Aloe vera gel").first()).toBeVisible();
});

for (const width of [390, 1280]) {
  test(`Search never cuts off an item's size (${width} px wide)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "/admin/today", "lead");
    if (width < 768) await page.getByRole("button", { name: "Menu", exact: true }).tap();
    await page.getByRole("searchbox").fill("sunscreen");
    const names = page.getByRole("region", { name: "Stock" }).getByText(/sunscreen.* · /i);
    await expect(names.first()).toContainText(/ml$/);
    for (const name of await names.all()) expect(await name.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test("Needs recount at Checkout counts that item, for a person who may count", async ({ page }) => {
  await open(page, "/admin/checkout", "receiver");
  await page.getByRole("searchbox", { name: "Find a product" }).fill("sunscreen");
  const recount = page.getByRole("button", { name: /^Needs recount: / }).first();
  await expectTarget(recount);
  await noSideways(page);
  const name = (await recount.getAttribute("aria-label"))!.replace("Needs recount: ", "");
  await recount.tap();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText(name.split(" · ")[0]);
  await sheet.getByLabel("Shelf count").first().fill("3");
  // An item that needs a recount is counted blind; a difference then needs its reason, as on Balances.
  await sheet.getByRole("button", { name: "Post count" }).tap();
  await sheet.getByRole("button", { name: "Shelf recount" }).or(sheet.getByText("Shelf recount", { exact: true })).first().tap();
  // Past the half second in which the sheet ignores a second tap once a difference shows.
  await page.waitForTimeout(600);
  await sheet.getByRole("button", { name: /^Set \d+ → 3$/ }).tap();
  await expect(page.getByTestId("toast").filter({ hasText: "1 item counted" })).toBeVisible();
  await expect(page.getByRole("button", { name: `Needs recount: ${name}` })).toHaveCount(0);
});

test("Checkout offers no count for a lot-tracked item, which is counted lot by lot", async ({ page }) => {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path: "/admin/checkout", as: "receiver", scenario: "lot-recount" })}`);
  const search = page.getByRole("searchbox", { name: "Find a product" });
  // An item counted as one number gets its button first, so the person's count right is known.
  await search.fill("sunscreen");
  await expect(page.getByRole("button", { name: /^Needs recount: / }).first()).toBeVisible();
  await search.fill("jasmine");
  await expect(page.locator("form").filter({ hasText: "Jasmine body lotion" })).toContainText("Needs recount");
  await expect(page.getByRole("button", { name: /^Needs recount: / })).toHaveCount(0);
});

test("Checkout offers no count to a person who may not", async ({ page }) => {
  await open(page, "/admin/checkout", "requester");
  await page.getByRole("searchbox", { name: "Find a product" }).fill("sunscreen");
  await expect(page.getByText(/Needs recount/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Needs recount/ })).toHaveCount(0);
});

test("the approvals bell links an approver to the requests waiting, with Today's number", async ({ page }) => {
  await open(page, "/admin/today", "approver");
  const today = stockLine(page).getByRole("link", { name: /requests? to approve/ });
  const words = await today.innerText();
  await page.getByRole("button", { name: "Menu", exact: true }).tap();
  await page.getByTestId("approvals-button").filter({ visible: true }).tap();
  const panel = page.getByRole("dialog", { name: "Approvals" });
  const link = panel.getByRole("link", { name: words });
  await expectTarget(link);
  // No cashier request is waiting either, but "Nothing waiting." under a request to approve would contradict it.
  await expect(panel.getByText("Loading approvals")).toHaveCount(0);
  await expect(panel.getByText("Nothing waiting.")).toHaveCount(0);
  await link.tap();
  await expect.poll(() => address(page).searchParams.get("requestFilter")).toBe("awaiting_approval");
  await expect(page.getByRole("button", { name: /^Approve PR-/ })).toBeVisible();
});
