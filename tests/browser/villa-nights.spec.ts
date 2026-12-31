import { expect, test, type Locator, type Page } from "@playwright/test";
import { openDesk } from "./helpers/desk-taps";

/*
 * Findings 153 and 185: the villa view is villas down and nights across. What each night is can be told by its shape and
 * its words, an empty night starts a booking there, a stay opens, and the keyboard and a finger can do all of it.
 */

// The clock is fixed: its dates are the browser's own, not the resort's (convex/shared/time).
test.use({ timezoneId: "Asia/Bangkok" });
const SHOTS = process.env.SHOTS_DIR;
const prefs = (extra: Record<string, unknown> = {}) => `prefs=${encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view: "resource", updatedAt: 1, ...extra } }))}`;
type Desk = { desk: { calls: () => { name: string; args: Record<string, unknown> }[]; stayReads: () => number } };
const calls = (page: Page) => page.evaluate(() => (window as unknown as Desk).desk.calls());
const grid = (page: Page) => page.getByRole("grid", { name: "Villas by nights" });
const night = (page: Page, villa: string, day: string) => grid(page).getByRole("button", { name: `${villa}, ${day}, free` });
const stay = (page: Page, name: string) => grid(page).getByRole("button", { name: new RegExp(`^${name}, `) });
const newBooking = (page: Page) => page.getByRole("dialog", { name: "New booking" });
/** What is in the hand after a night was pressed (stay-hand.spec.ts has the rest of it). */
const holding = (page: Page) => page.getByTestId("stay-hand-main");
const middle = async (target: Locator) => { const box = (await target.boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
const openNights = (page: Page, extra = "") => openDesk(page, `?view=hotel&nights&otherSites&${prefs()}${extra}`);

test.describe("on a computer", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("shows 14 nights, one row a villa, and says what each night is", async ({ page }) => {
    await openNights(page, "&lastYear");
    await expect(grid(page).getByRole("columnheader")).toHaveCount(15);
    await expect(grid(page).getByRole("rowheader")).toHaveCount(4);
    // Free nights are named for a screen reader and otherwise empty.
    await expect(night(page, "Tideglass Pool Residence", "14 November")).toHaveText("");
    const shapes = await grid(page).locator("[data-shape]").evaluateAll((bars) => bars.map((bar) => `${(bar as HTMLElement).dataset.shape} ${bar.getAttribute("aria-label")}`));
    expect(shapes).toEqual(expect.arrayContaining([
      "booked Emma Wilson, Lagoon Pool Villa, Thu 12 Nov to Fri 13 Nov, 1 night, ฿12,000, Paid",
      "held Somchai Prasert, Ocean Suite, Mon 16 Nov to Wed 18 Nov, 2 nights, ฿9,800, Pending",
      "site Airbnb, Garden Villa, Tue 17 Nov to Fri 20 Nov",
      "block Closed on Airbnb, Garden Villa, Sun 22 Nov to Tue 24 Nov",
      "block Blocked: New pool pump, Ocean Suite, Fri 20 Nov to Sun 22 Nov",
    ]));
    // A cancelled stay takes no night.
    await expect(stay(page, "Hugo Martin")).toHaveCount(0);
    await expect(grid(page).getByRole("rowheader", { name: "Garden Villa" })).toContainText("6 of 12 sold2 blocked");
    await expect(grid(page).getByRole("columnheader").first()).toContainText("14 of 52 nights sold");
    await expect(grid(page).getByRole("columnheader").first()).toContainText("last year 18");
  });

  test("a departure and an arrival on one day stand side by side", async ({ page }) => {
    await openNights(page);
    const [anna, emma] = [(await stay(page, "Anna Schmidt").boundingBox())!, (await stay(page, "Emma Wilson").boundingBox())!];
    expect(emma.y).toBe(anna.y);
    expect(emma.x).toBeGreaterThanOrEqual(anna.x + anna.width);
    expect(emma.x - anna.x - anna.width).toBeLessThan(6);
  });

  test("says nothing about last year without any", async ({ page }) => {
    await openNights(page);
    await expect(grid(page)).toContainText("nights sold");
    await expect(grid(page)).not.toContainText("last year");
  });

  test("an empty night starts a booking there, and its link is the website's own", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openNights(page);
    await night(page, "Tideglass Pool Residence", "20 November").click();
    await expect(holding(page)).toHaveText(/Tideglass Pool Residence, 20 to 21 Nov/);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^Confirmed or held/ }).click();
    await page.getByRole("button", { name: /^All fields/ }).click();
    await expect(newBooking(page).getByRole("button", { name: "Villa Tideglass Pool Residence" })).toBeVisible();
    await expect(newBooking(page).getByRole("button", { name: "Check-in" })).toHaveText("Fri 20 Nov");
    await expect(newBooking(page).getByRole("button", { name: "Check-out" })).toHaveText("Sat 21 Nov");
    await newBooking(page).getByRole("button", { name: "Copy link for these nights" }).click();
    await expect(newBooking(page).getByRole("button", { name: "Link copied" })).toBeVisible();
    const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    expect(link.pathname).toBe("/booking");
    expect(Object.fromEntries(link.searchParams)).toEqual({ unit: "tideglass-pool-residence", checkin: "2026-11-20", checkout: "2026-11-21" });
    // Nothing went anywhere.
    expect((await calls(page)).filter((call) => call.name !== "updateCalendarPreferences")).toEqual([]);
  });

  test("dragging over empty nights books them all, never past a stay", async ({ page }) => {
    await openNights(page);
    const from = await middle(night(page, "Garden Villa", "15 November")), to = await middle(night(page, "Garden Villa", "16 November"));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, from.y, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    await expect(holding(page)).toHaveText(/Garden Villa, 15 to 17 Nov/);
    await page.getByRole("button", { name: "Close without booking" }).click();
    await expect(holding(page)).toHaveCount(0);
    const past = await middle(night(page, "Garden Villa", "21 November"));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.move(past.x, past.y, { steps: 8 });
    await page.mouse.up();
    // It stops at the last free night, as the outline showed.
    await expect(holding(page)).toHaveText(/Garden Villa, 15 to 17 Nov/);
  });

  test("a stay opens, and dragged to another villa asks before it moves", async ({ page }) => {
    await openNights(page);
    await stay(page, "Ken Tanaka").click();
    await expect(page.getByRole("button", { name: "Details", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    const from = await middle(stay(page, "Chen Wei")), to = await middle(night(page, "Tideglass Pool Residence", "21 November"));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 8, from.y + 8, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId("move-stay-main")).toHaveText(/Move to Tideglass Pool Residence.*20 to 23 Nov/);
    expect((await calls(page)).filter((call) => /Booking/.test(call.name))).toEqual([]);
  });

  test("works by keyboard: one stop, arrows over nights and stays, Shift chooses several", async ({ page }) => {
    await openNights(page);
    expect(await grid(page).locator('[tabindex="0"]').count()).toBe(1);
    await night(page, "Garden Villa", "15 November").focus();
    await page.keyboard.press("ArrowRight");
    await expect(night(page, "Garden Villa", "16 November")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(stay(page, "Airbnb")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(stay(page, "Somchai Prasert")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(night(page, "Tideglass Pool Residence", "17 November")).toBeFocused();
    await page.keyboard.press("End");
    await expect(night(page, "Tideglass Pool Residence", "25 November")).toBeFocused();
    await page.keyboard.press("Control+Home");
    await expect(stay(page, "Anna Schmidt")).toBeFocused();
    await night(page, "Tideglass Pool Residence", "18 November").focus();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(grid(page).getByRole("button", { name: "Tideglass Pool Residence, 20 November, free, 3 nights chosen" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(holding(page)).toHaveText(/Tideglass Pool Residence, 18 to 21 Nov/);
  });

  test("forty villas scroll under their dates without a sideways scroll", async ({ page }) => {
    await openNights(page, "&villas=40");
    await expect(grid(page).getByRole("rowheader")).toHaveCount(40);
    await grid(page).getByRole("rowheader", { name: "Hillside Villa 40" }).scrollIntoViewIfNeeded();
    await expect(grid(page).getByRole("columnheader", { name: /^Thursday 12 November/ })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
});

for (const [name, width, nights] of [["phone", 390, 7], ["small phone", 320, 7], ["tablet", 820, 14]] as const) test.describe(`on a ${name}`, () => {
  test.use({ viewport: { width, height: 844 }, hasTouch: true, isMobile: name !== "tablet" });

  test("the nights fit, names stay in sight and a finger has room", async ({ page }) => {
    await openNights(page);
    await expect(grid(page).getByRole("columnheader")).toHaveCount(nights + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    for (const villa of ["Lagoon Pool Villa", "Tideglass Pool Residence"]) {
      const box = (await grid(page).getByRole("rowheader", { name: villa }).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    const cell = (await night(page, "Tideglass Pool Residence", "16 November").boundingBox())!;
    expect(cell.height).toBeGreaterThanOrEqual(44);
    // Two nights are chosen on the way to a booking, so one may be narrower than a finger.
    expect(cell.width).toBeGreaterThanOrEqual(name === "tablet" || width === 320 ? 40 : 44);
    await night(page, "Tideglass Pool Residence", "16 November").tap();
    await expect(holding(page)).toHaveText(/Tideglass Pool Residence, 16 to 17 Nov/);
  });
});

test.describe("pictures", () => {
  test.skip(!SHOTS, "only when asked for");
  for (const [name, width, height] of [["phone", 390, 844], ["tablet", 820, 1180], ["desk", 1440, 900]] as const) for (const theme of ["light", "dark"]) {
    test(`${name} ${theme}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height }, timezoneId: "Asia/Bangkok", hasTouch: name !== "desk", isMobile: name === "phone" });
      const page = await context.newPage();
      await openNights(page, `&lastYear&theme=${theme}`);
      await page.getByRole("grid", { name: "Villas by nights" }).waitFor();
      await page.waitForTimeout(300);
      await page.getByRole("grid", { name: "Villas by nights" }).evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.screenshot({ path: `${SHOTS}/villas-${name}-${theme}.png` });
      await context.close();
    });
  }
});
