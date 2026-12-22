import { expect, test, type Locator, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";

/*
 * Activity, Products and Valuation: the whole job from the Stock pages, tap by tap, on a desk screen and a phone.
 * Each job counts its taps, so an extra step fails here.
 */
const SCREENS = [{ name: "desk", width: 1280, height: 800 }, { name: "phone", width: 390, height: 844 }];

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});

async function open(page: Page, path: string, as: StockPerson) {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as })}`);
  await page.locator(`[data-signed-in=${as}]`).waitFor();
}
const main = (page: Page) => page.locator("main");
/** No sideways scroll, and every control given is a full touch target on a phone. */
async function fits(page: Page, ...targets: Locator[]) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (page.viewportSize()!.width > 400) return;
  for (const target of targets) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
}

for (const { name, ...viewport } of SCREENS) {
  test.describe(name, () => {
    test.use({ viewport });

    test("fixold: puts back last week's tote bags from the row", async ({ page }, info) => {
      await open(page, "/admin/stock", "lead");
      let taps = 1; // Stock itself
      const tap = async (target: Locator) => { taps++; await target.click(); };
      await page.getByLabel("Search catalog by name or SKU").fill("tote"); // typed, not tapped
      await tap(page.getByRole("button", { name: /^(More actions|Actions|More) .*tote/i }).first());
      await tap(page.getByRole("menuitem", { name: "Activity", exact: true }));
      const correct = page.getByRole("button", { name: /^Correct Beach tote bag/ }).first();
      await expect(correct).toBeVisible();
      await expect(main(page).getByText(/(^| · )Lost$/).filter({ visible: true }).first()).toBeVisible();
      await fits(page, correct);
      await page.screenshot({ path: info.outputPath("activity.png") });
      await tap(correct);
      await expect(page.getByRole("button", { name: "Put back 3" })).toBeVisible();
      await expect(page.locator("#corr-reason")).toHaveValue("");
      await page.screenshot({ path: info.outputPath("correct.png") });
      await tap(page.getByRole("button", { name: "Duplicate entry" }));
      await tap(page.getByRole("button", { name: "Put back 3" }));
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(main(page).getByText("+3").filter({ visible: true }).first()).toBeVisible();
      expect(taps).toBe(6);
      console.log(`fixold ${name}: ${taps} taps`);
      expect(errors).toEqual([]);
    });

    test("costs: five prices, one reason", async ({ page }, info) => {
      await open(page, "/admin/stock/valuation", "owner");
      let taps = 2; // Stock, Valuation
      const tap = async (target: Locator) => { taps++; await target.click(); };
      await tap(page.getByRole("tab", { name: /^Needs a cost/ }).or(page.getByRole("radio", { name: /^Needs a cost/ })).or(page.getByRole("button", { name: /^Needs a cost/ })).first());
      await expect(page.getByRole("button", { name: "Enter cost" }).first()).toBeVisible();
      await page.screenshot({ path: info.outputPath("needs-cost.png") });
      const rows = await page.getByRole("button", { name: "Enter cost" }).count();
      expect(rows).toBe(5);
      await tap(page.getByRole("button", { name: "Enter cost" }).first());
      const sheet = page.getByRole("dialog");
      for (let left = rows; left > 0; left--) {
        await expect(sheet.locator("#enter-cost-price")).toHaveValue("");
        if (left < rows) await expect(sheet.locator("#enter-cost-price")).toBeFocused();
        if (left === rows) {
          await sheet.locator("#enter-cost-price").click();
          await page.keyboard.type("450");
          await tap(sheet.getByRole("button", { name: /invoice/i }).first());
          await page.screenshot({ path: info.outputPath("cost-first.png") });
          await fits(page);
        } else await page.keyboard.type("450"); // the price has the focus
        const save = sheet.getByRole("button", { name: left > 1 ? "Save ฿450 and next" : "Save ฿450", exact: true });
        await tap(save);
      }
      await expect(sheet).toHaveCount(0);
      await expect(main(page).getByText("Every unit in stock has a cost.")).toBeVisible();
      expect(taps).toBe(10);
      console.log(`costs ${name}: ${taps} taps`);
      expect(errors).toEqual([]);
    });

    test("month: value, margin and losses on top say what their tabs say", async ({ page }, info) => {
      await open(page, "/admin/stock/valuation", "owner");
      // The figure of one label: on top, and in the open tab's own strip under it.
      const figures = (label: string) => main(page).locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator(".font-mono");
      await expect(figures("Margin").first()).toHaveText(/฿/);
      await expect(figures("Net loss").first()).toHaveText(/฿/);
      await expect(figures("Stock value")).toHaveCount(1);
      await expect(main(page).getByText("…", { exact: true })).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("valuation.png") });
      await fits(page);
      await page.getByRole("tab", { name: "Margins" }).click();
      await expect(page).toHaveURL(/section%3Dmargins|section=margins/);
      await expect(figures("Margin")).toHaveCount(2);
      expect(new Set(await figures("Margin").allInnerTexts()).size).toBe(1);
      await page.screenshot({ path: info.outputPath("margins.png"), fullPage: true });
      await page.getByRole("tab", { name: "Losses" }).click();
      await expect(figures("Net loss")).toHaveCount(2);
      expect(new Set(await figures("Net loss").allInnerTexts()).size).toBe(1);
      await page.screenshot({ path: info.outputPath("losses.png"), fullPage: true });
      await fits(page);
      expect(errors).toEqual([]);
    });

    test("archive: an unused product goes without a question, and comes back", async ({ page }, info) => {
      await open(page, "/admin/stock/products", "lead");
      await page.getByLabel("Search products by name or SKU").fill("sunset");
      await page.getByRole("button", { name: "Actions for Sunset postcard set" }).filter({ visible: true }).click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await expect(page.getByText("Archived Sunset postcard set.")).toBeVisible();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("archived.png") });
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByRole("button", { name: "Actions for Sunset postcard set" }).filter({ visible: true })).toBeVisible();
      await page.getByLabel("Search products by name or SKU").fill("tote");
      await page.getByRole("button", { name: "Actions for Beach tote bag" }).filter({ visible: true }).click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await expect(page.getByRole("alertdialog")).toContainText("Hides from new orders; open orders stay receivable.");
      await page.screenshot({ path: info.outputPath("archive-asks.png") });
      await fits(page);
      expect(errors).toEqual([]);
    });

    test("product: name, SKU and price make a product", async ({ page }, info) => {
      await open(page, "/admin/stock/products", "lead");
      await page.getByRole("button", { name: "New product" }).click();
      const sheet = page.getByRole("dialog");
      await sheet.getByLabel("Product name").fill("Bamboo fan");
      await sheet.getByLabel(/^SKU/).fill("RET-FAN-BAM");
      await sheet.getByLabel("Price (THB)").first().fill("120");
      await page.screenshot({ path: info.outputPath("new-product.png") });
      await fits(page);
      await sheet.getByRole("button", { name: "Create product" }).click();
      await expect(main(page).getByText("Bamboo fan").filter({ visible: true }).first()).toBeVisible();
      expect(errors).toEqual([]);
    });
  });
}

test.describe("a double tap on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("on a reported movement's Correct opens the form and posts nothing", async ({ page }) => {
    await open(page, "/admin/stock/activity", "receiver");
    await main(page).getByRole("button", { name: /Lemongrass soy candle/ }).filter({ visible: true }).first().tap();
    await page.getByRole("button", { name: "Report a problem" }).tap();
    await page.getByRole("button", { name: "Wrong quantity" }).tap();
    await page.getByRole("button", { name: "Submit report" }).tap();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { stockFixture: { as: (person: string, href: string) => void } }).stockFixture.as("lead", "/admin/stock/activity?view=needs-review"));
    await page.locator("[data-signed-in=lead]").waitFor();

    // The report's reason and quantity are filled in, so the form opens ready to post.
    await page.getByRole("button", { name: "Review movement" }).tap();
    await page.addStyleTag({ content: "*, *::before, *::after { animation: none !important; transition: none !important }" });
    await page.getByRole("button", { name: "Correct movement" }).tap();
    const submit = page.getByRole("dialog").getByRole("button", { name: /^(Put back|Take out) \d+$/ });
    await submit.tap();
    await page.waitForTimeout(800);
    await expect(page.locator("#corr-reason")).toHaveValue("Wrong quantity");
    await submit.tap();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe("a question over a sheet, on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("answering it is not also a tap outside the sheet behind it", async ({ page }) => {
    await open(page, "/admin/stock/products", "owner");
    await page.getByRole("button", { name: "New product", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: "New product" });
    const name = sheet.getByLabel("Product name");
    await name.fill("Palm sugar soap");
    const question = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    // Both ways of saying no: its button, and a tap on the dimmed page around it.
    for (const answer of [() => question.getByRole("button", { name: "Keep editing" }).tap(), () => page.touchscreen.tap(195, 40)]) {
      await sheet.getByRole("button", { name: "Cancel", exact: true }).tap();
      await expect(question).toBeVisible();
      await answer();
      // It came straight back within the same tap when the sheet took the tap for one outside it.
      await page.waitForTimeout(300);
      await expect(question).toHaveCount(0);
      await expect(name).toHaveValue("Palm sugar soap");
    }
    await sheet.getByRole("button", { name: "Cancel", exact: true }).tap();
    await question.getByRole("button", { name: "Discard" }).tap();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
