import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { VIEWPORTS, type Size } from "./counter";

/*
 * How long the visit page keeps someone waiting, over a line where every answer and every file takes NET ms. It counts
 * waiting in a row, not this computer's speed: times are given in NET, so 4.2 means about four answers one after another.
 *   CV_SPEED_OUT=/some/file.json node scripts/heavy.mjs bun run playwright test -c tests/browser/customer-visit/record.config.ts speed
 */
const NET = Number(process.env.CV_NET ?? 600);
const OUT = path.resolve(process.env.CV_SPEED_OUT ?? "test-results/customer-visit-speed.json");

type Marks = Record<string, number>;
type Row = { size: Size; as: string; what: string; marks: Marks; reads: string[]; files: number };
const rows: Row[] = [];

/** First moment each thing is on screen, from the tap (or the page's start) on. */
const WATCH = `(() => {
  const seen = (element) => !!element && element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const says = (words) => {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) if (texts.currentNode.data.includes(words) && seen(texts.currentNode.parentElement)) return true;
    return false;
  };
  const open = (tab) => [...document.querySelectorAll("nav[aria-label='Customer page'] [aria-current=page]")].some((link) => link.textContent.trim() === tab);
  const step = () => document.querySelector("[data-step-card]");
  const ready = {
    name: (want) => [...document.querySelectorAll("h1")].some((title) => seen(title) && title.textContent.includes(want)),
    step: () => { const step = document.querySelector("[data-step-card] section"); return seen(step) && !document.querySelector("[data-step-card] [data-loading]"); },
    // Cards show one by one from the top (page/UntilLoaded.tsx): the first of them, and all.
    card: () => [...document.querySelectorAll("[data-column] section")].some(seen),
    cards: () => [...document.querySelectorAll("[data-column]")].some(seen),
    list: () => [...document.querySelectorAll("a[href*='visit']")].some(seen),
    // The tab's own page, and nothing in it still loading.
    files: () => says("Add files") && !document.querySelector("[data-loading]"),
    transactions: () => open("Money") && !step() && !document.querySelector("[data-loading], [aria-busy=true]"),
    profile: () => open("Profile") && !step() && !document.querySelector("[data-loading], [aria-busy=true]"),
  };
  window.watchFor = (want, asks) => {
    const from = performance.now(), marks = {};
    window.from = from;
    window.startReads?.();
    window.marks = marks;
    const look = () => {
      // The step and the cards of the one before stay on screen until the new name is there.
      const there = !("name" in asks) || marks.name !== undefined;
      for (const [mark, about] of Object.entries(asks)) if (marks[mark] === undefined && (mark === "name" || there) && (mark in ready ? ready[mark](about ?? want) : says(about))) marks[mark] = performance.now() - from;
      if (window.marks === marks) requestAnimationFrame(look);
    };
    look();
  };
})()`;

async function open(page: Page, as: string, at: string) {
  await page.addInitScript(WATCH);
  // Every file the page fetches late takes NET ms too, each on its own, as over one HTTP/2 connection.
  await page.route(/\/assets\/.*\.(js|css)$/, async (route) => { await new Promise((resolve) => setTimeout(resolve, NET)); await route.continue(); });
  await page.goto(`/tests/browser/customer-visit.html?switches=all&net=${NET}&as=${as}&path=${encodeURIComponent(at)}`);
}
/** Everything has come: no placeholder, and no answer on its way for a while. */
async function settled(page: Page) {
  await page.waitForFunction(() => window.fixtureReads.length > 0 && window.fixtureReads.every((read) => read.answered !== undefined) && !document.querySelector("[data-loading]"), undefined, { timeout: 60_000 });
  await page.waitForTimeout(NET * 2.5);
  await page.waitForFunction(() => window.fixtureReads.every((read) => read.answered !== undefined) && !document.querySelector("[data-loading]"), undefined, { timeout: 60_000 });
}
async function measure(page: Page, size: Size, as: string, what: string, want: string, asks: Record<string, string | null>, act: () => Promise<unknown>) {
  const files: string[] = [];
  const count = (request: { url(): string }) => { if (/\/assets\/.*\.js/.test(request.url())) files.push(request.url()); };
  page.on("request", count);
  await page.evaluate(([name, marks]) => (window as unknown as { watchFor: (name: unknown, marks: unknown) => void }).watchFor(name, marks), [want, asks] as const);
  await act();
  await expect.poll(() => page.evaluate(() => Object.keys((window as unknown as { marks: object }).marks).length), { timeout: 60_000 }).toBe(Object.keys(asks).length);
  await settled(page);
  page.off("request", count);
  const { marks, reads } = await page.evaluate(() => ({ marks: (window as unknown as { marks: Marks }).marks, reads: window.fixtureReads.map((read) => `${read.wave} ${read.name} ${Math.round(read.asked)}`) }));
  rows.push({ size, as, what, marks: Object.fromEntries(Object.entries(marks).map(([mark, at]) => [mark, Math.round(at / NET * 100) / 100])), reads: reads.map((read) => read.replace(/ \d+$/, "")), files: files.length });
}

