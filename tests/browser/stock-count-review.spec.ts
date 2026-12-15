import { expect, test, type Page } from "@playwright/test";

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
    await expect(page.getByText("Choose a reason for 2 lines before approving.")).toBeVisible();

    const singha = page.locator('[data-line-label="Singha 330 ml"]');
    await singha.getByRole("button", { name: "Damaged / lost" }).click();
    await expect.poll(() => calls(page, "setCountReasons")).toEqual([expect.objectContaining({
      entries: [expect.objectContaining({ reasonCode: "damaged", expectedRevision: 3 })],
    })]);

    await singha.getByRole("checkbox").check();
    await expect(page.getByText("Send the checked lines back first, or untick them.")).toBeVisible();
    await page.getByRole("button", { name: "Send 1 line back for recount" }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText("Send back for recount?")).toBeVisible();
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
