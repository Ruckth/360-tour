import { expect, test, type Locator, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";
import { locales } from "../../src/i18n/routing";

/*
 * Stock where staff already are, on a phone: Today's stock jobs, the Stock line at a cashier's till, items in admin Search, and "Needs recount" at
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
/** Today's stock jobs stand in its list of what waits, past the first few behind "Show all". */
async function todayJobs(page: Page) {
  const list = page.getByRole("region", { name: "Waiting for you" });
  await expect(list.getByRole("listitem").first().or(list.getByText("Nothing is waiting."))).toBeVisible();
  const all = list.getByRole("button", { name: /^Show all/ });
  if (await all.count()) await all.tap();
  return list.locator("a[href*='/admin/stock/']");
}
/** A finger needs 44 px. */
async function expectTarget(target: Locator) {
  expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
}
const noSideways = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("Today names a receiver's jobs, and a tap opens the job", async ({ page }) => {
  await open(page, "/admin/today", "receiver");
  const jobs = await todayJobs(page);
  await expect(jobs).toHaveText(["2 deliveries due", "1 transfer arriving", "4 items to recount"]);
  for (const link of await jobs.all()) await expectTarget(link);
  await noSideways(page);
  // Several deliveries open the due list, with Receive on each row (one alone opens its receive sheet: unit test).
  await jobs.first().tap();
  await expect(page.getByRole("button", { name: /^Receive PO-/ })).toHaveCount(2);
});

test("Today shows each role only its own jobs, and nothing without one", async ({ page }) => {
  await open(page, "/admin/today", "approver");
  await expect(await todayJobs(page)).toHaveText([/requests? to approve/]);
  await open(page, "/admin/today", "none");
  await expect(await todayJobs(page)).toHaveCount(0);
});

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
  // The expired lots callout names it too, in a table a phone hides: only the list's own card counts.
  await expect(page.locator("main").getByText("Aloe vera gel").filter({ visible: true }).first()).toBeVisible();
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
  const today = (await todayJobs(page)).filter({ hasText: /requests? to approve/ });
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

/* At a cashier's till the line shows the jobs that fit whole, then "+N more". The two reads are answered here, so there can be nine jobs. */

const waiting = (count: number, more = false) => ({ count, more });
const NINE = {
  recount: waiting(9, true), requestsToOrder: waiting(4), deliveriesDue: waiting(2), heldDeliveries: waiting(2),
  countsToReview: waiting(1), requestsToApprove: waiting(2), transfersArriving: waiting(1), expiredLots: waiting(3),
};
const TWO = { deliveriesDue: waiting(2), recount: waiting(4) };
/** The order the nine are shown in, by where each one opens. */
const ORDER = [
  /orderFilter=due/, /job=expired/, /view=transfers/, /requestFilter=awaiting_approval/, /stock\/counts/,
  /tab=holds/, /requestFilter=approved/, /view=low-stock/, /view=recount/,
];

async function answer(page: Page, summary: object, low: object | null) {
  await page.route("**/__checkout-fixture", (route) => {
    const body = route.request().postData() ?? "";
    if (body.includes("commerce/stockToday:summary")) return route.fulfill({ json: { value: summary } });
    if (body.includes("commerce/stockToday:lowStock")) return route.fulfill({ json: { value: low } });
    return route.continue();
  });
}

const line = (page: Page) => page.locator("div > nav").filter({ has: page.locator("[aria-hidden=true] span") }).filter({ has: page.locator("a[href*='/admin/stock/']") }).first();
const till = (locale = "en") => `/tests/browser/stock.html?${new URLSearchParams({ path: "/admin/checkout", as: "receiver", till: "1", locale })}`;
const moreButton = (page: Page) => line(page).locator("button[aria-expanded]");

/** Every link and the button lie whole inside the line, on one row, with no "·" left hanging. */
async function expectWhole(page: Page) {
  const nav = (await line(page).boundingBox())!;
  expect(nav.height).toBe(44);
  for (const item of await line(page).locator("a, button").all()) {
    const box = (await item.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(nav.x + nav.width + 0.5);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.y).toBe(nav.y);
    expect(await item.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  }
  const row = await line(page).locator("ul").first().innerText();
  expect(row.trim()).not.toMatch(/·$/);
}

for (const width of [390, 1280]) {
  for (const locale of ["en", "de"]) {
    test(`nine jobs: what fits whole, then the rest behind one button (${width} px, ${locale})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await answer(page, NINE, waiting(5));
      // Nothing may paint more links than end up in the row: no flash of all nine.
      await page.addInitScript(() => {
        const seen = window as unknown as { most: number };
        seen.most = 0;
        const sample = () => {
          seen.most = Math.max(seen.most, document.querySelectorAll("div > nav.relative a[href*='/admin/stock/']").length);
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      await page.goto(till(locale));
      await expect(moreButton(page)).toBeVisible();
      await expectWhole(page);
      await noSideways(page);
      const links = line(page).locator("a");
      const fitted = await links.count();
      expect(fitted).toBeGreaterThanOrEqual(width === 390 ? 1 : 4);
      expect(fitted).toBeLessThan(9);
      await expect(moreButton(page)).toContainText(`+${9 - fitted}`);
      expect(await page.evaluate(() => (window as unknown as { most: number }).most)).toBe(fitted);
      // There was no room for one more: the space left is less than the next job needs.
      const nav = (await line(page).boundingBox())!;
      const button = (await moreButton(page).boundingBox())!;
      const firstRow = await Promise.all((await links.all()).map(async (link) => [await link.innerText(), await link.boundingBox()]));

      if (width < 768) await moreButton(page).tap();
      else await moreButton(page).click();
      await expect(links).toHaveCount(9);
      await expect(moreButton(page)).toHaveCount(0);
      for (const [index, href] of ORDER.entries()) await expect(links.nth(index)).toHaveAttribute("href", href);
      // The first row stays put; the rest open under it, each whole.
      for (const [index, [text, box]] of firstRow.entries()) {
        await expect(links.nth(index)).toHaveText(text as string);
        expect(await links.nth(index).boundingBox()).toEqual(box);
      }
      for (let index = fitted; index < 9; index++) {
        const box = (await links.nth(index).boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(nav.y + 44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(nav.x + nav.width + 0.5);
      }
      const next = (await links.nth(fitted).boundingBox())!;
      expect(next.width + 24).toBeGreaterThan(nav.x + nav.width - (button.x + button.width));
      await expect(links.nth(fitted)).toBeFocused();
      await noSideways(page);
    });

    test(`two jobs show in full, with no button (${width} px, ${locale})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await answer(page, TWO, null);
      await page.goto(till(locale));
      await expect(line(page).locator("a")).toHaveCount(2);
      await expect(moreButton(page)).toHaveCount(0);
      await expectWhole(page);
      await noSideways(page);
    });
  }
}

// First in the row, a job may wrap inside it but not spill out: "held goods" runs long in some languages.
for (const locale of locales) {
  test(`held goods first in the line fits a phone (${locale})`, async ({ page }) => {
    await answer(page, { heldDeliveries: waiting(9, true), requestsToOrder: waiting(9, true) }, null);
    await page.goto(till(locale));
    await page.locator("[data-signed-in=receiver]").waitFor();
    await expect(line(page).getByRole("link").first()).toHaveAttribute("href", /tab=holds/);
    await expectWhole(page);
  });
}

test("the line refits when the phone turns and when the language is longer", async ({ page }) => {
  await answer(page, NINE, waiting(5));
  await page.goto(till());
  await page.locator("[data-signed-in=receiver]").waitFor();
  await expect(moreButton(page)).toBeVisible();
  const upright = await line(page).locator("a").count();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => line(page).locator("a").count()).toBeGreaterThan(upright);
  await expectWhole(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => line(page).locator("a").count()).toBe(upright);
  await page.evaluate(() => (window as unknown as { stockFixture: { locale(next: string): Promise<void> } }).stockFixture.locale("de"));
  await expect(line(page)).toContainText("Lieferungen");
  await expectWhole(page);
});

