import { expect, test, type Locator, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";
import { readingTheSheet } from "./helpers/opened-sheet";

/*
 * Transfers and lots on a phone, on the app's own server functions (stock-fixture.tsx). 24 sarongs are on their way
 * from Phuket, and lot AG-1125 of the aloe gel (5 units) has expired. `taps` counts every tap a job takes from its page.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const errors: string[] = [];
let taps = 0;
test.beforeEach(({ page }) => {
  errors.length = 0;
  taps = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});
test.afterEach(() => { expect(errors).toEqual([]); });

async function open(page: Page, path: string, as: StockPerson = "owner") {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as })}`);
  await page.locator(`[data-signed-in=${as}]`).waitFor();
}
/** One tap, on something big enough for a thumb and without sideways scroll around it. */
async function tap(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  expect(Math.round(box.height), await target.innerText()).toBeGreaterThanOrEqual(44);
  expect(await target.page().evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await target.tap();
  taps += 1;
}
const button = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: true });
const option = (page: Page, name: string) => page.locator("label").filter({ hasText: name }).filter({ has: page.getByRole("radio") });
const toast = (page: Page) => page.locator("main").getByTestId("toast").filter({ visible: true }).filter({ hasText: /\S/ });
const asked = (page: Page) => page.getByRole("alertdialog");

/** A new transfer with the bath towel (84 in stock). */
async function startWithTowels(page: Page) {
  await tap(button(page, "New transfer"));
  await tap(button(page, "Add item"));
  await page.getByLabel("Search items by name or SKU").fill("bath towel");
  // The list has narrowed to it.
  await expect(button(page, /^Coconut massage oil/)).toHaveCount(0);
  await expect(button(page, /^Bath towel/)).toHaveCount(1);
  await tap(button(page, /^Bath towel/));
  await tap(button(page, "Add 1 item"));
}

test("a transfer on its way: the list opens on it, and receiving all of it is one button and a yes", async ({ page }) => {
  await open(page, "/admin/stock/expansion");
  await expect(page.getByText("Incoming · In transit")).toBeVisible();
  await tap(button(page, "Receive"));
  await readingTheSheet(button(page, "Receive all 24"));
  await tap(button(page, "Receive all 24"));
  await expect(asked(page)).toContainText("Receive 24 units?");
  await tap(button(asked(page), "Receive 24"));
  await expect(toast(page)).toContainText("24 units received");
  expect(taps).toBe(3);
});

test("Cancel in the question goes back to the sheet", async ({ page }) => {
  await open(page, "/admin/stock/expansion");
  await tap(button(page, "Receive"));
  await readingTheSheet(button(page, "Receive all 24"));
  await tap(button(page, "Receive all 24"));
  await tap(button(asked(page), "Cancel"));
  await expect(asked(page)).toHaveCount(0);
  await expect(button(page, "Receive all 24")).toBeVisible();
});

test("receive short: 22 came, 2 are lost, and the transfer closes in one post", async ({ page }) => {
  await open(page, "/admin/stock/expansion");
  await tap(button(page, "Receive"));
  await readingTheSheet(button(page, "Receive all 24"));
  await page.getByLabel(/^Receive now/).fill("22");
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await tap(option(page, "Lost"));
  await tap(button(page, "Receive 22, close 2 short"));
  await tap(button(asked(page), "Receive 22, close 2 short"));
  await expect(toast(page)).toContainText("Received 22, closed 2 short");
  expect(taps).toBe(4);
});

test("a receiver who doesn't lead leaves the missing units open", async ({ page }) => {
  await open(page, "/admin/stock/expansion", "receiver");
  await tap(button(page, "Receive"));
  await readingTheSheet(button(page, "Receive all 24"));
  await page.getByLabel(/^Receive now/).fill("22");
  await expect(page.getByText("2 units stay open. A stock lead can close them.")).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(0);
  await tap(button(page, "Receive 22, leave 2 open"));
  await tap(button(asked(page), "Receive 22"));
  // The sheet stays: two are still on their way.
  await expect(button(page, "Receive all 2")).toBeVisible();
});

