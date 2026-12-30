import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { VIEWPORTS } from "./counter";

/*
 * How long the busiest staff pages keep someone waiting on a phone: every answer takes NET ms and the processor is four
 * times slower. For each page: opened by its address, tapped in the menu, and opened again within two minutes.
 *   PAGES_OUT=/some/file.json node scripts/heavy.mjs bun run playwright test -c tests/browser/customer-visit/record.config.ts pages
 * The page's code is all in the fixture already, so this counts waiting for answers and drawing, not for files.
 */
const NET = Number(process.env.PAGES_NET ?? 150), RUNS = Number(process.env.PAGES_RUNS ?? 3);
const OUT = path.resolve(process.env.PAGES_OUT ?? "test-results/pages-ready.json");
const only = process.env.PAGES_ONLY;

/** `from`: the page they come from. */
const PAGES: { name: string; fixture: string; path: string; from: string }[] = [
  { name: "Today", fixture: "customer-visit.html?switches=off", path: "/admin/today", from: "/admin/chats" },
  { name: "Checkout", fixture: "customer-visit.html?switches=off", path: "/admin/checkout", from: "/admin/today" },
  { name: "Hotel", fixture: "customer-visit.html?switches=off", path: "/admin/hotel", from: "/admin/today" },
  { name: "Spa", fixture: "customer-visit.html?switches=off", path: "/admin/staff/calendar", from: "/admin/today" },
  { name: "Chats", fixture: "customer-visit.html?switches=off", path: "/admin/chats", from: "/admin/today" },
  { name: "Customers", fixture: "customer-visit.html?switches=off", path: "/admin/customers", from: "/admin/today" },
  { name: "One customer", fixture: "customer-visit.html?switches=off", path: "/admin/customers/nicha", from: "/admin/customers" },
  { name: "Stock balances", fixture: "stock.html?as=owner", path: "/admin/stock/balances", from: "/admin/today" },
  { name: "Valuation", fixture: "stock.html?as=owner", path: "/admin/stock/valuation", from: "/admin/stock/balances" },
  { name: "Purchasing", fixture: "stock.html?as=owner", path: "/admin/stock/purchasing", from: "/admin/stock/balances" },
  { name: "Transfers", fixture: "stock.html?as=owner", path: "/admin/stock/expansion", from: "/admin/stock/balances" },
  { name: "Marketing dashboard", fixture: "customer-visit.html?switches=off&reports=filled", path: "/admin/marketing/dashboard", from: "/admin/today" },
  { name: "Profitability", fixture: "customer-visit.html?switches=off&reports=filled", path: "/admin/marketing/profitability", from: "/admin/marketing/dashboard" },
];

type Seen = { ms: number; waits: number; asked: number; names: string[] };
type Fixture = { fixtureRouter: { push: (href: string) => void; latestLocation: () => { pathname: string } }; visitFixture?: { customers: Record<string, string> }; startWatch: () => void; seen: { from: number; busy: number; text: string } };

/** Follows the page from a moment on: when it last showed a placeholder, a spinner, or other words than before. */
const WATCH = `(() => {
  const waiting = () => [...document.querySelectorAll("[data-loading], [data-slot=skeleton], [aria-busy=true], main [class*='animate-spin'], main [class*='animate-pulse'], [data-slot=stat] ")].some((part) =>
    (part.matches("[data-slot=stat]") ? part.textContent.includes("…") : true) && part.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  const words = () => (document.querySelector("main") ?? document.body).innerText.replace(/\\d+ (sec|min)\\w*/g, "");
  window.startWatch = () => {
    window.startReads?.();
    const seen = window.seen = { from: performance.now(), busy: performance.now(), text: "" };
    const look = () => {
      if (window.seen !== seen) return;
      const text = words();
      if (text !== seen.text || waiting()) { seen.busy = performance.now(); seen.text = text; }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  };
  window.startWatch();
})()`;

/** Nothing on its way any more, and nothing has changed for a while. */
async function settled(page: Page) {
  await page.waitForFunction((quiet) => {
    const { seen } = window as unknown as Fixture;
    return window.fixtureReads.every((read) => read.answered !== undefined) && performance.now() - seen.busy > quiet;
  }, NET * 5, { timeout: 60_000, polling: 100 });
}
const read = (page: Page): Promise<Seen> => page.evaluate(() => {
  const { seen } = window as unknown as Fixture, reads = window.fixtureReads.filter((ask) => ask.asked <= seen.busy);
  return { ms: Math.round(seen.busy - seen.from), waits: Math.max(0, ...reads.map((ask) => ask.wave)), asked: window.fixtureReads.length, names: window.fixtureReads.map((ask) => `${ask.wave} ${ask.name}`) };
});

