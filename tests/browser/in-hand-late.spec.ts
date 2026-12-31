import { expect, test, type Page } from "@playwright/test";
import { bar, choose, DAO, main, MALI, open, said, saves, search } from "./helpers/in-hand";

/*
 * A booking in the hand on a real line: the first answer to every new question takes a moment (`?late=`), so the
 * calendar of another day isn't there yet while the bar is.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

const LATE = "&tabbar&late=400";
const newOne = (page: Page) => page.getByRole("button", { name: "New appointment" }).first();
const cell = (page: Page, staffId: string, day: number) => page.locator(`[data-week-cell="${staffId} 2026-11-${day}"]`);

for (const size of ["ipad", "phone"] as const) {
  test(`another day and another week never empty the bar, whatever is typed in it (${size})`, async ({ page }) => {
    await open(page, size, LATE);
    await newOne(page).click();
    await search(page).fill("Leo Nan");
    await page.getByRole("button", { name: "Add “Leo Nan” as a new guest" }).click();
    await page.getByLabel("Phone (optional)").fill("+66 81 000 0000");
    await page.keyboard.press("Escape");
    await expect(main(page)).toContainText("10:00 with Ploy");
    const days = page.getByTestId("hand-days");
    for (const [name, day] of [[/^Fri 13 Nov/, /Fri 13 Nov/], [/^Seven days later/, /Fri 20 Nov/], [/^Seven days earlier/, /Fri 13 Nov/]] as const) {
      await days.getByRole("button", { name }).click();
      // At no moment in between either.
      for (let i = 0; i < 5; i++) {
        expect(await bar(page).count()).toBe(1);
        await page.waitForTimeout(60);
      }
      await expect(bar(page)).toContainText("Leo Nan");
      await expect(main(page)).toContainText(day);
    }
    await main(page).click();
    await expect(page.getByText(/^Leo Nan is booked, Fri 13 Nov/)).toBeVisible();
    expect(await saves(page)).toMatchObject([{ people: [{ guestName: "Leo Nan", guestPhone: "+66 81 000 0000" }] }]);
  });
}

test("nor does another view", async ({ page }) => {
  await open(page, "ipad", LATE, "week");
  await newOne(page).click();
  await choose(page, "maya", /^Maya Lin/);
  await expect(cell(page, MALI, 13).locator("[data-week-place]").first()).toBeAttached();
  await cell(page, MALI, 13).click();
  await expect(main(page)).toContainText(/with Mali.*Fri 13 Nov/);
  const chosen = await main(page).textContent();
  for (const view of ["List", "Day", "Week"]) {
    await page.getByRole("radio", { name: view, exact: true }).click();
    expect(await bar(page).count()).toBe(1);
    await expect(main(page)).toHaveText(chosen!);
    await expect(bar(page)).toContainText("Maya Lin");
  }
});

test("the open card of a booking stays while another view is read", async ({ page }) => {
  await open(page, "ipad", LATE, "week");
  await page.locator("[data-slot=week-booking]", { hasText: "Anna Schmidt" }).first().click();
  const card = page.getByTestId("open-booking");
  await expect(card).toContainText("Anna Schmidt");
  await page.getByRole("radio", { name: "List", exact: true }).click();
  for (let i = 0; i < 5; i++) {
    expect(await card.count()).toBe(1);
    await page.waitForTimeout(60);
  }
});

test("a day that isn't read yet is no day off: the press says so", async ({ page }) => {
  await open(page, "ipad", "&tabbar&late=1500", "week");
  await newOne(page).click();
  await expect(main(page)).toContainText("10:00 with Ploy");
  await cell(page, DAO, 14).click();
  await expect(said(page)).toHaveText("Still looking at Sat 14 Nov.");
  await expect(cell(page, MALI, 14).locator("[data-week-place]").first()).toBeAttached();
  await cell(page, DAO, 14).click();
  await expect(said(page)).toHaveText("Dao doesn’t do Thai massage 60.");
});

test("Book again waits for the villa, so the new booking is linked to the stay too", async ({ page }) => {
  await open(page, "ipad", LATE);
  await page.locator("[data-slot=event-calendar-event]", { hasText: "Anna Schmidt" }).first().click();
  const card = page.getByTestId("open-booking");
  await card.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Book again" }).click();
  await expect(bar(page)).toContainText("Lagoon Pool Villa");
});

test("a reason counts although the line is slow: only what moves the lines makes a press wait", async ({ page }) => {
  await open(page, "ipad", LATE);
  await page.locator("[data-slot=event-calendar-event]", { hasText: "Anna Schmidt" }).first().click();
  await page.getByTestId("open-booking").getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Cancel this booking" }).click();
  await page.waitForTimeout(330);
  await page.getByRole("button", { name: "Guest unwell" }).click();
  await expect(page.getByText("Anna is cancelled")).toBeVisible();
});

test("a day opened from the week brings that therapist into sight once it is there", async ({ page }) => {
  await open(page, "phone", `${LATE}&team=9&busy`, "week");
  await cell(page, "fxstaff000009", 14).getByRole("button").click();
  await expect(page.locator("[data-slot=event-calendar-day-column][data-ec-resource=fxstaff000009]")).toBeInViewport();
});
