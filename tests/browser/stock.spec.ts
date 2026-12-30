import { expect, test, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";
import { readingTheSheet } from "./helpers/opened-sheet";
import { rowAction } from "./helpers/row-menu";

/*
 * Today and every Stock page on the app's own server functions (stock-fixture.tsx): each page loads on a desk screen
 * and a phone, and one real write per page changes what the page shows.
 */
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
type StockWindow = { stockFixture: { as: (person: StockPerson, href?: string) => void } };

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});

async function open(page: Page, path: string, as: StockPerson = "lead", scenario = "day") {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as, scenario })}`);
  // The server compiles the Convex functions for the first database it seeds: give it the whole test timeout.
  await page.locator(`[data-signed-in=${as}]`).waitFor();
}
/** Someone else signs in on the same database, on `href`. */
async function switchTo(page: Page, person: StockPerson, href: string) {
  await page.evaluate(([person, href]) => (window as unknown as StockWindow).stockFixture.as(person, href), [person, href] as const);
  await expect(page.locator(`[data-signed-in=${person}]`)).toBeVisible();
}
const main = (page: Page) => page.locator("main");
const sidebarLink = (page: Page, name: string) => page.locator("[data-sidebar=sidebar]").getByRole("link", { name, exact: true });
/** The Balances row of one item, by its SKU. */
async function balanceRow(page: Page, search: string, sku: string) {
  await page.getByLabel("Search catalog by name or SKU").fill(search);
  return page.getByRole("row").filter({ hasText: sku });
}
const sidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Incoming transfers: tabs on a desk screen, behind Filters on a phone. */
async function showIncoming(page: Page) {
  if (page.viewportSize()?.width !== PHONE.width) return page.getByRole("tab", { name: "Incoming" }).click();
  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByRole("combobox", { name: "Transfer direction" }).click();
  await page.getByRole("option", { name: "Incoming" }).click();
  await page.getByRole("button", { name: "Done" }).click();
}

/** Every page, how to reach it from `path`, and something only its loaded data can show. */
const PAGES: { name: string; path: string; go?: (page: Page) => Promise<void>; shows: string | RegExp }[] = [
  { name: "Today", path: "/admin", shows: "Sat 7 Nov" },
  { name: "Balances", path: "/admin/stock", shows: "SPA-OIL-LEM" },
  { name: "Counts", path: "/admin/stock/counts", shows: "Review" },
  { name: "Activity", path: "/admin/stock/activity", shows: "Lemongrass soy candle · 180 g" },
  { name: "Valuation", path: "/admin/stock/valuation", shows: "฿188,472.00" },
  { name: "Products", path: "/admin/stock/products", shows: "Lemongrass massage oil" },
  { name: "Purchasing", path: "/admin/stock/purchasing?tab=orders", shows: "Andaman Linen Supply" },
  { name: "Transfers & Lots", path: "/admin/stock/expansion", go: showIncoming, shows: "In transit" },
  { name: "Order", path: "/admin/stock/purchasing?tab=orders", go: (page) => page.getByRole("link", { name: /^PO-/ }).last().click(), shows: "LIN-TWB-WHI" },
  { name: "Receipt", path: "/admin/stock/purchasing?tab=receipts", go: (page) => page.getByRole("link", { name: /^GR-/ }).first().click(), shows: "DN-4404" },
  { name: "Count", path: "/admin/stock/counts", go: (page) => main(page).getByRole("link", { name: "Review" }).click(), shows: "Tonic water" },
];
for (const [size, viewport] of [["desk", DESKTOP], ["phone", PHONE]] as const) {
  test.describe(size, () => {
    test.use({ viewport });
    for (const { name, path, go, shows } of PAGES) {
      test(`${name} loads without errors or sideways scroll`, async ({ page }) => {
        await open(page, path);
        await go?.(page);
        await expect(main(page).getByText(shows).filter({ visible: true }).first()).toBeVisible();
        expect(await sidewaysScroll(page)).toBe(0);
        expect(errors).toEqual([]);
      });
    }
  });
}

test("someone without a stock role reads on Transfers & Lots whom to ask", async ({ page }) => {
  await open(page, "/admin/stock/expansion", "none");
  await expect(main(page).getByText("Ask an owner to grant branch stock access.")).toBeVisible();
});

test.describe("one real write per page", () => {
  test.use({ viewport: DESKTOP });

  test("Balances: a lead writes off two damaged units", async ({ page }) => {
    await open(page, "/admin/stock/balances");
    const row = await balanceRow(page, "reed diffuser", "RET-DIF-100");
    await expect(row).toContainText("11 piece");
    await rowAction(row, "Write off", { press: "click" });
    await page.getByLabel("Units", { exact: true }).fill("2");
    await page.getByText("Damaged", { exact: true }).click();
    await readingTheSheet(page.getByRole("button", { name: "Write off 2" }));
    await page.getByRole("button", { name: "Write off 2" }).click();
    await expect(row).toContainText("9 piece");
  });

  test("Purchasing: a receiver posts the delivery due today", async ({ page }) => {
    await open(page, "/admin/stock/purchasing?tab=orders", "receiver");
    await page.getByRole("button", { name: "Receive delivery" }).click();
    await page.getByRole("button", { name: /Andaman Linen Supply/ }).click();
    await page.getByRole("button", { name: "Receive all remaining" }).click();
    await page.getByRole("button", { name: "Receive 48 units" }).click();
    await expect(page).toHaveURL(/receipts/);
    await sidebarLink(page, "Balances").click();
    await expect(await balanceRow(page, "bath towel", "LIN-TWB-WHI")).toContainText("108 piece");
  });

  test("Purchasing: an approver approves a request, and the buyer sees it", async ({ page }) => {
    await open(page, "/admin/stock/purchasing?tab=requests", "approver");
    const link = page.getByRole("link", { name: /^PR-/ });
    const reference = await link.innerText();
    await link.click();
    await expect(main(page).getByText("Awaiting approval")).toBeVisible();
    const request = new URL(page.url()).searchParams.get("path")!;
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await readingTheSheet(page.getByRole("button", { name: "Approve request" }));
    await page.getByRole("button", { name: "Approve request" }).click();
    await expect(main(page).getByText("Purchase request approved.")).toBeVisible();
    await switchTo(page, "buyer", request);
    await expect(main(page).getByText(reference)).toBeVisible();
    await expect(main(page).getByText("Approved", { exact: true }).first()).toBeVisible();
  });

  test("Activity: a lead corrects this morning's wrong adjustment", async ({ page }) => {
    await open(page, "/admin/stock/activity");
    await page.getByRole("button", { name: /^Correct Lemongrass soy candle/ }).first().click();
    await page.getByRole("button", { name: "Posted against wrong SKU" }).click();
    await page.getByRole("button", { name: "Put back 5" }).click();
    await expect(page.getByRole("row").filter({ hasText: "Posted against wrong SKU" }).filter({ hasText: "RET-CND-LEM" })).toContainText("+5");
  });

  test("Transfers & Lots: the requester drafts a transfer and the buyer sends it", async ({ page }) => {
    await open(page, "/admin/stock/expansion", "requester");
    await page.getByRole("button", { name: "New transfer" }).click();
    await page.getByRole("button", { name: "Add item" }).click();
    await page.getByLabel("Search items by name or SKU").fill("bath towel");
    await page.getByRole("button", { name: /^Bath towel/ }).click();
    await page.getByRole("button", { name: "Add 1 item" }).click();
    await page.getByLabel("Quantity", { exact: true }).fill("12");
    await page.getByRole("button", { name: "Create transfer draft" }).click();
    const transfer = page.getByRole("dialog", { name: /^TR-/ });
    await expect(transfer.getByText("Draft", { exact: true })).toBeVisible();
    await switchTo(page, "buyer", "/admin/stock/expansion");
    await main(page).getByRole("button", { name: "Open" }).click();
    await readingTheSheet(page.getByRole("button", { name: "Send transfer" }));
    await page.getByRole("button", { name: "Send transfer" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Send transfer" }).click();
    await expect(transfer.getByText("In transit", { exact: true })).toBeVisible();
    await transfer.getByRole("button", { name: "Close" }).first().click();
    await sidebarLink(page, "Balances").click();
    await expect(await balanceRow(page, "bath towel", "LIN-TWB-WHI")).toContainText("72 piece");
  });

  test("Counts: a new count's lines are prepared by the scheduled job", async ({ page }) => {
    await open(page, "/admin/stock/counts", "lead", "stocktake");
    await page.getByRole("button", { name: "Start a count" }).first().click();
    await readingTheSheet(page.getByRole("button", { name: "Start count", exact: true }));
    await page.getByRole("button", { name: "Start count", exact: true }).click();
    await expect(main(page).getByText("0 of 100 counted")).toBeVisible();
  });
});

test("links and Back move between pages on the same database", async ({ page }) => {
  await open(page, "/admin/today", "receiver");
  await sidebarLink(page, "Stock").click();
  await page.getByRole("tab", { name: "Needs recount 4" }).click();
  await page.getByRole("checkbox", { name: "Select all visible items" }).click();
  await page.getByRole("button", { name: "Count selected" }).click();
  // `all()` takes what is there now, so wait for the sheet's four boxes first.
  await expect(page.getByLabel(/^Counted quantity for/)).toHaveCount(4);
  for (const input of await page.getByLabel(/^Counted quantity for/).all()) await input.fill("20");
  await page.getByRole("button", { name: "Shelf recount" }).click();
  // Past the half second in which a second tap is ignored once a difference shows.
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /^Post 4 counts/ }).click();
  await expect(page.getByRole("tab", { name: "Needs recount", exact: true })).toBeVisible();
  await sidebarLink(page, "Activity").click();
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("tab", { name: "Needs recount", exact: true })).toBeVisible();
});

test("someone with no stock role is told so, and a new shop has nothing to show", async ({ page }) => {
  await open(page, "/admin/stock/balances", "none");
  await expect(main(page).getByText("Stock access required")).toBeVisible();
  await open(page, "/admin/stock/products", "lead", "empty");
  await expect(main(page).getByRole("row")).toHaveCount(0);
  await expect(main(page).getByRole("heading", { name: "Products" })).toBeVisible();
});
