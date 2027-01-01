import { expect, test, type Locator, type Page } from "@playwright/test";
import ru from "../../messages/commerce/ru.json" with { type: "json" };
import { STOCKTAKE_ITEMS } from "../support/stock-catalogue";
import { readingTheSheet } from "./helpers/opened-sheet";

/*
 * Stock › Counts › a sent round. The lead's review is built for a wide screen and still fits a phone; the
 * counter's recount fits a phone with 44 × 44 px targets, shows only the lines sent back to them, and never a
 * system number.
 */

async function open(page: Page, query = "") {
  await page.goto(`/tests/browser/stock-count-review.html?path=/admin/stock/counts/fxsession${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}

/** Visible controls in `scope` narrower or shorter than 44 px (a 0.5 px rounding allowance). */
const smallTargets = (page: Page, scope: string) => page.evaluate((selector) => [...document.querySelectorAll<HTMLElement>(
  `${selector} button, ${selector} a[href], ${selector} input:not([type="hidden"])`,
)]
  .filter((el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== "hidden"; })
  .filter((el) => { const box = el.getBoundingClientRect(); return box.width < 43.5 || box.height < 43.5; })
  .map((el) => `${el.getAttribute("aria-label") ?? el.textContent?.trim()} ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`), scope);

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const calls = (page: Page, name: string) => page.evaluate((wanted) =>
  (window as unknown as { countCalls: [string, unknown][] }).countCalls.filter(([called]) => called === wanted).map(([, args]) => args), name);

test.describe("the lead's review on a wide screen", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("shows the summary and changed lines, waits for reasons, and sends a ticked line back", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("heading", { name: "Review count · Koh Samui" })).toBeVisible();
    expect(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);
    const tiles = page.getByTestId("count-review-tiles");
    await expect(tiles).toContainText("Match");
    await expect(tiles).toContainText("6 units short");
    await expect(tiles).toContainText("20 units over");
    await expect(page.getByText("Over rule")).toHaveCount(2);

    const approve = page.getByTestId("count-review-bar").getByRole("button", { name: "Approve and adjust stock" });
    await expect(approve).toBeDisabled();
    await expect(page.getByTestId("count-review-bar").getByRole("button", { name: "2 without a reason" })).toBeVisible();

    const singha = page.locator('[data-line-label="Singha 330 ml"]');
    await singha.getByRole("button", { name: "Damaged / lost" }).click();
    await expect.poll(() => calls(page, "setCountReasons")).toEqual([expect.objectContaining({
      entries: [expect.objectContaining({ reasonCode: "damaged", expectedRevision: 3 })],
    })]);

    await singha.getByRole("checkbox").check();
    await expect(page.getByText("Choose a reason for the selected lines, send them back, or untick them.")).toBeVisible();
    await page.getByRole("button", { name: "Send 1 line back for recount" }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText("Send back for recount?")).toBeVisible();
    await readingTheSheet(sheet.getByRole("button", { name: "Send back", exact: true }));
    await sheet.getByRole("button", { name: "Send back", exact: true }).click();
    await expect.poll(() => calls(page, "sendBackForRecount")).toEqual([expect.objectContaining({ expectedRevision: 7 })]);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 380, height: 780 }, hasTouch: true, isMobile: true });

  test("the lead's review still fits: no sideways scroll", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("heading", { name: "Review count · Koh Samui" })).toBeVisible();
    await expect(page.locator('[data-line-label="Singha 330 ml"]')).toBeVisible();
    expect(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);
  });

  test("one tap gives both lines without a reason the same one", async ({ page }) => {
    await open(page);
    const panel = page.getByTestId("count-bulk-reasons");
    await expect(panel).toContainText("One reason for all 2 lines without one");
    expect(await smallTargets(page, '[data-testid="count-bulk-reasons"]'), "targets under 44 × 44 px").toEqual([]);
    await panel.getByRole("button", { name: "Damaged / lost" }).tap();
    await expect.poll(() => calls(page, "setCountReasons")).toEqual([expect.objectContaining({
      entries: [expect.objectContaining({ reasonCode: "damaged", expectedRevision: 3 }), expect.objectContaining({ reasonCode: "damaged", expectedRevision: 3 })],
    })]);
    await expect(page.getByTestId("count-bulk-result")).toHaveText("Reason saved for 2 lines.");
  });

  test("Enter saves an 'other' note, for one line and for all of them", async ({ page }) => {
    await open(page);
    const panel = page.getByTestId("count-bulk-reasons");
    await panel.getByRole("button", { name: "Other" }).tap();
    await panel.getByRole("textbox").fill("Used for a welcome drink");
    await panel.getByRole("textbox").press("Enter");
    await expect.poll(() => calls(page, "setCountReasons")).toEqual([expect.objectContaining({
      entries: [expect.objectContaining({ reasonCode: "other", note: "Used for a welcome drink" }), expect.objectContaining({ reasonCode: "other" })],
    })]);
  });

  test("selected lines get a reason from the bar, which leaves the page readable", async ({ page }) => {
    await open(page);
    await page.getByRole("checkbox", { name: "Select Singha 330 ml" }).check();
    const bar = page.getByTestId("count-review-bar");
    await expect(bar.getByRole("button")).toHaveText(["Choose a reason", "Send 1 line back for recount"]);
    expect(await smallTargets(page, '[data-testid="count-review-bar"]'), "targets under 44 × 44 px").toEqual([]);
    expect((await bar.boundingBox())!.height).toBeLessThan(200);
    expect(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);
    await bar.getByRole("button", { name: "Choose a reason" }).tap();
    const sheet = page.getByRole("dialog", { name: "One reason for 1 selected line" });
    await expect(sheet).toBeVisible();
    await readingTheSheet(sheet.getByRole("button", { name: "Used, not recorded" }));
    await sheet.getByRole("button", { name: "Used, not recorded" }).tap();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("checkbox", { name: "Select Singha 330 ml" })).not.toBeChecked();
    // The focus goes to what happened, not to the top of the page.
    await expect(page.getByTestId("count-bulk-result")).toBeFocused();
  });

  test("a counter's recount shows only their lines, with 44 px targets and no system number", async ({ page }) => {
    await open(page, "&as=counter");
    await expect(page.getByRole("heading", { name: "Recount · Koh Samui" })).toBeVisible();
    expect(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);
    expect(await smallTargets(page, '[data-testid="count-sheet"]'), "targets under 44 × 44 px").toEqual([]);
    const singha = page.getByRole("textbox", { name: "Count of Singha 330 ml" });
    await expect(singha).toBeVisible();
    await expect(page.getByText("Shampoo amenity 30 ml")).toHaveCount(0);
    await expect(page.getByText("Lines sent back to another counter aren't shown here.")).toBeVisible();
    expect(await page.locator("body").innerText()).not.toMatch(/System \d|System at count/);

    await singha.click();
    await page.keyboard.type("44");
    await page.keyboard.press("Enter");
    await expect.poll(() => calls(page, "saveCounts")).toEqual([[expect.objectContaining({ quantity: 44 })]]);
  });
});

/* The same review on the app's own server functions (stock-fixture.tsx): the owner's day has a count with 4 short lines and 1 over. */
test.describe("a sent count on the real functions", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the waiting count is on top with one Review button; one reason for all 5, then approve", async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/tests/browser/stock.html?path=/admin/stock/counts&as=lead&scenario=day");
    await page.locator("[data-signed-in=lead]").waitFor({ timeout: 60_000 });
    const card = page.getByTestId("count-card-approve");
    await expect(card).toContainText("1 count waiting for your approval");
    await expect(page.locator("main").getByRole("link", { name: "Review" })).toHaveCount(1);
    expect((await card.boundingBox())!.y, "near the top of the page").toBeLessThan(400);
    await card.getByRole("link", { name: "Review" }).tap();

    const panel = page.getByTestId("count-bulk-reasons");
    await expect(panel).toContainText("One reason for all 5 lines without one");
    // The heading has the phone's width: the title on one line, and no address split over two.
    const linesOf = (text: string) => page.getByTestId("count-review").evaluate((review, wanted) => {
      const walker = document.createTreeWalker(review, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(wanted);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + wanted.length);
        return range.getClientRects().length;
      }
      return 0;
    }, text);
    expect(await linesOf("Review count · Koh Samui")).toBe(1);
    expect(await linesOf("ploy@example.com")).toBe(1);
    await expect(panel.locator('[aria-pressed="true"]')).toHaveCount(0);
    const bar = page.getByTestId("count-review-bar");
    await expect(bar.getByRole("button", { name: "Approve and adjust stock" })).toBeDisabled();
    const order = () => page.locator("[data-line-label]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-line-label")));
    await expect(page.locator("[data-line-label]")).toHaveCount(5);
    const before = await order();
    await panel.getByRole("group", { name: "All 5" }).getByRole("button", { name: "Entry error" }).tap();
    await expect(page.getByTestId("count-bulk-result")).toHaveText("Reason saved for 5 lines.");
    await expect(panel).toHaveCount(0);
    expect(await order(), "rows stay where they are").toEqual(before);
    expect(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);

    // One line can still differ.
    const last = page.locator("[data-line-label]").last();
    await last.getByRole("button", { name: "Other" }).tap();
    await expect(last.getByRole("textbox")).toBeVisible();

    await bar.getByRole("button", { name: "Approve and adjust stock" }).tap();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Approve and adjust stock" })).toBeVisible();
    await readingTheSheet(page.getByRole("dialog").getByRole("button", { name: "Approve and adjust stock" }));
    await page.getByRole("dialog").getByRole("button", { name: "Approve and adjust stock" }).tap();
    await expect(page.locator("main")).toContainText("Count posted", { timeout: 20_000 });
    await expect(page.getByRole("button", { name: /Undo/ })).toHaveCount(0);
  });
});

test.describe("approving a count made last month", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("asks which month it counts in, the counted one chosen, with 44 px rows", async ({ page }) => {
    await open(page, "&dating=1");
    await page.getByTestId("count-review-bar").getByRole("button", { name: "Approve and adjust stock" }).tap();
    const sheet = page.getByRole("dialog");
    const counted = sheet.getByRole("radio", { name: "November 2026, dated the day it was counted" });
    await expect(counted).toBeChecked();
    await expect(sheet).toContainText("1 item changed since it was counted and is dated today.");
    for (const row of await sheet.locator("fieldset label").all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    expect(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);
    await readingTheSheet(sheet.getByRole("button", { name: "Approve and adjust stock" }));
    await sheet.getByRole("button", { name: "Approve and adjust stock" }).tap();
    await expect.poll(() => calls(page, "approveCount")).toEqual([expect.objectContaining({ dateAsCounted: true })]);
  });
});

/* 100 changed lines on the app's own server functions, paged 25 at a time (stock-fixture.tsx), on a 390 px phone. */
test.describe("a long review on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  /** The button can be tapped where it is now: on screen, and nothing lies over it. */
  const tappable = (button: Locator) => button.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.bottom <= innerHeight && element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  const rows = (page: Page) => page.locator("[data-line-label]");
  const labels = (page: Page) => rows(page).evaluateAll((list) => list.map((row) => row.getAttribute("data-line-label")));
  type Fixture = { stockFixture: { as: (person: string, href: string) => void; locale: (locale: string) => Promise<void> } };

  test("a line stays put once it has a reason, the next one is a tap away, and the bars clear the tab bar", async ({ page }) => {
    test.setTimeout(180_000);
    const shelf = new Map(STOCKTAKE_ITEMS.map((item) => [`Count of ${item.product} · ${item.label}`, item.open!]));
    await page.goto("/tests/browser/stock.html?path=/admin/stock/counts&as=lead&scenario=stocktake");
    await page.locator("[data-signed-in=lead]").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Start a count" }).first().tap();
    await expect(page.getByRole("button", { name: "Start count", exact: true })).toBeVisible();
    await readingTheSheet(page.getByRole("button", { name: "Start count", exact: true }));
    await page.getByRole("button", { name: "Start count", exact: true }).tap();
    const boxes = page.locator("input[data-count-entry]");
    await expect(boxes.first()).toBeVisible({ timeout: 30_000 });
    await boxes.first().tap();
    const counted = new Set<string>();
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
    for (let index = 0; index < 100; index += 1) {
      await expect.poll(async () => counted.has(await focused())).toBe(false);
      const label = await focused();
      await page.keyboard.type(String(shelf.get(label)! - 1));
      counted.add(label);
      await page.keyboard.press("Enter");
    }
    await expect(page.getByTestId("count-progress")).toHaveText("100 of 100 counted · 100%", { timeout: 30_000 });

    await page.evaluate(() => (window as unknown as Fixture).stockFixture.locale("ru"));
    const send = page.getByTestId("count-send-bar").getByRole("button");
    await expect(send).toHaveText(ru.Commerce.stock.count.send.review, { timeout: 30_000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => tappable(send)).toBe(true);
    await send.tap();
    await expect(page.getByRole("dialog").getByRole("button", { name: ru.Commerce.stock.count.send.send })).toBeEnabled({ timeout: 30_000 });
    await readingTheSheet(page.getByRole("dialog").getByRole("button", { name: ru.Commerce.stock.count.send.send }));
    await page.getByRole("dialog").getByRole("button", { name: ru.Commerce.stock.count.send.send }).tap();
    await expect(page.getByText(ru.Commerce.stock.count.review.table, { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => (window as unknown as Fixture).stockFixture.as("owner", "/admin/stock/counts"));
    await page.getByTestId("count-card-approve").getByRole("link").tap();
    await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
    const bar = page.getByTestId("count-review-bar");
    const approve = bar.getByRole("button").last();
    // Stuck to the foot of a long page, the bar is above the phone's tab bar.
    const jump = bar.getByRole("button").first();
    await expect.poll(() => tappable(jump), { message: "the bar is above the tab bar" }).toBe(true);

    const first = rows(page).first();
    const before = (await labels(page)).slice(0, 25);
    await first.locator('[data-reason="entry_error"]').tap();
    await expect(first.locator('[data-reason="entry_error"]')).toHaveAttribute("aria-pressed", "true");
    expect((await labels(page)).slice(0, 25), "no line moves").toEqual(before);
    const ticked = rows(page).nth(2).getByRole("checkbox");
    await ticked.check();
    const sendBack = bar.getByRole("button").nth(1);
    await expect.poll(() => tappable(sendBack), { message: "Send back is above the tab bar" }).toBe(true);
    await rows(page).last().scrollIntoViewIfNeeded();
    await expect.poll(() => rows(page).count()).toBeGreaterThan(25);
    expect((await labels(page)).slice(0, 25)).toEqual(before);
    await expect(first.locator('[data-reason="entry_error"]')).toHaveAttribute("aria-pressed", "true");
    await expect(ticked).toBeChecked();
    await ticked.uncheck();

    await jump.tap();
    await expect(rows(page).nth(1)).toBeFocused();
    await expect(rows(page).nth(1)).toBeInViewport();

    // One reason for every line left, loaded or not; then Approve is there to tap.
    await page.getByTestId("count-bulk-reasons").locator('[data-reason="entry_error"]').tap();
    await expect(approve).toBeEnabled({ timeout: 60_000 });
    await expect.poll(() => tappable(approve), { message: "Approve is above the tab bar" }).toBe(true);
    await approve.tap();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);
  });
});

test("a second tap made as Approve opens posts no count", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path: "/admin/stock/counts", as: "lead" })}`);
  await page.locator("[data-signed-in=lead]").waitFor();
  await page.getByTestId("count-card-approve").getByRole("link").first().click();
  // Five lines differ: one reason for all of them, so the round can be approved.
  await page.getByTestId("count-bulk-reasons").getByRole("group").first().getByRole("button").first().click();
  const open = page.getByRole("button", { name: /^Approve/ });
  await expect(open).toBeEnabled();
  await open.click();
  const sheet = page.getByRole("dialog");
  await sheet.getByTestId("count-approve").waitFor();
  await sheet.getByRole("button", { name: /^Approve/ }).click();
  await expect(sheet.getByTestId("count-approve")).toBeVisible();
  // Read past the moment a post would have answered: the round still waits, and the same button then posts it.
  await page.waitForTimeout(800);
  await expect(sheet.getByTestId("count-approve")).toBeVisible();
  await sheet.getByRole("button", { name: /^Approve/ }).click();
  await expect(sheet).toHaveCount(0);
});
