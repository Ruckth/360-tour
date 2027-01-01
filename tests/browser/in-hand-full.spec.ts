import { expect, test, type Page } from "@playwright/test";
import { Taps } from "./helpers/desk-taps";
import { at, bar, DAO, held, main, MALI, NOK, open, PLOY, said, saves, somebodyBooks, tap } from "./helpers/in-hand";

/*
 * Nothing fits: one other booking that could go to another therapist, a shorter length, the next day. Anna has a Hot stone
 * with Mali at 16:00, which Dao does too. "Today" is Thursday 12 Nov 2026, 10:00 in Bangkok.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

const who = (page: Page, name: string) => page.evaluate((name) => window.desk.appointments().find((one) => one.guestName === name && one.status !== "cancelled")?.staffId, name);
/** Nok and Ploy are with somebody at 16:00. */
const full = async (page: Page) => { for (const staff of [NOK, PLOY]) await somebodyBooks(page, staff, at(16)); };
const anna = (page: Page) => page.getByRole("button", { name: /^Move Anna to Dao, then 16:00 is free$/ });

for (const size of ["ipad", "phone"] as const) {
  test(`the one move that makes room: both are saved at once, and Undo puts both back (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar");
    await full(page);
    await page.getByRole("button", { name: "New appointment" }).first().click();
    await expect(main(page)).toContainText("10:00 with");
    await expect(anna(page)).toHaveCount(0);
    await page.getByRole("button", { name: /^Anna Schmidt · Hot stone/ }).click();
    await expect(said(page)).toHaveText(/^Mali has Anna 16:00 to 17:00\. Nearest: 1[47]:\d5\.$/);
    const t = new Taps(page);
    await t.tap(anna(page), "Move Anna");
    await expect(main(page)).toContainText("16:00 with Mali");
    await expect(main(page)).toContainText("Anna goes to Dao");
    await expect(said(page)).toHaveText("One move makes room: Anna goes to Dao, still at 16:00.");
    await expect(held(page)).toHaveCount(1);
    await bar(page).getByRole("button", { name: "Guest", exact: true }).click();
    await page.getByRole("button", { name: /^Walk-in No name needed/ }).click();
    await main(page).click();
    await expect(page.getByText(/16:00 with Mali\. Anna is with Dao now/)).toBeVisible();
    expect(await who(page, "Anna Schmidt")).toBe(DAO);
    expect(await saves(page)).toHaveLength(1);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => who(page, "Anna Schmidt")).toBe(MALI);
    expect(await page.evaluate(() => window.desk.appointments().filter((one) => one.status === "cancelled").length)).toBe(1);
  });
}

test("a guest who asked for their therapist never makes room", async ({ page }) => {
  await open(page, "ipad");
  await full(page);
  await page.evaluate(() => window.desk.spa((spa) => { const anna = spa.appointments.find((one) => one.guestName === "Anna Schmidt")!; anna.askedStaffId = anna.staffId; }));
  await page.getByRole("button", { name: "New appointment" }).first().click();
  // The bar takes its room from the calendar: the hours stand still only after it.
  await expect(main(page)).toContainText("10:00 with");
  await tap(page, MALI, 16);
  await expect(said(page)).toHaveText(/^Mali has Anna/);
  await page.waitForTimeout(200);
  await expect(anna(page)).toHaveCount(0);
});

test("a full day: the button takes the one move, and at most three other ways stand beside it in plain words", async ({ page }) => {
  await open(page, "ipad");
  await full(page);
  await page.evaluate(() => window.desk.spa((spa) => {
    spa.hours = { from: "15:50", to: "17:20" };
    Object.assign(spa.services[0], { options: [{ durationMin: 60, price: 120000 }, { durationMin: 90, price: 160000 }] });
  }));
  await page.getByRole("button", { name: "New appointment" }).first().click();
  await expect(main(page)).toContainText("16:00 with Mali");
  await expect(main(page)).toContainText("Anna goes to Dao");
  await expect(bar(page).getByRole("button", { name: "See Fri 13 Nov" })).toBeVisible();
  // Anna is with a guest who stays with Mali: nothing makes room, so the next day is the button and the rest are words.
  await page.evaluate(() => window.desk.spa((spa) => { const anna = spa.appointments.find((one) => one.guestName === "Anna Schmidt")!; anna.askedStaffId = anna.staffId; }));
  await expect(said(page)).toHaveText("16:00 with Mali was just taken.");
  await expect(main(page)).toContainText("See Fri 13 Nov");
});

test("a shorter massage that still fits is offered with its price, and taken with one press", async ({ page }) => {
  await open(page, "ipad");
  await page.evaluate(() => window.desk.spa((spa) => {
    spa.hours = { from: "11:00", to: "12:15" };
    Object.assign(spa.services[0], { durationMin: 90, options: [{ durationMin: 60, price: 120000 }, { durationMin: 90, price: 160000 }] });
  }));
  await page.getByRole("button", { name: "New appointment" }).first().click();
  const shorter = bar(page).getByRole("button", { name: /^60 min, ฿1,200: \d free$/ });
  await expect(shorter).toBeVisible();
  await shorter.click();
  await expect(main(page)).toContainText("11:00 with");
  await expect(main(page)).toContainText("฿1,200");
});
