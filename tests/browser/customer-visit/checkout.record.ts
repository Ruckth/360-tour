import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { VIEWPORTS, type Size } from "./counter";

/*
 * How long Checkout keeps someone waiting as it opens, over a line where every answer takes NET ms, and pictures of it.
 * Times are given in NET, so 4.2 means about four answers one after another (as speed.record.ts).
 *   CHECKOUT_OUT=/some/folder node scripts/heavy.mjs bun run playwright test -c tests/browser/customer-visit/record.config.ts checkout
 */
const NET = Number(process.env.CV_NET ?? 600);
const OUT = path.resolve(process.env.CHECKOUT_OUT ?? "test-results/checkout-record");
type Row = { size: Size; what: string; marks: Record<string, number>; reads: string[] };
const rows: Row[] = [];
test.beforeAll(() => { mkdirSync(OUT, { recursive: true }); });

/** From the page's first read: the Products tab (pressed at once), the first product, and a bill that can take money. */
const WATCH = `(() => {
  const marks = window.marks = {};
  const seen = (element) => !!element && element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const button = (name) => [...document.querySelectorAll("button")].find((one) => seen(one) && (one.getAttribute("aria-label") ?? one.textContent).trim().startsWith(name));
  const mark = (name) => { marks[name] ??= performance.now() - window.fixtureReads[0].asked; };
  const look = () => {
    if (window.fixtureReads?.length) {
      const tab = [...document.querySelectorAll("[role=tab], [role=radio], button")].find((one) => seen(one) && one.textContent.trim() === "Products");
      if (tab && !("tab" in marks)) { mark("tab"); tab.click(); }
      if (button("Add Spa robe")) mark("products");
      const card = button("Card");
      if (card && !card.disabled) mark("pay");
    }
    requestAnimationFrame(look);
  };
  look();
})()`;

async function measure(page: Page, size: Size, what: string, wants: string[]) {
  await expect.poll(() => page.evaluate(() => Object.keys((window as unknown as { marks: object }).marks)), { timeout: 60_000 }).toEqual(expect.arrayContaining(wants));
  await page.waitForTimeout(NET * 3);
  const { marks, reads } = await page.evaluate(() => ({ marks: (window as unknown as { marks: Record<string, number> }).marks, reads: window.fixtureReads.map((read) => `${read.wave} ${read.name}`) }));
  rows.push({ size, what, marks: Object.fromEntries(wants.map((name) => [name, Math.round(marks[name]! / NET * 100) / 100])), reads });
}

for (const size of ["phone", "desktop"] as const) {
  test(`${size}: how long`, async ({ browser }) => {
    test.setTimeout(300_000);
    for (const [scenario, what, wants] of [["shop", "a new bill", ["tab", "products"]], ["tea", "a bill to pay", ["pay"]]] as const) {
      const context = await browser.newContext({ viewport: size === "phone" ? VIEWPORTS.phone : { width: 1440, height: 900 }, hasTouch: size === "phone", isMobile: size === "phone" });
      const page = await context.newPage();
      await page.addInitScript(WATCH);
      await page.goto(`/tests/browser/pay-desk.html?scenario=${scenario}&net=${NET}`);
      if (scenario === "tea" && size === "phone") await page.getByRole("button", { name: /open the order/ }).tap({ timeout: 60_000 });
      await measure(page, size, `${what}, first time on this device`, [...wants]);
      await page.reload();
      if (scenario === "tea" && size === "phone") await page.getByRole("button", { name: /open the order/ }).tap({ timeout: 60_000 });
      await measure(page, size, `${what}, a device that is already a till`, [...wants]);
      await context.close();
    }
  });
  test(`${size}: pictures`, async ({ browser }) => {
    test.setTimeout(300_000);
    const context = await browser.newContext({ viewport: size === "phone" ? VIEWPORTS.phone : { width: 1440, height: 900 }, hasTouch: size === "phone", isMobile: size === "phone" });
    const page = await context.newPage();
    let shots = 0;
    const shot = async (label: string) => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(OUT, `${size}-${String(++shots).padStart(2, "0")}-${label}.png`) }); };
    const open = async (query: string) => { await page.goto(`/tests/browser/pay-desk.html?${query}`); await page.locator("[data-fixture-ready]").waitFor(); };
    const order = async () => { if (size === "phone") await page.getByRole("button", { name: /open the order/ }).tap(); return size === "phone" ? page.getByRole("dialog") : page.getByRole("complementary", { name: "Order", exact: true }); };
    // What the till shows two answers in, over the slow line.
    await page.goto(`/tests/browser/pay-desk.html?scenario=shop&net=1500`);
    await page.waitForFunction(() => window.fixtureReads?.length > 0);
    await page.waitForTimeout(3_600);
    await shot("opening-after-two-answers");
    await page.evaluate(() => sessionStorage.clear());
    await open("scenario=shop");
    await page.getByText("Products", { exact: true }).first().click();
    await expect(page.getByRole("button", { name: /Add Spa robe/ })).toBeVisible();
    await shot("products");
    await page.evaluate(() => sessionStorage.clear());
    await open("scenario=tea");
    let panel = await order();
    await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeEnabled();
    await shot("bill");
    await panel.getByRole("button", { name: /^Cash/ }).first().click();
    await expect(panel.getByRole("textbox").first()).toBeVisible();
    await shot("cash");
    await page.evaluate(() => sessionStorage.clear());
    await open("scenario=tea");
    panel = await order();
    await panel.getByRole("button", { name: "Split payment", exact: true }).click();
    await shot("split");
    await page.evaluate(() => sessionStorage.clear());
    await open("scenario=tea");
    panel = await order();
    await panel.getByRole("button", { name: "Card", exact: true }).click();
    await expect(panel.getByRole("button", { name: /^(Confirm|Taken)/ }).first()).toBeVisible();
    await shot("card");
    await panel.getByRole("button", { name: /^(Confirm|Taken)/ }).first().click();
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    await shot("receipt");
    await context.close();
  });
  test(`${size}: settings`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: size === "phone" ? VIEWPORTS.phone : { width: 1440, height: 900 } });
    const page = await context.newPage();
    for (const [index, role] of ["owner", "manager"].entries()) {
      await page.goto(`/tests/browser/checkout-rules.html?path=/admin/settings&tab=checkoutRules&role=${role}`);
      await expect(page.getByTestId("checkout-tills")).toBeVisible();
      await page.waitForTimeout(500);
      await page.getByTestId("checkout-rules").screenshot({ path: path.join(OUT, `${size}-0${8 + index}-settings-${role}.png`) });
    }
    await context.close();
  });
}
test.afterAll(() => {
  if (!rows.length) return;
  writeFileSync(path.join(OUT, `speed-${rows[0]!.size}.json`), `${JSON.stringify({ net: NET, rows }, null, 2)}\n`);
  for (const row of rows) process.stdout.write(`${row.size} | ${row.what} | ${JSON.stringify(row.marks)}\n  ${row.reads.join("\n  ")}\n`);
});
