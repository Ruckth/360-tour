import { expect, test, type Page } from "@playwright/test";
import { DESK_VIEWPORTS, Taps } from "./helpers/desk-taps";
import { at, bar, choose, DAO, guests, held, MALI, main, NOK, open, place, PLOY, saves, search } from "./helpers/in-hand";

/*
 * Staff bookings by the week and as a list, with nothing held and with a booking in the hand, and more therapists
 * than a phone has room for. "Today" is Thursday 12 Nov 2026, 10:00.
 */
test.use({ timezoneId: "Asia/Bangkok" });

const week = (page: Page) => page.locator("[data-slot=staff-week]");
const cell = (page: Page, staffId: string, day: number) => page.locator(`[data-week-cell="${staffId} 2026-11-${day}"]`);
const line = (page: Page, guest: string) => page.locator("[data-slot=week-booking]", { hasText: guest }).first();
const list = (page: Page) => page.locator("[data-slot=hand-list]");
const columns = (page: Page) => page.locator("[data-slot=event-calendar-resource-header]").evaluateAll((heads) => heads.map((head) => head.textContent!.trim()));
const newOne = (page: Page) => page.getByRole("button", { name: "New appointment" }).first();
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
/** Presses this time of a day in the week. */
async function press(page: Page, staffId: string, day: number, hour: number) {
  await cell(page, staffId, day).scrollIntoViewIfNeeded();
  const box = (await cell(page, staffId, day).boundingBox())!;
  // The hours shown are the working day, 09:00 to 20:00.
  await page.mouse.click(box.x + box.width / 2, box.y + (box.height * (hour - 9)) / 11);
}

test("the week starts today and names every booking; a day and a cell open that day", async ({ page }) => {
  await open(page, "ipad", "", "week");
  await expect(week(page).getByRole("columnheader")).toHaveText([/Thu.?12/, /Fri.?13/, /Sat.?14/, /Sun.?15/, /Mon.?16/, /Tue.?17/, /Wed.?18/]);
  await expect(week(page).getByRole("columnheader").first()).toHaveAttribute("aria-current", "date");
  await expect(line(page, "Anna Schmidt")).toBeVisible();
  await week(page).getByRole("button", { name: /^Sat,? 14 Nov 2026, no massages$/ }).click();
  await expect(page.locator("[data-slot=event-calendar-resource-view]")).toBeVisible();
  await expect(page.locator("[data-slot=event-calendar-resource-view] [data-ec-day]").first()).toHaveAttribute("data-ec-day", String(at(0, 2)));
  await page.getByRole("radio", { name: "Week", exact: true }).click();
  // The week the day is in, not one that starts with it.
  await expect(week(page).getByRole("columnheader").first()).toHaveText(/Thu.?12/);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(week(page).getByRole("columnheader").first()).toHaveText(/Thu.?19/);
});

test("a booking in the week opens in the bar, and dragged to another day it keeps its time", async ({ page }) => {
  await open(page, "ipad", "", "week");
  await line(page, "Anna Schmidt").click();
  const opened = page.getByTestId("open-booking");
  await expect(opened).toContainText("Anna Schmidt");
  // The keyboard goes into the bar one frame after it opens.
  await expect(page.getByTestId("open-booking-main")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opened).toHaveCount(0);
  await line(page, "Anna Schmidt").dragTo(cell(page, DAO, 14));
  const ask = page.getByRole("dialog", { name: /^Reschedule Anna Schmidt/ });
  // The same time of day is chosen. It doesn't change, so "Before and after" doesn't list it.
  await expect(ask.getByRole("button", { name: /^16:00/ })).toHaveAttribute("aria-pressed", "true");
  await expect(ask.getByRole("radio", { name: /^Dao/ })).toBeChecked();
  await expect(ask).toContainText("Sat 14 Nov");
  await ask.getByRole("button", { name: "16:30", exact: true }).click();
  await ask.getByRole("button", { name: "Confirm reschedule" }).click();
  await expect(cell(page, DAO, 14).locator("[data-slot=week-booking]")).toContainText("Anna Schmidt");
  // Somebody who doesn't do hot stone can't take it.
  await line(page, "Anna Schmidt").dragTo(cell(page, NOK, 15));
  await expect(ask).toHaveCount(0);
});

