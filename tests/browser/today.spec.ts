import { expect, test, type Page } from "@playwright/test";
import { DESK_NOW } from "./helpers/desk-taps";

/* Today on a full day, an empty one, for the spa desk, without money and with reads that fail (today-fixture.tsx). */
test.use({ timezoneId: "Asia/Bangkok" });
const SIZES = { phone: { width: 390, height: 844 }, computer: { width: 1440, height: 900 } };
const shots = process.env.TODAY_SHOTS;
const open = async (page: Page, query = "") => {
  await page.clock.setFixedTime(DESK_NOW);
  await page.goto(`/tests/browser/today.html${query}`);
  await expect(page.locator("[data-fixture-ready] a").first()).toBeVisible();
};
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.screenshot({ path: `${shots}/${name}.png`, animations: "disabled" });
  await page.screenshot({ path: `${shots}/${name}-whole.png`, fullPage: true, animations: "disabled" });
};
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
const small = (page: Page) => page.locator("main button:visible, main a:visible").evaluateAll((all) =>
  all.filter((one) => one.getBoundingClientRect().height < 43.5).map((one) => `${one.textContent} ${Math.round(one.getBoundingClientRect().height)}`));
/** Buttons drawn as the one filled action. */
const filled = (page: Page) => page.locator("main button:visible").evaluateAll((all) =>
  all.filter((one) => one.className.split(" ").includes("bg-primary")).map((one) => one.textContent));