test("create and send: one sheet, one yes, and it is in transit", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=transfers&direction=origin");
  await startWithTowels(page);
  await page.getByLabel("Quantity", { exact: true }).fill("12");
  await tap(button(page, "Create & send"));
  await expect(asked(page)).toContainText("Send 12 units to Phuket?");
  await expect(asked(page)).toContainText("1 item · 12 units");
  await tap(button(asked(page), "Send 12 units"));
  await expect(toast(page)).toContainText("12 units sent to Phuket");
  await expect(page.getByRole("row").filter({ hasText: "Phuket" })).toContainText("In transit");
  expect(taps).toBe(6);
});

test("a refused send keeps the one draft and says why", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=transfers&direction=origin");
  await startWithTowels(page);
  await page.getByLabel("Quantity", { exact: true }).fill("500");
  await tap(button(page, "Create & send"));
  await tap(button(asked(page), "Send 500 units"));
  await expect(page.getByText(/^Draft saved, not sent\. .*84 dispatchable/)).toBeVisible();
  // The refusal itself, as the fixture's server answers it.
  expect(errors.splice(0)).toEqual([expect.stringContaining("status of 500")]);
  await page.getByLabel("Quantity", { exact: true }).fill("10");
  await tap(button(page, "Create & send"));
  await tap(button(asked(page), "Send 10 units"));
  await expect(toast(page)).toContainText("10 units sent to Phuket");
  await expect(page.getByRole("row").filter({ hasText: "Phuket" })).toHaveCount(1);
});

test("write off from a lot, then Undo puts the unit back in that lot", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots&expiry=expired", "lead");
  await tap(button(page.getByRole("listitem").filter({ hasText: "AG-1125" }), "View lots"));
  const lot = page.getByRole("row").filter({ hasText: "AG-1125" });
  await tap(button(lot, "Write off lot AG-1125"));
  await readingTheSheet(page.getByRole("dialog").getByRole("button", { name: /^Write off/ }));
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await tap(option(page, "Damaged"));
  await tap(button(page, "Write off 1 unit"));
  await expect(toast(page)).toContainText("1 unit of AG-1125 written off");
  expect(taps).toBe(4);
  const onHand = lot.locator('[data-label="On hand"]');
  await expect(onHand).toHaveText("4");
  await button(toast(page), "Undo").click();
  await expect(onHand).toHaveText("5");
  await expect(toast(page)).toHaveCount(0);
});

test("fix a wrong expiry date from the expiry list", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots", "lead");
  await tap(button(page, "Fix date · TS-1126"));
  await expect(page.getByTestId("fix-expiry")).toContainText("Date printed on the box");
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await tap(page.getByLabel("Date printed on the box"));
  await page.getByRole("gridcell").getByRole("button").filter({ hasText: /^28$/ }).first().tap();
  taps += 1;
  await tap(option(page, "Typed wrong"));
  await tap(button(page, "Save new date"));
  await expect(toast(page)).toContainText("Date fixed · TS-1126");
  await expect(page.getByRole("listitem").filter({ hasText: "TS-1126" })).toContainText("28 Nov");
  expect(taps).toBe(5);
});

test("a link to a new transfer opens it with that item, lots and all: one yes from there", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots&expiry=expired");
  await button(page.getByRole("listitem").filter({ hasText: "AG-1125" }), "View lots").tap();
  await expect(page).toHaveURL(/variantId/);
  const variantId = new URLSearchParams(new URL(page.url()).searchParams.get("path")!.split("?")[1]).get("variantId")!;
  await page.evaluate((href) => (window as unknown as { stockFixture: { as: (person: string, href: string) => void } }).stockFixture.as("owner", href),
    `/admin/stock/expansion?view=transfers&newTransferVariantId=${variantId}`);
  await expect(page.getByRole("dialog")).toContainText("Aloe vera gel");
  await expect(page).not.toHaveURL(/newTransferVariantId/);
  await readingTheSheet(button(page, "Create & send"));
  await page.getByLabel("Quantity", { exact: true }).fill("6");
  await tap(button(page, "Create & send"));
  await tap(button(asked(page), "Send 6 units"));
  await expect(toast(page)).toContainText("6 units sent to Phuket");
  expect(taps).toBe(2);
});

