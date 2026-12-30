import { expect, test, type Page } from "@playwright/test";

/*
 * The line at the top that says there is no connection (global/ConnectionStrip), on the real pages: one line, never on a
 * button, and the page makes room for that one row and no more.
 */
type Fixture = { fixtureLine: (next: { isWebSocketConnected?: boolean; inflightMutations?: number }) => void };
const line = (page: Page, isWebSocketConnected: boolean, inflightMutations = 0) => page.evaluate((next) => (window as unknown as Fixture).fixtureLine(next), { isWebSocketConnected, inflightMutations });
const strip = (page: Page) => page.locator("[data-connection-strip]");
/** Controls whose words or icon the line lies on, with how many pixels. */
const covered = (page: Page) => page.evaluate(() => {
  const under = document.querySelector("[data-connection-strip]")!.getBoundingClientRect();
  const shown = [...document.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [role=tab], [role=button]")].filter((part) => part.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  return shown.flatMap((part) => {
    const box = part.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(part);
    // What a person looks at: its picture and words, or its own box when it has a border or a colour.
    const inked = [...range.getClientRects(), ...[...part.querySelectorAll("svg, img")].map((icon) => icon.getBoundingClientRect())];
    const style = getComputedStyle(part), solid = parseFloat(style.borderTopWidth) > 0 || !/rgba\(0, 0, 0, 0\)|transparent/.test(style.backgroundColor);
    const top = solid ? box.top : Math.min(...inked.filter((one) => one.width && one.height).map((one) => one.top));
    const deep = Math.round(under.bottom - top);
    return box.width > 1 && box.height > 1 && box.bottom > under.top && Number.isFinite(top) && deep > 0 ? [`${part.getAttribute("aria-label") ?? part.textContent.trim().slice(0, 40)}: ${deep} px`] : [];
  });
});
const offlineLines = (page: Page) => page.locator("[data-connection-strip], [data-offline-line]").filter({ visible: true });
const VISIT = "customer-visit.html?switches=off&as=owner&path=", STOCK = "stock.html?as=owner&path=";
const PAGES = [
  ...["today", "checkout", "hotel", "staff/calendar", "chats", "customers", "customers/nicha", "marketing/dashboard"].map((path) => VISIT + encodeURIComponent(`/admin/${path}`)),
  ...["balances", "purchasing", "valuation", "counts"].map((path) => STOCK + encodeURIComponent(`/admin/stock/${path}`)),
  "guest-booking.html?header", "guest-booking.html?header&lang=th",
];

for (const [size, viewport] of [["phone", { width: 390, height: 844 }], ["tablet", { width: 820, height: 1180 }], ["computer", { width: 1280, height: 800 }]] as const) {
  test(`${size}: one line on every page, on no button, and the page moves by no more than its height`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(viewport);
    const wrong: string[] = [];
    for (const address of PAGES) {
      await page.goto(`/tests/browser/${address}`);
      await page.waitForFunction(() => document.querySelector("h1, h2, main button") && !document.querySelector("[data-loading]"), undefined, { timeout: 60_000 });
      await page.waitForTimeout(500);
      await expect(strip(page)).toHaveCount(0);
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      await line(page, false);
      await page.waitForTimeout(1_000);
      await expect(offlineLines(page).filter({ hasText: "No connection." })).toHaveCount(0);
      await expect(offlineLines(page), address).toHaveCount(1, { timeout: 8_000 });
      const own = !await strip(page).isVisible();
      if (!own) {
        wrong.push(...(await covered(page)).map((part) => `${address}: ${part}`));
        // One row, whole.
        expect(await strip(page).evaluate((node) => [node.getBoundingClientRect().height <= 24, node.scrollWidth <= node.clientWidth]), address).toEqual([true, true]);
        expect(Math.abs(await page.evaluate(() => document.documentElement.scrollHeight) - height), address).toBeLessThanOrEqual(20);
      }
      if (process.env.STRIP_SHOTS) await page.screenshot({ path: `${process.env.STRIP_SHOTS}/strip-${size}-${address.replace(/.*%2Fadmin%2F|\.html\?/g, "").replace(/\W+/g, "-")}.png` });
      await line(page, true);
      await expect(strip(page)).toHaveCount(0);
      // The room goes with it.
      expect(await page.evaluate(() => document.documentElement.scrollHeight), address).toBe(height);
    }
    expect(wrong).toEqual([]);
  });
}

test("phone: says what waits, in the guest's words, and a tap goes through", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tests/browser/guest-booking.html?header&lang=th");
  await line(page, false, 1);
  await expect(strip(page)).toHaveText("ไม่มีการเชื่อมต่อ ยังไม่ได้บันทึก โปรดเปิดหน้านี้ไว้", { timeout: 8_000 });
  expect(await page.evaluate(() => document.elementFromPoint(195, 8)?.closest("[data-connection-strip]") ?? null)).toBeNull();
  await line(page, false, 0);
  await expect(strip(page)).toContainText("แสดงข้อมูลที่โหลดเมื่อ");
  await line(page, true);
  await expect(strip(page)).toHaveCount(0);
});
