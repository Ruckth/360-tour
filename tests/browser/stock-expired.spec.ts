import { expect, test, type Page } from "@playwright/test";

/*
 * Expired lots on Balances, on the app's own server functions (stock-fixture.tsx): the resort day has three expired
 * lots. One line on a phone, a short table on a desk screen, and a write-off that asks before it posts.
 */
async function open(page: Page, as: "lead" | "receiver") {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path: "/admin/stock/balances", as, scenario: "day" })}`);
  await page.locator(`[data-signed-in=${as}]`).waitFor({ timeout: 60_000 });
}
const card = (page: Page) => page.getByTestId("expired-lots-card");
/** A sheet that opens ready to post ignores a press made at once (use-opening-guard). */
const readingTheSheet = (page: Page) => page.waitForTimeout(800);
const sidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("is one line for a lead, and writes off three lots after asking", async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, "lead");
    await expect(card(page)).toBeVisible();
    expect((await card(page).boundingBox())!.height, "one line").toBeLessThanOrEqual(72);
    await expect(card(page).getByText("Vitamin C serum")).toBeHidden();
    expect(await sidewaysScroll(page)).toBe(0);
    await card(page).getByRole("button", { name: "Review 3 lots" }).tap();
    const sheet = page.getByRole("dialog");
    const writeOff = sheet.getByRole("button", { name: "Write off 3 lots · 16 units" });
    await expect(writeOff).toBeVisible();
    await readingTheSheet(page);
    // A double tap asks and goes back: it never answers the question.
    const place = (await writeOff.boundingBox())!;
    for (let taps = 0; taps < 2; taps += 1) await page.touchscreen.tap(place.x + place.width / 2, place.y + place.height / 2);
    await expect(sheet.getByRole("checkbox")).toHaveCount(3);
    await writeOff.tap();
    await expect(sheet).toContainText("Write off 16 units from 3 lots?");
    await expect(card(page)).toHaveCount(1);
    await sheet.getByRole("button", { name: "Write off 16 units from 3 lots" }).tap();
    await expect(sheet).toContainText("3 lots written off · 16 units");
    await expect(page.getByRole("button", { name: /Undo/ })).toHaveCount(0);
    await sheet.getByRole("button", { name: "Close" }).last().tap();
    await expect(page.getByTestId("expired-lots-tile")).toContainText("Nothing waiting for a check");
  });

  test("a second tap made as the review opens moves nowhere", async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, "lead");
    await card(page).getByRole("button", { name: "Review 3 lots" }).tap();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: "Write off 3 lots · 16 units" }).tap();
    await expect(sheet.getByRole("checkbox")).toHaveCount(3);
    await expect(sheet).not.toContainText("Write off 16 units from 3 lots?");
  });

  test("writing the lots off takes away the Undo of what was posted before", async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path: "/admin/stock/balances?q=RET-DIF-100", as: "lead", scenario: "day" })}`);
    await page.locator("[data-signed-in=lead]").waitFor({ timeout: 60_000 });
    await page.getByRole("row").filter({ hasText: "RET-DIF-100" }).getByRole("button", { name: "Write off" }).tap();
    const adjust = page.getByRole("dialog", { name: /^Write off/ });
    await adjust.getByText("Damaged", { exact: true }).tap();
    await readingTheSheet(page);
    await adjust.getByRole("button", { name: "Write off 1", exact: true }).tap();
    // The toast's button, also while a sheet hides the toast behind it.
    const undo = page.getByTestId("toast").locator("button", { hasText: "Undo" });
    await expect(undo).toHaveCount(1);
    await card(page).getByRole("button", { name: "Review 3 lots" }).tap();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("button", { name: /^Write off 3 lots/ })).toBeVisible();
    await readingTheSheet(page);
    await sheet.getByRole("button", { name: /^Write off 3 lots/ }).tap();
    // Still there just before the post: it has not merely run out of time.
    await expect(undo).toHaveCount(1);
    await sheet.getByRole("button", { name: /^Write off \d+ units from 3 lots$/ }).tap();
    await expect(sheet).toContainText("3 lots written off");
    expect(await undo.count()).toBe(0);
  });

  test("a receiver is told to keep them off the shelf, and can look the lots up", async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, "receiver");
    await expect(card(page)).toContainText("Please keep them off the shelf.");
    await expect(card(page).getByRole("button", { name: /Review/ })).toHaveCount(0);
    await expect(card(page).getByRole("listitem")).toHaveCount(0);
    await card(page).getByRole("button", { name: "Show 3 lots" }).tap();
    await expect(card(page).getByRole("listitem")).toHaveCount(3);
    await expect(card(page).getByText("VC-0426").filter({ visible: true })).toHaveCount(1);
    expect(await sidewaysScroll(page)).toBe(0);
  });
});

test("keeps the table on a desk screen", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "lead");
  await expect(card(page).getByRole("table", { name: "Expired lots" }).getByRole("row")).toHaveCount(4);
  await expect(card(page)).toContainText("Write them off, or fix the date if it was typed wrong.");
  await card(page).getByRole("button", { name: "Review 3 lots" }).click();
  await expect(page.getByRole("button", { name: "Write off 3 lots · 16 units" })).toBeVisible();
  await readingTheSheet(page);
  await page.getByRole("button", { name: "Write off 3 lots · 16 units" }).dblclick();
  await expect(page.getByRole("dialog")).toContainText("Write off 16 units from 3 lots?");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Write off 16 units from 3 lots" })).toBeEnabled();
});