test("someone who doesn't lead sees who counts lots, and no form", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots&expiry=expired", "receiver");
  await expect(button(page, /^Fix date/)).toHaveCount(0);
  await tap(button(page.getByRole("listitem").filter({ hasText: "AG-1125" }), "View lots"));
  await expect(page.getByText("A stock lead counts and adjusts lots. If a number looks wrong, tell them.")).toBeVisible();
  await expect(button(page, /^Write off lot/)).toHaveCount(0);
});

test("a wrong year on an expiry date: open the date, choose the year, choose the day", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots", "lead");
  await tap(button(page, "Fix date · TS-1126"));
  const field = page.getByLabel("Date printed on the box");
  await tap(field);
  const year = page.getByRole("combobox", { name: "year" });
  expect((await year.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The keyboard reaches the list from the days.
  await page.keyboard.press("Shift+Tab");
  for (let i = 0; i < 2 && !(await year.evaluate((node) => node === document.activeElement)); i += 1) await page.keyboard.press("Shift+Tab");
  await expect(year).toBeFocused();
  const now = Number(await year.inputValue());
  // The phone's own list: one tap to open it, one on the year.
  await year.selectOption(String(now + 1));
  taps += 2;
  await expect(page.getByRole("grid")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await tap(page.getByRole("gridcell").getByRole("button").filter({ hasText: /^15$/ }).first());
  await expect(page.getByTestId("fix-expiry")).toBeVisible();
  await expect(field).toContainText(String(now + 1));
  await tap(option(page, "Typed wrong"));
  await tap(button(page, "Save new date"));
  await expect(toast(page)).toContainText("Date fixed · TS-1126");
  expect(taps).toBe(7);
});

test("a box in hand: type its lot code and go to the lot", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots", "lead");
  const code = page.getByLabel("Find a lot by code");
  await tap(code);
  await code.fill("zz-nothing");
  await expect(page.getByRole("status").filter({ hasText: "zz-nothing" })).toBeVisible();
  await code.fill("AG-11");
  await tap(button(page, /^AG-1125/));
  await expect(page).toHaveURL(/lotId/);
  await expect(code).toHaveValue("");
  // The lot is selected, ready to count.
  await expect(page.locator("#lot-select")).toContainText("AG-1125");
  expect(taps).toBe(2);
});

for (const person of ["receiver", "buyer", "requester", "approver", "lead"] as const) {
  test(`searching a lot code and picking it opens the item's lots: ${person}`, async ({ page }) => {
    await open(page, "/admin/stock/expansion?view=lots", person);
    await page.getByLabel("Find a lot by code").fill("ag-11");
    await tap(button(page, /^AG-1125/));
    await expect(page).toHaveURL(/lotId/);
    await expect(page.getByRole("row").filter({ hasText: "AG-1125" })).toBeVisible();
    if (person === "lead") await expect(page.locator("#lot-select")).toContainText("AG-1125");
  });
}

test("a lot written off to nothing is found by its code and selected, ready to count", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots&expiry=expired", "lead");
  await tap(button(page.getByRole("listitem").filter({ hasText: "AG-1125" }), "View lots"));
  await tap(button(page.getByRole("row").filter({ hasText: "AG-1125" }), "Write off lot AG-1125"));
  await readingTheSheet(page.getByRole("dialog").getByRole("button", { name: /^Write off/ }));
  await page.getByRole("dialog").getByRole("textbox").first().fill("5");
  await tap(option(page, "Damaged"));
  await tap(button(page, "Write off 5 units"));
  await expect(page.getByRole("row").filter({ hasText: "AG-1125" })).toHaveCount(0);
  await page.getByLabel("Find a lot by code").fill("AG-1125");
  await tap(button(page, /^AG-1125/));
  await expect(page).toHaveURL(/lotId/);
  await expect(page.locator("#lot-select")).toContainText("AG-1125 · 0 on hand");
});

test("a new-transfer link for an item that can't be transferred says so", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=transfers&newTransferVariantId=gone");
  await expect(page.getByRole("dialog")).toContainText("That item is archived");
});