for (const [name, jobs, buttons] of [
  ["alone", { deliveriesDue: { ...waiting(9, true), theirs: true } }, 0],
  ["beside the button", { expiredLots: waiting(9, true), recount: waiting(4) }, 1],
] as const) {
  test(`a first job too long for a narrow phone wraps inside its row instead of being cut (${name})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await answer(page, jobs, null);
    await page.goto(till("de"));
    const first = line(page).locator("a").first();
    await expect(first).toBeVisible();
    await expect(moreButton(page)).toHaveCount(buttons);
    const lines = () => first.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
    });
    expect(await lines()).toBe(2);
    await expectWhole(page);
    await noSideways(page);
  });
}

test("the keyboard reaches only what is shown, and after the button what it opened", async ({ page }) => {
  await answer(page, NINE, waiting(5));
  await page.goto(till());
  await page.locator("[data-signed-in=receiver]").waitFor();
  await expect(moreButton(page)).toBeVisible();
  const links = line(page).locator("a");
  const fitted = await links.count();
  // Nothing else in the line can take focus, shown or hidden.
  await expect(line(page).locator("a, button, input, [tabindex]")).toHaveCount(fitted + 1);
  await links.first().focus();
  for (let index = 1; index < fitted; index++) {
    await page.keyboard.press("Tab");
    await expect(links.nth(index)).toBeFocused();
    await expect(links.nth(index)).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press("Tab");
  await expect(moreButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(links.nth(fitted)).toBeFocused();
  for (let index = fitted + 1; index < 9; index++) {
    await page.keyboard.press("Tab");
    await expect(links.nth(index)).toBeFocused();
    await expect(links.nth(index)).toBeInViewport({ ratio: 1 });
  }
});
