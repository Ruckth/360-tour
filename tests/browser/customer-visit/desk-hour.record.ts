import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { VIEWPORTS } from "./counter";

/*
 * What pages that stay ready cost: one hour at the front desk, 30 page changes, on a clock that runs ahead. Counts the
 * queries the page keeps open every ten seconds, and how often it asked something it didn't have.
 *   DESK_OUT=/some/file.json node scripts/heavy.mjs bun run playwright test -c tests/browser/customer-visit/record.config.ts desk-hour
 */
const OUT = path.resolve(process.env.DESK_OUT ?? "test-results/desk-hour.json");
/** The page, and how many seconds they stay on it. An hour in all. */
const HOUR: [string, number][] = [
  ["today", 90], ["chats", 120], ["today", 30], ["checkout", 180], ["today", 60], ["hotel", 90], ["checkout", 240], ["today", 40], ["staff/calendar", 120], ["customers", 40],
  ["customers/nicha", 100], ["checkout", 200], ["chats", 180], ["today", 60], ["staff/calendar", 150], ["checkout", 210], ["today", 30], ["hotel", 120], ["today", 40], ["chats", 240],
  ["checkout", 180], ["customers", 30], ["customers/somchai", 90], ["staff/calendar", 120], ["today", 60], ["checkout", 240], ["chats", 150], ["hotel", 100], ["today", 90], ["checkout", 200],
];
type Fixture = { fixtureOpen: () => string[]; fixtureRouter: { push: (href: string) => void }; visitFixture: { customers: Record<string, string> } };

test("an hour at the front desk", async ({ browser }) => {
  test.setTimeout(900_000);
  expect(HOUR.reduce((all, [, seconds]) => all + seconds, 0)).toBe(3600);
  const context = await browser.newContext({ viewport: VIEWPORTS.phone, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(`/tests/browser/customer-visit.html?switches=off&as=manager&net=20&path=/admin/today`);
  await page.waitForFunction(() => window.fixtureReads?.length > 0, undefined, { timeout: 120_000 });
  const open: number[] = [], asked: Record<string, number> = {};
  for (const [index, [to, seconds]] of HOUR.entries()) {
    await page.evaluate(() => window.startReads());
    if (index) await page.evaluate((next) => {
      const { fixtureRouter, visitFixture } = window as unknown as Fixture;
      fixtureRouter.push(`/admin/${next.replace(/customers\/(\w+)/, (_, name: string) => `customers/${visitFixture.customers[name]}`)}`);
    }, to);
    for (let at = 0; at < seconds; at += 10) {
      // Answers come over a real line, so the clock waits for them a little.
      for (let step = 0; step < 5; step++) { await page.clock.runFor(at || step > 3 ? 2_000 : 200); await page.waitForTimeout(at ? 1 : 60); }
      open.push(await page.evaluate(() => (window as unknown as Fixture).fixtureOpen().length));
    }
    asked[to.split("/")[0]!] = (asked[to.split("/")[0]!] ?? 0) + await page.evaluate(() => window.fixtureReads.length);
  }
  await context.close();
  const total = Object.values(asked).reduce((all, count) => all + count, 0);
  const row = { mean: Math.round(open.reduce((all, count) => all + count, 0) / open.length * 10) / 10, most: Math.max(...open), asked: total, perPage: asked };
  process.stdout.write(`Kept open: ${row.mean} on average, ${row.most} at most. Asked ${row.asked} times.\n`);
  mkdirSync(path.dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(row, null, 1)}\n`);
});
