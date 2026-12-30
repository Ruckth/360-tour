import { expect, test, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";
import { readingTheSheet } from "./helpers/opened-sheet";

/* The jobs that do many at once in Stock, on a phone, against the app's own server functions (stock-fixture.tsx). */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});
test.afterEach(() => expect(errors).toEqual([]));

async function open(page: Page, path: string, as: StockPerson, scenario?: string) {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as, ...(scenario ? { scenario } : {}) })}`);
  await page.locator(`[data-signed-in=${as}]`).waitFor();
}
const toast = (page: Page) => page.getByTestId("toast").filter({ hasText: /./ });
const more = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "More for products" }).tap();
  await page.getByRole("menuitem", { name: item }).tap();
};

test("reorder points: a lead types down the list with Next, takes a suggestion, and finds the ones far off", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=low-stock", "lead");
  await page.getByRole("button", { name: "Set reorder points" }).tap();
  const boxes = page.locator("input[data-level]");
  await expect(boxes.nth(2)).toBeVisible();
  await expect(page.getByText("Suggestions cover 14 days of use.")).toBeVisible();
  await boxes.nth(1).tap();
  await page.keyboard.type("6");
  await page.keyboard.press("Enter");
  await expect(boxes.nth(2)).toBeFocused();
  await expect(page.getByRole("img", { name: "Saved" }).or(page.getByLabel("Saved"))).toHaveCount(1);
  for (const box of await boxes.all()) expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await page.getByRole("tab", { name: "Far from real use" }).tap();
  const suggest = page.getByRole("button", { name: /^Set Lemongrass massage oil · 250 ml to \d+$/ });
  const quantity = (await suggest.getAttribute("aria-label"))!.split(" ").at(-1)!;
  await suggest.tap();
  await expect(page.getByLabel("Lemongrass massage oil · 250 ml", { exact: true })).toHaveValue(quantity);
  await expect(suggest).toHaveCount(0);
  await page.getByRole("button", { name: "Done", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Set reorder points" })).toBeFocused();
});

for (const way of ["Back", "Done", "a link"] as const) test(`reorder points: a number typed last is saved when leaving by ${way}`, async ({ page }) => {
  const item = "Lemongrass massage oil · 250 ml";
  // One page load throughout: the fixture's data lives as long as the page.
  const levels = async () => {
    await page.getByRole("link", { name: "Balances", exact: true }).first().tap();
    await page.getByRole("tab", { name: /^Low stock/ }).tap();
    await page.getByRole("button", { name: "Set reorder points" }).tap();
    await expect(page.getByLabel(item, { exact: true })).toBeVisible();
  };
  await open(page, "/admin/stock/products", "lead");
  await levels();
  await page.getByLabel(item, { exact: true }).fill("77");
  if (way === "Back") await page.goBack();
  else if (way === "Done") await page.getByRole("button", { name: "Done", exact: true }).tap();
  else await page.getByRole("link", { name: "Products", exact: true }).first().tap();
  await expect(page.getByRole("region", { name: "Set reorder points" })).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  if (way === "Done") await page.getByRole("button", { name: "Set reorder points" }).tap();
  else await levels();
  await expect(page.getByLabel(item, { exact: true })).toHaveValue("77");
});

for (const as of ["receiver", "requester"] as const) test(`reorder points and product tools are not there for a ${as}`, async ({ page }) => {
  await open(page, "/admin/stock/balances?view=low-stock", as);
  await expect(page.getByRole("row").nth(1)).toBeVisible();
  await expect(page.getByRole("button", { name: "Set reorder points" })).toHaveCount(0);
  await open(page, "/admin/stock/products", as);
  await expect(page.getByRole("row").nth(1)).toBeVisible();
  await expect(page.getByRole("button", { name: "More for products" })).toHaveCount(0);
});

test("a pasted list becomes drafts; the rows it can't add stay, with why", async ({ page }) => {
  await open(page, "/admin/stock/products", "owner");
  await more(page, "Paste a list");
  const sheet = page.getByRole("dialog", { name: "Paste a product list" });
  const box = sheet.getByRole("textbox", { name: "Product list" });
  await box.fill("Name\tPrice\tCategory\nCoconut balm\t290\tSpa\nLemongrass massage oil\t690\tSpa\nSarong\tfree\tBeach\nBeach bag\t1,450\tBeach");
  await expect(sheet.getByText("Already in Products")).toBeVisible();
  await expect(sheet.getByText("“free” is not a price")).toBeVisible();
  await expect(sheet.getByText("Beach · new category")).toBeVisible();
  const add = sheet.getByRole("button", { name: "Add 2 drafts" });
  await readingTheSheet(add);
  await add.tap();
  await expect(box).toHaveValue("Name\tPrice\tCategory\nLemongrass massage oil\t690\tSpa\nSarong\tfree\tBeach");
  await expect(sheet.getByRole("button", { name: "Add drafts" })).toBeDisabled();
  await sheet.getByRole("button", { name: "Cancel" }).tap();
  await page.getByRole("button", { name: "Discard", exact: true }).tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // They wait under Draft: nothing pasted is on sale.
  await expect(page.getByRole("tab", { name: "Draft" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("row").filter({ hasText: "Coconut balm" })).toBeVisible();
  await page.getByRole("tab", { name: "Active" }).tap();
  await expect(page.getByRole("row").filter({ hasText: "Lemongrass massage oil" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Coconut balm" })).toHaveCount(0);

  // A list with nothing wrong in it closes by itself and asks nothing.
  await more(page, "Paste a list");
  await box.fill("Tote bag\t350\nSun hat\t590");
  await readingTheSheet(add);
  await add.tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: "Sun hat" })).toBeVisible();
});

test("archiving several says what still has stock before it does anything, and Undo brings them back", async ({ page }) => {
  await open(page, "/admin/stock/products", "owner");
  await more(page, "Select products");
  const row = (name: string) => page.getByRole("row").filter({ hasText: name });
  for (const name of ["Coconut massage oil", "Aloe vera gel"]) await row(name).getByRole("checkbox").check({ force: true });
  const bar = page.getByRole("toolbar", { name: "Actions for selected products" });
  await expect(bar).toContainText("2 selected");
  await bar.getByRole("button", { name: "Archive" }).tap();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("Archive 2 products?");
  await expect(ask.getByRole("listitem").filter({ hasText: "Coconut massage oil" })).toContainText("on hand");
  await ask.getByRole("button", { name: "Cancel" }).tap();
  await expect(row("Coconut massage oil")).toBeVisible();
  await bar.getByRole("button", { name: "Archive" }).tap();
  await page.getByRole("button", { name: "Archive anyway" }).tap();
  await expect(toast(page)).toContainText("Archived 2 products.");
  await expect(row("Coconut massage oil")).toHaveCount(0);
  await toast(page).getByRole("button", { name: "Undo" }).tap();
  await expect(row("Coconut massage oil")).toBeVisible();
  await expect(row("Aloe vera gel")).toBeVisible();
});

test("Save and next goes down the list of products without closing", async ({ page }) => {
  await open(page, "/admin/stock/products", "owner");
  const names = await page.getByRole("row").locator("td:first-child button").allInnerTexts();
  await page.getByRole("button", { name: names[0], exact: true }).tap();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toHaveAccessibleName(`Edit ${names[0]}`);
  await sheet.getByLabel("Price (THB)").fill("705");
  const next = sheet.getByRole("button", { name: "Save and next" });
  await readingTheSheet(next);
  await next.tap();
  await expect(sheet).toHaveAccessibleName(`Edit ${names[1]}`);
  await readingTheSheet(next);
  await next.tap();
  await expect(sheet).toHaveAccessibleName(`Edit ${names[2]}`);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: names[0] })).toContainText("฿705");
});

test("valuation: most money first, and what hasn't been used for 90 days", async ({ page }) => {
  await open(page, "/admin/stock/valuation", "owner");
  const values = page.locator("li").filter({ has: page.locator("[data-slot=value-bar]") });
  await expect(values.nth(5)).toBeVisible();
  const money = (await values.locator("span.font-mono").allInnerTexts()).map((text) => Number(text.replace(/[^\d.]/g, "")));
  expect(money).toEqual([...money].sort((a, b) => b - a));
  await page.getByRole("combobox", { name: "Filter by cost" }).tap();
  await page.getByRole("option", { name: /90 days/ }).tap();
  await expect(page).toHaveURL(/show%3Didle/);
});

test("the two cost methods as a picture, before valuation starts", async ({ page }) => {
  await open(page, "/admin/stock/valuation", "owner", "empty");
  await page.getByRole("button", { name: "Start valuation…" }).tap();
  const picture = page.getByRole("dialog").locator("figure");
  await expect(picture).toContainText("฿300");
  await expect(picture.locator("[data-sold]")).toHaveCount(3);
  await page.getByRole("dialog").getByRole("radio", { name: /average/i }).tap();
  await expect(picture).toContainText("฿330");
  await expect(picture.locator("[data-sold]")).toHaveCount(0);
});

for (const width of [320, 390]) test(`nothing in the new jobs scrolls sideways at ${width} px, also with text twice as large`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  const sideways = () => page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth);
  for (const scale of ["100%", "200%"]) {
    await open(page, "/admin/stock/balances?view=low-stock", "lead");
    await page.addStyleTag({ content: `html { font-size: ${scale} }` });
    await page.getByRole("button", { name: "Set reorder points" }).tap();
    await expect(page.locator("input[data-level]").first()).toBeVisible();
    expect(await sideways(), `reorder points ${scale}`).toBeLessThanOrEqual(0);
    await open(page, "/admin/stock/products", "owner");
    await page.addStyleTag({ content: `html { font-size: ${scale} }` });
    await more(page, "Select products");
    await expect(page.getByRole("toolbar", { name: "Actions for selected products" })).toBeVisible();
    expect(await sideways(), `select ${scale}`).toBeLessThanOrEqual(0);
  }
});

test.describe("on a computer", () => {
  test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false });
  test("a balance row has Count and Write off in it, one click away", async ({ page }) => {
    await open(page, "/admin/stock/balances?q=RET-DIF-100", "owner");
    const row = page.getByRole("row").filter({ hasText: "RET-DIF-100" });
    await expect(row.getByRole("button", { name: "Count", exact: true })).toBeVisible();
    const height = (await row.boundingBox())!.height;
    expect(height).toBeLessThan(64);
    await row.getByRole("button", { name: "Write off", exact: true }).click();
    await expect(page.getByRole("dialog", { name: /^Write off/ })).toBeVisible();
  });
});