async function phone(browser: Browser, fixture: string, at: string) {
  const context = await browser.newContext({ viewport: VIEWPORTS.phone, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.addInitScript(WATCH);
  const slow = await context.newCDPSession(page);
  await slow.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.goto(`/tests/browser/${fixture}&net=${NET}&path=${encodeURIComponent(at)}`);
  await page.waitForFunction(() => window.fixtureReads?.length > 0, undefined, { timeout: 120_000 });
  return { context, page };
}
/** A finger goes down on the link, and up 80 ms later. A link the phone keeps in its menu is put on the page for it. */
async function tap(page: Page, to: string) {
  // A row of the customer list opens the quick view, so the page's own link is put there too.
  const inMenu = to.startsWith("/admin/customers/") || !await page.locator(`a[href="${to}"]:visible`).count();
  if (inMenu) await page.evaluate((href) => {
    const link = Object.assign(document.createElement("a"), { href, textContent: "menu" });
    link.dataset.menu = "";
    link.style.cssText = "position:fixed;top:0;left:0;z-index:999;padding:12px;background:#fff";
    link.addEventListener("click", (event) => { event.preventDefault(); link.remove(); (window as unknown as Fixture).fixtureRouter.push(href); });
    document.body.append(link);
  }, to);
  const link = page.locator(inMenu ? "a[data-menu]" : `a[href="${to}"]:visible`).first();
  await link.scrollIntoViewIfNeeded();
  const box = (await link.boundingBox())!;
  const touch = await page.context().newCDPSession(page), point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.evaluate(() => (window as unknown as Fixture).startWatch());
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await page.waitForTimeout(80);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForFunction((href) => (window as unknown as Fixture).fixtureRouter.latestLocation().pathname === href, to, { timeout: 10_000 });
}
const middle = (all: Seen[]) => [...all].sort((a, b) => a.ms - b.ms)[Math.floor((all.length - 1) / 2)]!;
const rows: Record<string, unknown>[] = [];

for (const { name, fixture, path: to, from } of PAGES.filter((page) => !only || only.split(",").includes(page.name))) {
  test(name, async ({ browser }) => {
    test.setTimeout(600_000);
    const first: Seen[] = [], tapped: Seen[] = [], back: Seen[] = [];
    for (let run = 0; run < RUNS; run++) {
      const cold = await phone(browser, fixture, to);
      const start = await cold.page.evaluate(() => { const { seen } = window as unknown as Fixture; return window.fixtureReads[0]!.asked - seen.from; });
      await settled(cold.page);
      const seen = await read(cold.page);
      // From the first question on: the fixture's own start is not the app's.
      first.push({ ...seen, ms: Math.round(seen.ms - start) });
      await cold.context.close();

      const { context, page } = await phone(browser, fixture, from);
      await settled(page);
      // The person looks at the page for a moment before going on.
      await page.waitForTimeout(3_000);
      // Real links carry the customer's id.
      const real = await page.evaluate((path) => path.replace(/customers\/(\w+)/, (all, name: string) => `customers/${(window as unknown as Fixture).visitFixture?.customers[name] ?? name}`), to);
      await tap(page, real);
      await settled(page);
      tapped.push(await read(page));
      await page.evaluate((href) => { const app = window as unknown as Fixture; app.startWatch(); app.fixtureRouter.push(href); }, from);
      await settled(page);
      await page.waitForTimeout(1_000);
      await tap(page, real);
      await settled(page);
      back.push(await read(page));
      expect(await page.evaluate(() => document.querySelector("main")?.innerText.length ?? 0)).toBeGreaterThan(20);
      await context.close();
    }
    const row = { name, first: middle(first), tapped: middle(tapped), back: middle(back) };
    rows.push(row);
    process.stdout.write(`${name} | ${[row.first, row.tapped, row.back].map((seen) => `${seen.ms} ms, ${seen.waits} waits, ${seen.asked} asked`).join(" | ")}\n`);
  });
}
test.afterAll(() => {
  if (!rows.length) return;
  mkdirSync(path.dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify({ net: NET, runs: RUNS, rows }, null, 1)}\n`);
});
