import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Counter, OUT, save, TAP_DOT, VIEWPORTS, type Size } from "./counter";
import { FLOWS } from "./flows";

/*
 * Records the twelve everyday tasks: video, stills and counts, into CV_RECORD_DIR (flows.json).
 *   CV_RECORD_DIR=/some/folder node scripts/heavy.mjs bun run playwright test -c tests/browser/customer-visit/record.config.ts
 * CV_FLOWS=1,2,3 records only those.
 */
const only = process.env.CV_FLOWS?.split(",").map(Number);

async function open(browser: Browser, size: Size, person: "owner" | "manager" | "cashier", video: boolean) {
  const viewport = VIEWPORTS[size];
  const context = await browser.newContext({
    viewport, hasTouch: size === "phone", isMobile: size === "phone", permissions: ["clipboard-read", "clipboard-write"],
    ...(video ? { recordVideo: { dir: test.info().outputPath("video"), size: viewport } } : {}),
  });
  await context.addInitScript(TAP_DOT);
  const page = await context.newPage();
  const landing = person === "cashier" ? "/admin/checkout" : "/admin/today";
  await page.goto(`/tests/browser/customer-visit.html?as=${person}&path=${landing}`);
  await ready(page, person);
  return { context, page };
}
async function ready(page: Page, person: string) {
  await expect(page.getByText(person === "cashier" ? "Thai massage" : "Upcoming spa appointments").first()).toBeVisible({ timeout: 30_000 });
  if (person !== "cashier") await expect(page.getByText("James Porter").first()).toBeVisible();
  await page.waitForTimeout(1000);
}

for (const flow of FLOWS.filter((row) => !only || only.includes(row.flow))) {
  const base = { flow: flow.flow, key: flow.key, title: flow.title, goal: flow.goal, canDoToday: flow.canDoToday, limits: flow.limits };
  const stem = `${String(flow.flow).padStart(2, "0")}-${flow.key}`;

  for (const size of ["desktop", "phone"] as const) {
    test(`${stem} ${size}`, async ({ browser }) => {
      const { context, page } = await open(browser, size, "owner", true);
      const counter = new Counter(page, size, stem);
      await counter.still("start");
      await flow.run(counter, page);
      await page.waitForTimeout(1200);
      await counter.still("end");
      await context.close();
      const video = `${stem}-${size}.webm`;
      await page.video()!.saveAs(path.join(OUT, video));
      save(base, { [size]: { ...counter.counts, steps: counter.steps, video }, who: { owner: { can: flow.canDoToday, how: "As recorded." } } });
    });
  }

  test(`${stem} manager`, async ({ browser }) => {
    const { context, page } = await open(browser, "desktop", "manager", false);
    await (flow.manager?.run ?? flow.run)(new Counter(page, "desktop", null), page);
    await context.close();
    save(base, { who: { manager: { can: flow.canDoToday, how: flow.manager?.how ?? "The same way as the owner." } } });
  });

  test(`${stem} cashier`, async ({ browser }) => {
    const { context, page } = await open(browser, "desktop", "cashier", false);
    // The till has no navigation: whatever is not on Checkout is out of reach.
    await expect(page.getByRole("link", { name: /^(Today|Customers|Staff bookings|Hotel bookings)$/ })).toHaveCount(0);
    await flow.cashier.run?.(new Counter(page, "desktop", null), page);
    await context.close();
    save(base, { who: { cashier: { can: flow.cashier.can, how: flow.cashier.how } } });
  });
}
