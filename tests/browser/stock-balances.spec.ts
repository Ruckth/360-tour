import { expect, test, type Locator, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";
import { readingTheSheet } from "./helpers/opened-sheet";
import { moreActions, rowAction } from "./helpers/row-menu";

/* Quick stock tasks on Balances, on a phone, against the app's own server functions (stock-fixture.tsx). */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});
test.afterEach(() => expect(errors).toEqual([]));

async function open(page: Page, path: string, as: StockPerson = "lead") {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as })}`);
  await page.locator(`[data-signed-in=${as}]`).waitFor();
}
const row = (page: Page, sku: string) => page.getByRole("row").filter({ hasText: sku });
const find = async (page: Page, sku: string, as?: StockPerson) => {
  await open(page, `/admin/stock/balances?q=${sku}`, as);
  await expect(row(page, sku)).toHaveCount(1);
  return row(page, sku);
};
const toast = (page: Page) => page.getByTestId("toast").filter({ hasText: /./ });
const height = async (target: Locator) => (await target.boundingBox())!.height;

test("a lead writes off one damaged unit from the row, then undoes it", async ({ page }) => {
  const item = await find(page, "RET-DIF-100");
  await expect(item).toContainText("11 piece");
  await expect(moreActions(item)).toBeInViewport();
  // The number and the ⋯ beside it: a row has no other button.
  await expect(item.getByRole("button")).toHaveCount(2);
  for (const target of await item.getByRole("button").all()) expect(await height(target)).toBeGreaterThanOrEqual(44);
  await rowAction(item, "Write off");
  const sheet = page.getByRole("dialog", { name: /^Write off/ });
  await expect(sheet.getByRole("radio", { checked: true })).toHaveCount(0);
  await sheet.getByText("Damaged", { exact: true }).tap();
  await readingTheSheet(sheet.getByRole("button", { name: "Write off 1", exact: true }));
  await sheet.getByRole("button", { name: "Write off 1", exact: true }).tap();
  await expect(toast(page)).toContainText("11 → 10");
  await expect(item).toContainText("10 piece");
  await toast(page).getByRole("button", { name: "Undo" }).tap();
  await expect(item).toContainText("11 piece");

  // Both are in the item's history: the write-off stays, and its correction follows.
  await item.getByRole("button", { name: /Show the last movements/ }).tap();
  const history = page.getByRole("dialog", { name: /^On hand · 11/ });
  await expect(history.getByRole("listitem").first()).toContainText("+1");
  await expect(history.getByRole("listitem").nth(1)).toContainText("−1");
  expect(await history.getByRole("listitem").count()).toBeLessThanOrEqual(5);
  await expect(history.getByRole("link", { name: "All activity" })).toBeVisible();
});

test("rows hold still once they show: what sits above them is already there", async ({ page }) => {
  await page.addInitScript(() => {
    const tops: number[] = [];
    Object.assign(window, { rowTops: tops });
    const look = () => {
      const item = [...document.querySelectorAll("tr")].find((line) => line.textContent?.includes("RET-DIF-100"));
      if (item) tops.push(Math.round(item.getBoundingClientRect().top));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await find(page, "RET-DIF-100");
  await expect(page.getByTestId("expired-lots-card")).toBeVisible();
  await expect(page.getByRole("tab", { name: /^All branches/ })).toBeVisible();
  await page.waitForTimeout(300);
  expect(new Set(await page.evaluate(() => (window as unknown as { rowTops: number[] }).rowTops)).size).toBe(1);
});

test("a double tap on Write off in a row's ⋯ opens the sheet and asks nothing", async ({ page }) => {
  const item = await find(page, "RET-DIF-100");
  await moreActions(item).tap();
  const choice = page.getByRole("menuitem", { name: "Write off", exact: true });
  await expect(choice).toBeInViewport();
  const box = (await choice.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const sheet = page.getByRole("dialog", { name: /^Write off/ });
  await page.touchscreen.tap(point.x, point.y);
  const submit = sheet.getByRole("button", { name: "Write off 1", exact: true });
  await expect(submit).toBeInViewport();
  // A second tap at once, on the sheet's own button.
  await submit.tap();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("Choose a reason.")).toHaveCount(0);
});

test("a lead changes the reorder point from the ⋯ menu, then undoes it", async ({ page }) => {
  const item = await find(page, "SPA-OIL-LEM");
  const menu = () => item.getByRole("button", { name: /^More actions/ });
  await menu().tap();
  await page.getByRole("menuitem", { name: "Reorder point · 10" }).tap();
  const dialog = page.getByRole("dialog", { name: "Reorder point" });
  await dialog.getByRole("textbox").fill("15");
  await dialog.getByRole("button", { name: "Save 15" }).tap();
  await expect(toast(page)).toContainText("set to 15");
  // Focus is back on the row's ⋯, though the item that opened the dialog went with its menu.
  await expect(menu()).toBeFocused();
  await toast(page).getByRole("button", { name: "Undo" }).tap();
  await expect(toast(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await menu().tap();
  await expect(page.getByRole("menuitem", { name: "Reorder point · 10" })).toBeVisible();
});

test("each role's ⋯ menu holds only what it can do", async ({ page }) => {
  const menuOf = async (as: StockPerson) => {
    const item = await find(page, "LIN-TWB-WHI", as);
    await item.getByRole("button", { name: /^More actions/ }).tap();
    // allInnerTexts doesn't wait: read once the menu is there.
    await expect(page.getByRole("menuitem").first()).toBeVisible();
    return page.getByRole("menuitem").allInnerTexts();
  };
  expect(await menuOf("lead")).toEqual(["Write off", "Reorder point · 40", "Add stock back", "Activity", "Bins"]);
  expect(await menuOf("receiver")).toEqual(["Count", "Receive delivery", "Activity", "Bins"]);
  expect(await menuOf("requester")).toEqual(["Transfer", "Request more", "Activity", "Bins"]);
  await page.getByRole("menuitem", { name: "Transfer" }).tap();
  await expect(page.getByRole("dialog", { name: "New branch transfer" })).toContainText("LIN-TWB-WHI");
});

test("the recount link opens the count for a receiver and says who counts to a lead", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=recount&job=count", "receiver");
  const sheet = page.getByRole("dialog", { name: /^Count stock/ });
  await expect(sheet.getByRole("button", { name: "Post count" })).toBeVisible();
  const counts = await sheet.getByLabel(/^Counted quantity for/).all();
  expect(counts).toHaveLength(4);
  // Blind by default: nothing expected shows before staff type.
  await expect(sheet.getByLabel("Hidden in blind count")).toHaveCount(4);
  // Nor on the list behind the sheet, which the link opened straight over.
  await expect(page.getByText("on hand", { exact: true })).toHaveCount(0);
  // All four fit one screen: the first is ready to type in, and the keyboard's Next key goes to the one after.
  await expect(counts[3]).toBeInViewport();
  for (const count of counts) {
    await expect(count).toBeFocused();
    await page.keyboard.type("6");
    // While this field is being typed, its expected number stays hidden.
    await expect(sheet.getByLabel("Hidden in blind count")).toHaveCount(4 - counts.indexOf(count));
    if (count !== counts[3]) await page.keyboard.press("Enter");
  }
  await sheet.getByRole("button", { name: "Shelf recount" }).tap();
  // Past the half second in which a second tap is ignored once a difference shows.
  await page.waitForTimeout(600);
  await sheet.getByRole("button", { name: /^Post 4 counts/ }).tap();
  await expect(toast(page)).toContainText("4 items counted");
  await expect(page.getByText("0 items need a recount at Koh Samui")).toBeVisible();
  await expect(toast(page).getByRole("button", { name: "Undo" })).toHaveCount(0);

  await open(page, "/admin/stock/balances?view=recount&job=count", "lead");
  await expect(page.getByText("Receivers post these counts")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).not.toHaveURL(/job/);
});

test("a receiver posts the two they counted, and the others stay flagged", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=recount&job=count", "receiver");
  const sheet = page.getByRole("dialog", { name: /^Count stock/ });
  const counts = sheet.getByLabel(/^Counted quantity for/);
  await expect(sheet.getByRole("button", { name: "Post count" })).toBeDisabled();
  await counts.first().fill("999");
  await expect(sheet.getByText("3 not counted stay flagged")).toBeVisible();
  await counts.nth(1).fill("999");
  // Tapping Post straight from the field: the numbers show and the reason is asked, with nothing posted.
  // Past the half second after the first line's difference showed, when a tap on Post is ignored.
  await page.waitForTimeout(600);
  await sheet.getByRole("button", { name: /^Post 2 counts/ }).tap();
  await expect(sheet.getByRole("alert")).toContainText("Say why the count is different.");
  await expect(sheet.getByLabel("Hidden in blind count")).toHaveCount(2);
  await sheet.getByRole("button", { name: "Shelf recount" }).tap();
  // Past the half second in which a second tap is ignored once a difference shows.
  await page.waitForTimeout(600);
  await expect(sheet.getByText("2 not counted stay flagged · 2 differ")).toBeVisible();
  await sheet.getByRole("button", { name: "Post 2 counts", exact: true }).tap();
  await expect(toast(page)).toContainText("2 items counted");
  await expect(page.getByRole("tab", { name: "Needs recount 2" })).toBeVisible();
});

test("Count mode shows the expected number only after an item is left", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=recount", "receiver");
  await page.getByRole("button", { name: "Count mode" }).tap();
  const mode = page.getByRole("dialog", { name: /^Count mode/ });
  const field = mode.getByRole("textbox", { name: "Shelf count" });
  await field.fill("999");
  await expect(mode.getByText(/Expected on shelf/)).toHaveCount(0);
  await mode.getByRole("button", { name: "Next" }).tap();
  await expect(mode).toHaveAccessibleName("Count mode · 2 of 4");
  await expect(field).toBeFocused();
  await mode.getByRole("button", { name: "Back" }).tap();
  await expect(mode.getByText(/Expected on shelf/)).toBeVisible();
});

test("low items are requested where they are listed", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=low-stock", "requester");
  const requestAll = page.getByRole("button", { name: /^Request (all )?\d/ });
  await requestAll.tap();
  const submit = page.getByRole("dialog", { name: /^Request stock/ }).getByRole("button", { name: /submit/i });
  await readingTheSheet(submit);
  await submit.tap();
  await expect(toast(page)).toContainText("Request saved");
  await expect(page).toHaveURL(/view%3Dlow-stock|view=low-stock/);
  // Asked once, so the page doesn't offer the same request again.
  await expect(page.getByText(/requested\. Nothing left to request here\./)).toBeVisible();
  await expect(requestAll).toHaveCount(0);
});

test("no page scrolls sideways", async ({ page }) => {
  for (const view of ["", "?view=low-stock", "?view=recount"]) {
    await open(page, `/admin/stock/balances${view}`);
    await expect(page.getByRole("row").nth(1)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  }
});