for (const size of ["phone", "desktop"] as const) for (const as of ["owner", "therapist"] as const) {
  test(`${size} ${as}`, async ({ browser }) => {
    test.setTimeout(400_000);
    const context = await browser.newContext({ viewport: VIEWPORTS[size], hasTouch: size === "phone", isMobile: size === "phone" });
    const page = await context.newPage();
    const press = (name: RegExp, root = page.locator("body"), only = "a") => { const link = root.locator(only).and(page.getByRole("link", { name })).first(); return size === "phone" ? link.tap() : link.click(); };
    await open(page, as, "/admin/customers?scope=today");
    await expect(page.getByRole("link", { name: /Nicha/ }).first()).toBeVisible({ timeout: 120_000 });
    await settled(page);
    await measure(page, size, as, "list to first customer", "Nicha", { name: null, step: null, card: null, cards: null }, () => press(/Nicha/));
    const beside = page.getByLabel("Today’s visits").first();
    await measure(page, size, as, "to another who is here", "Somchai", { name: null, step: null, card: null, cards: null }, () => press(/Somchai/, beside));
    await measure(page, size, as, "back to an earlier customer", "Nicha", { name: null, step: null, card: null, cards: null }, () => press(/Nicha/, beside));
    const tabs = page.getByRole("navigation", { name: "Customer page" });
    if (as === "owner") {
      await measure(page, size, as, "Files tab", "", { page: "Add files", files: null }, () => press(/Files/, tabs));
      await measure(page, size, as, "Money tab", "", { transactions: null }, () => press(/Money/, tabs));
      await measure(page, size, as, "Profile tab", "", { "profile": null }, () => press(/Profile/, tabs));
      await measure(page, size, as, "back to the Visit tab", "Nicha", { step: null, card: null, cards: null }, () => press(/Visit/, tabs));
    }
    await measure(page, size, as, "to the next of the day", "Anna", { name: null, step: null, card: null, cards: null }, () => press(/Anna/, beside, "a[href*='visit=a_']"));
    await measure(page, size, as, "back to the list", "", { list: null }, () => size === "phone" ? press(/^Today$/, beside) : page.goBack());
    await context.close();
  });
}
test("a page opened by its address", async ({ browser }) => {
  test.setTimeout(400_000);
  for (const size of ["phone", "desktop"] as const) {
    const page = await browser.newPage({ viewport: VIEWPORTS[size] });
    await page.addInitScript(`${WATCH};addEventListener("DOMContentLoaded", () => window.watchFor("Nicha", { name: null, step: null, card: null, cards: null }))`);
    await open(page, "therapist", "/admin/customers/nicha");
    await page.waitForFunction(() => window.fixtureReads?.length > 0, undefined, { timeout: 60_000 });
    await page.evaluate(() => { (window as unknown as { first: number }).first = window.fixtureReads[0]!.asked - (window as unknown as { from: number }).from; });
    await expect.poll(() => page.evaluate(() => Object.keys((window as unknown as { marks: object }).marks).length), { timeout: 60_000 }).toBe(4);
    await settled(page);
    const { marks, reads } = await page.evaluate(() => ({ marks: (window as unknown as { marks: Marks }).marks, reads: window.fixtureReads.map((read) => `${read.wave} ${read.name}`) }));
    // From the first read on: the fixture's own start is not the app's.
    const first = await page.evaluate(() => (window as unknown as { first: number }).first);
    rows.push({ size, as: "therapist", what: "opened by its address", marks: Object.fromEntries(Object.entries(marks).map(([mark, at]) => [mark, Math.round((at - first) / NET * 100) / 100])), reads, files: 0 });
    await page.close();
  }
});
test.afterAll(() => {
  mkdirSync(path.dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify({ net: NET, rows }, null, 2)}\n`);
  for (const row of rows) process.stdout.write(`${row.size} ${row.as} | ${row.what} | ${JSON.stringify(row.marks)} | reads ${row.reads.length}, files ${row.files}\n`);
});
