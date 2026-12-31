import { expect, test, type Page } from "@playwright/test";

/*
 * Stock › Valuation › Margins and Losses with seven- and ten-digit baht amounts beside the admin sidebar: a list below
 * 1280 px, a table from there. No cell's text runs past its cell, and the page never scrolls sideways.
 */

const WIDTHS = [1024, 1280, 1440] as const;
const TABLE_FROM_PX = 1280;

async function open(page: Page, width: number, query: string) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/tests/browser/stock-valuation-reports.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByText("฿99,999,999.99").filter({ visible: true }).first()).toBeVisible();
}

/** The page's sideways scroll, and the text of every visible cell or list part whose content is wider than it. */
const overflow = (page: Page) => page.evaluate(() => ({
  page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  cells: [...document.querySelectorAll<HTMLElement>("th, td, li > span, li > span > *")]
    .filter((element) => element.getClientRects().length > 0 && element.scrollWidth > element.clientWidth + 1)
    .map((element) => element.textContent),
  // Money and counts sit wholly inside their table, never under the card's clipped edge.
  outside: [...document.querySelectorAll<HTMLElement>("table")].filter((table) => table.getClientRects().length > 0)
    .flatMap((table) => [...table.querySelectorAll<HTMLElement>("td")]
      .filter((cell) => cell.getBoundingClientRect().right > table.getBoundingClientRect().right + 1)
      .map((cell) => cell.textContent)),
}));

for (const width of WIDTHS) {
  for (const [name, query] of [
    ["margins", "?view=margins"], ["margins, all branches", "?view=margins&all"],
    ["losses", "?view=losses"], ["losses, all branches", "?view=losses&all"],
  ] as const) {
    test(`${name} at ${width} px keeps every amount inside its cell`, async ({ page }) => {
      await open(page, width, query);
      const table = page.locator("table");
      if (width >= TABLE_FROM_PX) await expect(table).toBeVisible();
      else await expect(table).toBeHidden();
      expect(await overflow(page)).toEqual({ page: 0, cells: [], outside: [] });
    });
  }
}

test("the margins table gives the item column what the money columns leave", async ({ page }) => {
  await open(page, 1440, "?view=margins");
  const widths = await page.locator("thead th").evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().width)));
  const [item, ...rest] = widths;
  expect(rest.slice(1, 4)).toEqual([160, 160, 160]);
  expect(item).toBeGreaterThan(300);
  // The flag sits under the item, not in a column of its own.
  await expect(page.getByRole("row", { name: /Lemongrass/ }).getByRole("cell").first()).toContainText("Estimated");
});

for (const width of [390, 820, 1440]) {
  test(`used in treatments at ${width} px writes every amount in full, and none for an item without a cost`, async ({ page }) => {
    for (const theme of ["dark", "light"]) {
      await open(page, width, `?view=used&theme=${theme}`);
      expect(await overflow(page)).toEqual({ page: 0, cells: [], outside: [] });
      const rows = page.getByRole("list", { name: "Value by item" }).getByRole("listitem");
      await expect(rows).toContainText([/฿99,999,999\.99/, /฿982,719\.00.*Estimated/, /฿400,000\.00/, /No cost/]);
      await expect(rows.last()).not.toContainText("฿");
      if (process.env.VALUATION_SHOTS) await page.screenshot({ path: `${process.env.VALUATION_SHOTS}/used-${width}-${theme}.png`, fullPage: true });
    }
  });
}