for (const [size, viewport] of Object.entries(SIZES)) test.describe(size, () => {
  test.use({ viewport, hasTouch: size === "phone" });

  test("a full day: what waits, the money, the counts in one row and every list", async ({ page }) => {
    await open(page);
    const waiting = page.getByRole("region", { name: "Waiting for you" });
    await expect(waiting.getByRole("link", { name: /Message did not arrive: Farid Holm/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^In today ฿48,250 · refunds ฿2,500$/ })).toBeVisible();
    await fits(page);
    if (size === "phone") {
      expect(await small(page)).toEqual([]);
      // Four counts, one row, a finger high.
      const boxes = await page.getByRole("region", { name: "Hotel" }).getByRole("link").evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map(({ top, height }) => [Math.round(top), Math.round(height)]));
      expect(boxes).toHaveLength(4);
      expect(new Set(boxes.map(([top]) => top)).size).toBe(1);
      for (const [, height] of boxes) expect(height).toBeGreaterThanOrEqual(44);
    } else {
      // The lists stand side by side.
      const tops = await Promise.all(["Arrivals", "Leaving", "Owing", "Spa"].map(async (name) => Math.round((await page.getByRole("region", { name, exact: true }).boundingBox())!.y)));
      expect(new Set(tops).size).toBe(1);
    }
    await expect(page.getByRole("link", { name: /^Balance due: 8 stays/ })).toBeVisible();
    const arrivals = page.getByRole("region", { name: "Arrivals" });
    await expect(arrivals.getByRole("listitem")).toHaveCount(8);
    await shot(page, `full-${size}`);
    await arrivals.getByRole("button", { name: "Show all 12: Arrivals" }).click();
    await expect(arrivals.getByRole("listitem")).toHaveCount(12);
    await expect(page.getByRole("region", { name: "Leaving" }).getByRole("heading")).toHaveText("Leaving 9");
    await expect(page.getByRole("region", { name: "Owing" }).getByRole("heading")).toHaveText("Owing 8");
  });

  test("the day's receipts open on a tap", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: /^In today/ }).click();
    const receipts = page.getByRole("list", { name: "Receipts" });
    await expect(receipts.getByRole("link")).toHaveCount(3);
    await fits(page);
    await shot(page, `money-${size}`);
  });

  test("visits not closed: paid ones picked, one Confirm, and the line goes when all are done", async ({ page }) => {
    await open(page);
    const line = page.getByRole("button", { name: "4 visits not closed" });
    await line.click();
    const confirm = page.getByRole("button", { name: "Confirm 2 visits" });
    await expect(confirm).toBeVisible();
    expect(await filled(page)).toEqual(["Confirm 2 visits"]);
    if (size === "phone") expect(await small(page)).toEqual([]);
    await fits(page);
    await shot(page, `close-${size}`);
    await page.getByRole("group", { name: "Bruno Vale" }).getByRole("button", { name: "No-show" }).click();
    await page.getByRole("group", { name: "Dario Fenn" }).getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Confirm 4 visits" }).click();
    await expect(page.getByRole("button", { name: /visits? not closed/ })).toHaveCount(0);
    // The button went with its line: the keyboard stays with the list.
    await expect(page.getByRole("heading", { name: "Waiting for you" })).toBeFocused();
  });

  test("nothing moves from under a finger when the waiting list comes in", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "4 visits not closed" })).toBeVisible();
    // The next time on this device, over a slow line: where the counts and the lists stand in every frame.
    await page.addInitScript(() => {
      const seen: Record<string, number[]> = { Hotel: [], Arrivals: [] };
      Object.assign(window, { seen });
      const look = () => {
        for (const [name, tops] of Object.entries(seen)) {
          const top = document.querySelector(`section[aria-label="${name}"]`)?.getBoundingClientRect().top;
          if (top !== undefined && Math.abs(top - (tops.at(-1) ?? -99)) > 1) tops.push(Math.round(top));
        }
        requestAnimationFrame(look);
      };
      look();
    });
    await page.goto("/tests/browser/today.html?late=400");
    await expect(page.getByRole("button", { name: "4 visits not closed" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Arrivals" }).getByRole("listitem")).toHaveCount(8);
    const seen = await page.evaluate(() => (window as unknown as { seen: Record<string, number[]> }).seen);
    expect(seen.Hotel).toHaveLength(1);
    expect(seen.Arrivals).toHaveLength(1);
  });

  test("the guest's visit page on: its link stands beside each name", async ({ page }) => {
    await open(page, "?visit=1");
    await expect(page.getByRole("region", { name: "Arrivals" }).getByRole("link", { name: /Open visit/ }).first()).toBeVisible();
    await fits(page);
    await shot(page, `visit-${size}`);
  });

  test("an empty day says so and keeps the counts", async ({ page }) => {
    await open(page, "?day=empty");
    await expect(page.getByText("Nothing is waiting.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Arriving 0" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Arrivals" })).toHaveCount(0);
    await fits(page);
    await shot(page, `empty-${size}`);
  });

  test("the spa desk sees the spa only", async ({ page }) => {
    await open(page, "?who=spa");
    await expect(page.getByRole("link", { name: "Spa · 6 open" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Hotel" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Money taken" })).toHaveCount(0);
    await expect(page.locator('a[href^="/admin/hotel"], a[href^="/admin/chats"], a[href^="/admin/transfers"]')).toHaveCount(0);
    await shot(page, `spa-${size}`);
  });

  test("no money without the right to it", async ({ page }) => {
    await open(page, "?who=manager");
    await expect(page.getByRole("region", { name: "Waiting for you" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Money taken" })).toHaveCount(0);
    await shot(page, `manager-${size}`);
  });

  test("a failed read is said, with a way to ask again, and the rest stays", async ({ page }) => {
    await open(page, "?fail=1");
    await expect(page.getByRole("button", { name: "Try again: messages" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again: Spa" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Arrivals" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Check the bank/ })).toBeVisible();
    await fits(page);
    await shot(page, `failed-${size}`);
  });
});

for (const [size, viewport] of Object.entries({ ...SIZES, tablet: { width: 820, height: 1180 } })) test(`${size}: what is left of the month before is one line that opens its rows`, async ({ page }) => {
  await page.setViewportSize(viewport);
  await open(page);
  const month = page.getByRole("region", { name: "Left of October" });
  const line = month.getByRole("button", { name: "October: 6 things left" });
  await expect(line).toHaveAttribute("aria-expanded", "false");
  await expect(month.getByRole("listitem")).toHaveCount(0);
  await line.click();
  await expect(month.getByRole("link")).toHaveText([
    "3 visits still open", "2 bills not paid", "Staff pay not marked as paid", "Stock not counted: Koh Samui, Tideglass Pool Residence at Chaweng Beach", "100+ items without a cost", "1 day the drawer wasn't counted",
  ]);
  await expect(month.getByRole("link", { name: /visits still open/ })).toHaveAttribute("href", "/admin/staff/calendar?date=2026-10-28&scope=open");
  await expect(month.getByRole("link", { name: /drawer/ })).toHaveAttribute("href", "/admin/cash-count?day=2026-10-04");
  await fits(page);
  if (size === "phone") expect(await small(page)).toEqual([]);
  for (const dark of [false, true]) {
    await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
    await shot(page, `month-${size}-${dark ? "dark" : "light"}`);
  }
  await month.getByRole("button", { name: "4 done" }).click();
  await expect(month.getByRole("listitem").filter({ hasText: "Every sold line has a seller" })).toBeVisible();
});

test("the month's line goes when all is done, after the 20th, and is never asked for who isn't the owner", async ({ page }) => {
  const line = page.getByRole("button", { name: /^October: / });
  await open(page, "?month=done");
  // Once it is known to be done, not even its room is kept.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("today-month-done"))).toBe("2026-10");
  await expect(line).toHaveCount(0);
  await open(page, "?who=manager");
  await expect(page.getByRole("region", { name: "Waiting for you" }).getByRole("listitem").first()).toBeVisible();
  await expect(line).toHaveCount(0);
  await page.clock.setFixedTime(new Date("2026-11-21T10:00:00+07:00"));
  await page.goto("/tests/browser/today.html");
  await expect(page.getByRole("region", { name: "Waiting for you" }).getByRole("listitem").first()).toBeVisible();
  await expect(line).toHaveCount(0);
});