for (const size of ["ipad", "phone"] as const) {
  test(`new from the week: every day says how many fit, one press takes the closest place, saved without leaving it (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar", "week");
    const t = new Taps(page);
    await t.tap(newOne(page), "New");
    await expect(main(page)).toContainText("10:00 with Ploy");
    await t.tap(guests(page).getByRole("button", { name: /^Maya Lin/ }), "Maya Lin");
    await expect(week(page).getByRole("columnheader").nth(1)).toHaveText(/Fri.?13.*\d+/);
    await expect(cell(page, DAO, 14).locator("[data-week-place]")).toHaveCount(0);
    await expect(cell(page, MALI, 14).locator("[data-week-place]").first()).toBeVisible();
    expect(await sideways(page)).toBe(0);
    await press(page, MALI, 14, 14.6);
    await expect(main(page)).toContainText(/Sat 14 Nov/);
    await expect(main(page)).toContainText("with Mali");
    const start = await cell(page, MALI, 14).locator("[data-week-held]").getAttribute("data-week-held");
    expect(Math.abs(Number(start!.slice(0, 2)) + Number(start!.slice(3)) / 60 - 14.6)).toBeLessThanOrEqual(1.25);
    // The bar covers nothing of it.
    const [chosen, top] = await Promise.all([page.locator("[data-week-held]").boundingBox(), bar(page).evaluate((el) => el.getBoundingClientRect().top)]);
    expect(chosen!.y + chosen!.height).toBeLessThanOrEqual(top + 1);
    await t.tap(main(page), "Book");
    await expect(bar(page)).toHaveCount(0);
    expect(await saves(page)).toMatchObject([{ start: at(Number(start!.slice(0, 2)) + Number(start!.slice(3)) / 60, 2), people: [{ staffId: MALI }] }]);
    await expect(week(page)).toBeVisible();
    // And the press in the week.
    expect(t.summary()).toMatchObject({ taps: 3, typed: 0, scrolls: 0 });
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(main(page)).toContainText(/Sat 14 Nov/);
    await expect(cell(page, MALI, 14).locator("[data-week-held]")).toHaveAttribute("data-week-held", start!);
  });
}

test("a press on a day where they can't says why, and changes nothing", async ({ page }) => {
  await open(page, "ipad", "", "week");
  await newOne(page).click();
  await expect(main(page)).toContainText("10:00 with Ploy");
  await press(page, DAO, 14, 12);
  await expect(bar(page).getByRole("status")).toHaveText("Dao doesn’t do Thai massage 60.");
  await expect(main(page)).toContainText("10:00 with Ploy");
});

test("the week with the keyboard: into the cells, Enter takes the first, and on to the button", async ({ page }) => {
  await open(page, "ipad", "", "week");
  await page.keyboard.press("n");
  await expect(main(page)).toContainText("10:00 with Ploy");
  const friday = cell(page, NOK, 13).getByRole("button");
  await expect(friday).toHaveAccessibleName(/^Nok, Fri 13 Nov, free at \d\d:\d\d, /);
  await friday.focus();
  await page.keyboard.press("Enter");
  await expect(main(page)).toContainText(/Fri 13 Nov/);
  await expect(main(page)).toContainText("with Nok");
  await expect(main(page)).toBeFocused();
  // Nothing free, nothing to stop at.
  await expect(cell(page, DAO, 13).getByRole("button")).toHaveAttribute("tabindex", "-1");
});

test("another view keeps what is held and typed, and stays that person's view", async ({ page }) => {
  await open(page, "ipad", "", "week");
  await newOne(page).click();
  await choose(page, "maya", /^Maya Lin/);
  await press(page, MALI, 13, 12);
  await expect(main(page)).toContainText(/Fri 13 Nov/);
  const chosen = await main(page).textContent();
  for (const view of ["List", "Day", "Week"]) {
    await page.getByRole("radio", { name: view, exact: true }).click();
    await expect(main(page)).toHaveText(chosen!);
    await expect(bar(page)).toContainText("Maya Lin");
  }
  await main(page).click();
  await expect(page.getByText(/^Maya Lin is booked/)).toBeVisible();
  expect(await saves(page)).toMatchObject([{ people: [{ guestName: "Maya Lin", staffId: MALI }] }]);
});

for (const size of ["ipad", "phone"] as const) {
  test(`new from the list: each start with who is free, and it is booked from there (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar", "agenda");
    const t = new Taps(page);
    await t.tap(newOne(page), "New");
    await expect(main(page)).toContainText("10:00 with Ploy");
    await expect(list(page).getByRole("heading")).toHaveText(/^Today, Thu 12 Nov/);
    await expect(held(page)).toHaveText(/Ploy/);
    expect(await sideways(page)).toBe(0);
    await t.tap(guests(page).getByRole("button", { name: /^Maya Lin/ }), "Maya Lin");
    await t.tap(place(page, "Mali, 12:30 to 13:30, free"), "12:30 with Mali");
    await expect(held(page)).toHaveAccessibleName("Mali, 12:30 to 13:30, chosen");
    await t.tap(main(page), "Book");
    await expect(page.getByText("Maya Lin is booked, 12:30 with Mali")).toBeVisible();
    expect(t.summary()).toMatchObject({ taps: 4, typed: 0, scrolls: 0 });
    // Where it was booked from, with the new one in sight.
    await expect(page.locator("[data-slot=event-calendar-agenda-view]")).toBeVisible();
    await expect(page.locator("[data-slot=event-calendar-event]", { hasText: "12:30" }).first()).toBeInViewport();
  });
}

