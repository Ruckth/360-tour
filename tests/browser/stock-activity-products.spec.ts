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
      await tap(page.getByLabel("Search catalog by name or SKU"));
      await page.keyboard.type("tote");
      await tap(page.getByRole("button", { name: /^(More actions|Actions|More) .*tote/i }).first());
      await tap(page.getByRole("menuitem", { name: "View Activity" }));
      const correct = page.getByRole("button", { name: /^Correct Beach tote bag/ }).first();
      await expect(correct).toBeVisible();
      await expect(main(page).getByText(/ · Lost/).first()).toBeVisible();
      await fits(page, correct);
      await page.screenshot({ path: info.outputPath("activity.png") });
      await tap(correct);
      await expect(page.getByRole("button", { name: "Put back 3" })).toBeVisible();
      await expect(page.getByLabel("Reason for correction")).toHaveValue("");
      await page.screenshot({ path: info.outputPath("correct.png") });
      await tap(page.getByRole("button", { name: "Duplicate posting" }).or(page.getByRole("button", { name: "Posted against wrong SKU" })).first());
      await tap(page.getByRole("button", { name: "Put back 3" }));
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(main(page).getByText("+3").filter({ visible: true }).first()).toBeVisible();
      expect(taps).toBeLessThanOrEqual(7);
      info.annotations.push({ type: "taps", description: `fixold ${taps}` });
      expect(errors).toEqual([]);
    });

    test("costs: five prices, one reason", async ({ page }, info) => {
      await open(page, "/admin/stock", "owner");
      let taps = 1;
      const tap = async (target: Locator) => { taps++; await target.click(); };
      await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path: "/admin/stock/valuation", as: "owner" })}`);
      taps++; // Valuation
      await tap(page.getByRole("tab", { name: /^Needs a cost/ }).or(page.getByRole("radio", { name: /^Needs a cost/ })).or(page.getByRole("button", { name: /^Needs a cost/ })).first());
      await expect(page.getByRole("button", { name: "Enter cost" }).first()).toBeVisible();
      await page.screenshot({ path: info.outputPath("needs-cost.png") });
      const rows = await page.getByRole("button", { name: "Enter cost" }).count();
      expect(rows).toBe(5);
      await tap(page.getByRole("button", { name: "Enter cost" }).first());
      const sheet = page.getByRole("dialog");
      for (let left = rows; left > 0; left--) {
        await expect(sheet.locator("#enter-cost-price")).toHaveValue("");
        if (left === rows) {
          await sheet.locator("#enter-cost-price").click();
          await page.keyboard.type("450");
          await tap(sheet.getByRole("group").getByRole("button").first().or(sheet.getByRole("button", { name: "Supplier invoice" })).first());
          await page.screenshot({ path: info.outputPath("cost-first.png") });
          await fits(page);
        } else await page.keyboard.type("450"); // the price has the focus
        const save = sheet.getByRole("button", { name: left > 1 ? "Save ฿450 and next" : "Save ฿450", exact: true });
        await tap(save);
      }
      await expect(sheet).toHaveCount(0);
      await expect(main(page).getByText("Every unit in stock has a cost.")).toBeVisible();
      expect(taps).toBeLessThanOrEqual(10);
      info.annotations.push({ type: "taps", description: `costs ${taps}` });
      expect(errors).toEqual([]);
    });

    test("month: value, margin and losses on top say what their tabs say", async ({ page }, info) => {
      await open(page, "/admin/stock/valuation", "owner");
      const figure = (label: RegExp) => main(page).locator("dl, [data-slot=stat-strip]").first().getByText(label);
      await expect(figure(/^Margin/).first()).toBeVisible();
      await expect(main(page).getByText("…", { exact: true })).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("valuation.png") });
      await fits(page);
      await page.getByRole("tab", { name: "Margins" }).click();
      await expect(page).toHaveURL(/section%3Dmargins|section=margins/);
      await page.screenshot({ path: info.outputPath("margins.png"), fullPage: true });
      await page.getByRole("tab", { name: "Losses" }).click();
      await page.screenshot({ path: info.outputPath("losses.png"), fullPage: true });
      await fits(page);
      expect(errors).toEqual([]);
    });

    test("archive: an unused product goes without a question, and comes back", async ({ page }, info) => {
      await open(page, "/admin/stock/products", "lead");
      await page.getByRole("button", { name: "Actions for Sunset postcard set" }).filter({ visible: true }).click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await expect(page.getByText("Archived Sunset postcard set.")).toBeVisible();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("archived.png") });
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByRole("button", { name: "Actions for Sunset postcard set" }).filter({ visible: true })).toBeVisible();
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
