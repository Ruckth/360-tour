import { readFileSync } from "node:fs";
import { openDesk } from "./helpers/desk-taps";
import { expect, test, type Page } from "@playwright/test";
import { openBookingForm } from "./helpers/stay-hand";

/*
 * The line at the top that says there is no connection (global/ConnectionStrip), on the real pages: one line, never on a
 * button, and the page makes room for that line and no more.
 */
const LANGS = ["en", "th", "de", "es", "fr", "hi", "it", "ja", "ko", "ru", "zh-CN"];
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
      const tall = () => page.evaluate(() => document.documentElement.scrollHeight);
      await line(page, false);
      await page.waitForTimeout(1_000);
      await expect(offlineLines(page).filter({ hasText: "No connection." })).toHaveCount(0);
      await expect(offlineLines(page), address).toHaveCount(1, { timeout: 8_000 });
      const own = !await strip(page).isVisible();
      // One row, whole. A guest's own language may need two on a phone: its letters are the device's, some wider than others.
      const rows = size === "phone" && address.includes("lang=") ? 2 : 1;
      if (!own) {
        wrong.push(...(await covered(page)).map((part) => `${address}: ${part}`));
        expect(await strip(page).evaluate((node, most) => [node.getBoundingClientRect().height <= most, node.scrollWidth <= node.clientWidth], rows * 20 + 4), address).toEqual([true, true]);
      }
      const height = await tall();
      if (process.env.STRIP_SHOTS) await page.screenshot({ path: `${process.env.STRIP_SHOTS}/strip-${size}-${address.replace(/.*%2Fadmin%2F|\.html\?/g, "").replace(/\W+/g, "-")}.png` });
      await line(page, true);
      await expect(strip(page)).toHaveCount(0);
      // The room was the line's and goes with it. Measured afterwards: on a first visit the letters' font still arrives
      // after the page is there and makes some pages 8 px taller by itself.
      const room = height - await tall();
      expect([room >= 0, room <= rows * 20], `${address}: ${room} px`).toEqual([true, true]);
      expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--strip")), address).toBe("");
    }
    expect(wrong).toEqual([]);
  });
}

/** How far the page's first words are below the header, and what the line and the header take at the top. */
const top = (page: Page) => page.evaluate(() => {
  const header = document.querySelector("header")!, under = document.querySelector("[data-connection-strip]"), walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let first = Infinity;
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement!;
    if (!walker.currentNode.textContent!.trim() || header.contains(parent) || parent.closest(".sr-only, script, style, [data-connection-strip]") || !parent.checkVisibility()) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    const box = range.getBoundingClientRect();
    if (box.width > 1 && box.height > 1) first = Math.min(first, box.top);
  }
  const bar = header.getBoundingClientRect();
  return { gap: Math.round(first - bar.bottom), header: Math.round(bar.top), line: Math.round(under?.getBoundingClientRect().height ?? 0), room: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--strip")) };
});

test("small phone: the guest header and page start below the line in every language, however many rows it takes", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/tests/browser/guest-booking.html?header&path=/booking");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const rows: number[] = [], at = async (width: number) => {
    await page.setViewportSize({ width, height: 700 });
    await page.waitForTimeout(200);
    return top(page);
  };
  const before = { 320: await at(320), 390: await at(390) };
  await line(page, false, 1);
  await expect(strip(page)).toBeVisible({ timeout: 8_000 });
  for (const lang of LANGS) {
    const words = (JSON.parse(readFileSync(`messages/${lang}.json`, "utf8")) as { Connection: { saving: string; shown: string } }).Connection;
    for (const text of [words.saving, words.shown.replace("{time}", "23 Dec, 14:05")]) {
      await strip(page).evaluate((node, next) => { node.setAttribute("lang", next.lang); node.textContent = next.text; }, { lang, text });
      for (const width of [390, 320] as const) {
        const after = await at(width);
        expect(after, `${lang} at ${width} px: ${text}`).toEqual({ ...before[width], line: after.line, header: after.line, room: after.line });
        rows.push(after.line / 20);
      }
    }
  }
  // Some take one row and some two: the point of this test.
  expect([Math.min(...rows), Math.max(...rows)]).toEqual([1, 2]);
});

test("phone: a view that fills the screen starts below the line", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/tests/browser/${STOCK}${encodeURIComponent("/admin/stock/balances")}`);
  await page.getByRole("button", { name: "Count mode" }).click({ timeout: 60_000 });
  await expect(page.getByRole("dialog", { name: /^Count mode/ })).toBeVisible();
  await line(page, false, 1);
  await expect(strip(page)).toBeVisible({ timeout: 8_000 });
  expect(await covered(page)).toEqual([]);
  const title = await page.getByRole("dialog", { name: /^Count mode/ }).getByRole("heading").first().boundingBox();
  expect(title!.y).toBeGreaterThanOrEqual(20);
  // Chats has no line in its fixture, so only the room is made here.
  await page.goto("/tests/browser/chats.html?path=/admin/chats");
  await page.locator("[data-fixture-ready]").waitFor();
  await page.getByText("Anna M", { exact: false }).first().click();
  const chat = page.getByTestId("admin-chat-detail-dialog"), first = () => chat.locator("button").first().boundingBox();
  await expect(chat).toBeVisible();
  await page.waitForTimeout(300);
  const before = await first();
  await page.evaluate(() => document.documentElement.style.setProperty("--strip", "20px"));
  expect((await first())!.y).toBe(before!.y + 20);
});

test("phone: a side sheet and the New booking window start below the line and end where the screen does", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDesk(page);
  const dialog = page.getByRole("dialog"), box = async () => { await page.waitForTimeout(400); return (await dialog.boundingBox())!; };
  const close = () => dialog.getByRole("button", { name: "Close" }).first().boundingBox();
  // The desk fixture has no line, so only the room is made here.
  const room = (px: number) => page.evaluate((height) => document.documentElement.style.setProperty("--strip", height), `${px}px`);
  await openBookingForm(page);
  // The form itself: on a first open a frame with the same title stands in until its code arrives.
  await expect(dialog.getByRole("textbox").first()).toBeVisible();
  await box();
  const title = async () => (await dialog.getByRole("heading", { name: "New booking" }).boundingBox())!.y, before = await title();
  await room(20);
  expect(await title()).toBe(before + 20);
  await room(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.locator("[data-slot=event-calendar-event]").first().click();
  await expect(dialog).toBeVisible();
  const open = await box(), x = await close();
  await room(20);
  const lower = await box();
  expect([lower.y, lower.y + lower.height]).toEqual([open.y + 20, open.y + open.height]);
  expect((await close())!.y).toBe(x!.y + 20);
});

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