test.describe("nine therapists on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: DESK_VIEWPORTS.phone });
  const more = (page: Page) => page.getByRole("button", { name: /^Other therapists: 4/ });

  test("five at a time, nobody out of reach, and no column moves under the finger", async ({ page }) => {
    await open(page, "phone", "&tabbar&team=9");
    await newOne(page).click();
    await expect(main(page)).toContainText("10:00 with Bua");
    await page.keyboard.press("Escape");
    const seen = new Set<string>(), first = await columns(page);
    expect(first).toHaveLength(5);
    expect(first.join()).toContain("Bua");
    await expect(more(page)).toHaveAccessibleName(/with an empty place$/);
    for (let i = 0; i < 2; i++) {
      for (const name of await columns(page)) seen.add(name);
      await more(page).tap();
    }
    expect(seen.size).toBe(9);
    expect(await sideways(page)).toBe(0);
    // Turned away from who is held, then a place in sight is pressed: the columns stay.
    await expect.poll(() => columns(page)).toEqual(first);
    await more(page).tap();
    await expect.poll(() => columns(page)).not.toEqual(first);
    const before = await columns(page), box = page.locator("[data-empty-place]").first();
    const name = (await box.getAttribute("aria-label"))!.split(",")[0];
    await box.tap();
    await expect(main(page)).toContainText(`with ${name}`);
    expect(await columns(page)).toEqual(before);
  });

  test("somebody booked from another page of therapists is in sight after", async ({ page }) => {
    await open(page, "phone", "&tabbar&team=9");
    await newOne(page).click();
    await expect(main(page)).toContainText("10:00 with Bua");
    await choose(page, "maya", /^Maya Lin/);
    await page.locator("[data-empty-place]").and(page.getByRole("button", { name: /^Lek, 12:/ })).tap();
    await expect(main(page)).toContainText("with Lek");
    await main(page).tap();
    await expect(bar(page)).toHaveCount(0);
    await expect(page.locator("[data-slot=event-calendar-event]", { hasText: "Maya Lin" })).toBeInViewport();
  });
});

test("on a phone the week is bars, and a press opens that day with the therapist in sight", async ({ page }) => {
  await open(page, "phone", "&tabbar&team=9&busy", "week");
  await expect(week(page).locator("[data-slot=week-booking]")).toHaveCount(0);
  expect(await sideways(page)).toBe(0);
  await cell(page, "fxstaff000009", 14).getByRole("button").click();
  await expect(page.locator("[data-slot=event-calendar-resource-view]")).toBeVisible();
  await expect(page.locator("[data-slot=event-calendar-day-column][data-ec-resource=fxstaff000009]")).toBeInViewport();
});

test("typed from the week: the search is ready and Close keeps the week", async ({ page }) => {
  await open(page, "ipad", "", "week");
  await newOne(page).click();
  await search(page).fill("Leo");
  await bar(page).getByRole("button", { name: "Close without booking" }).click();
  await expect(week(page)).toBeVisible();
  await expect(cell(page, PLOY, 12).locator("[data-week-place]")).toHaveCount(0);
});