test("picking the lot the page already opened on selects it again, asking first when something is typed", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots", "lead");
  const pick = async () => {
    await page.getByLabel("Find a lot by code").fill("AG-1125");
    await tap(button(page, /^AG-1125/));
  };
  const select = page.locator("#lot-select");
  const another = async () => {
    await select.tap();
    await page.getByRole("option", { name: /^AG-0626/ }).tap();
    await expect(select).toContainText("AG-0626");
  };
  await pick();
  await expect(select).toContainText("AG-1125");
  await another();
  await pick();
  await expect(select).toContainText("AG-1125");
  // With a count typed, the pick asks; keeping the work leaves it alone.
  await another();
  const quantity = page.getByLabel("Counted quantity on shelf");
  await quantity.fill("3");
  await pick();
  await tap(button(asked(page), "Keep editing"));
  await expect(select).toContainText("AG-0626");
  await expect(quantity).toHaveValue("3");
  await pick();
  await tap(button(asked(page), "Discard"));
  await expect(select).toContainText("AG-1125");
  await expect(quantity).toHaveValue("");
});

test("after a reload of an emptied lot's link, picking it selects it", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots&expiry=expired", "lead");
  await tap(button(page.getByRole("listitem").filter({ hasText: "AG-1125" }), "View lots"));
  await tap(button(page.getByRole("row").filter({ hasText: "AG-1125" }), "Write off lot AG-1125"));
  await readingTheSheet(page.getByRole("dialog").getByRole("button", { name: /^Write off/ }));
  await page.getByRole("dialog").getByRole("textbox").first().fill("5");
  await tap(option(page, "Damaged"));
  await tap(button(page, "Write off 5 units"));
  await page.getByLabel("Find a lot by code").fill("AG-1125");
  await tap(button(page, /^AG-1125/));
  await expect(page).toHaveURL(/lotId/);
  const select = page.locator("#lot-select");
  await expect(select).toContainText("AG-1125 · 0 on hand");
  // Opening the same link afresh, as a reload does: the code is not in it, so the empty lot is not selected.
  const href = new URL(page.url()).searchParams.get("path")!;
  await page.evaluate((path) => (window as unknown as { stockFixture: { as: (person: string, href: string) => void } }).stockFixture.as("lead", path), href);
  await expect(select).toContainText("Choose lot");
  await page.getByLabel("Find a lot by code").fill("AG-1125");
  await tap(button(page, /^AG-1125/));
  await expect(select).toContainText("AG-1125 · 0 on hand");
});

/** The second tap lands on the sheet's own button, which is where it falls for a row near the bottom right. */
async function doubleTap(page: Page, row: Locator, submit: Locator) {
  // The sheet is where it will be as soon as it opens, so the second tap really is that quick.
  await page.addStyleTag({ content: "*, *::before, *::after { animation: none !important; transition: none !important }" });
  await row.tap();
  await submit.tap();
}

test("a double tap on Write off opens the lot's sheet and posts nothing", async ({ page }) => {
  await open(page, "/admin/stock/expansion?view=lots&expiry=expired", "lead");
  await tap(button(page.getByRole("listitem").filter({ hasText: "AG-1125" }), "View lots"));
  const lot = page.getByRole("row").filter({ hasText: "AG-1125" });
  const submit = page.getByRole("dialog").getByRole("button", { name: "Write off 1 unit", exact: true });
  await doubleTap(page, button(lot, "Write off lot AG-1125"), submit);
  await expect(submit).toBeVisible();
  // No reason is picked for them, so nothing could post; the second tap doesn't even ask for one.
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
  await expect(toast(page)).toHaveCount(0);
  await readingTheSheet(submit);
  await tap(submit);
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("Choose a reason.");
});

test("a double tap on a transfer's Receive opens the sheet and asks nothing", async ({ page }) => {
  await open(page, "/admin/stock/expansion");
  const submit = button(page.getByRole("dialog"), "Receive all 24");
  await doubleTap(page, button(page, "Receive"), submit);
  await expect(submit).toBeVisible();
  await expect(asked(page)).toHaveCount(0);
  await readingTheSheet(submit);
  await tap(submit);
  await expect(asked(page)).toContainText("Receive 24 units?");
});
