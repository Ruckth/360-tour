import { expect, test, type Page } from "@playwright/test";
import { Taps } from "./helpers/desk-taps";
import { at, bar, booked, choose, DAO, guests, held, main, MALI, NOK, open, PLOY, said, saves, search, tap, THAI } from "./helpers/in-hand";

/*
 * Who waits for a place, and who asked for which therapist, on the desk fixture: the list, who fits in time that came free and
 * the saves run the sample's own rules (spa-desk-backend.ts). "Today" is Thursday 12 Nov 2026, 10:00 in Bangkok.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true });
const list = (page: Page) => page.getByTestId("waiting-hand");
const waits = (page: Page) => page.evaluate(() => { let rows: unknown[] = []; window.desk.spa((spa) => { rows = spa.waiting.filter((one) => one.goneAt === undefined); }); return rows as { guestName: string; date: string; time?: string; people: number; staffId?: string; notes?: string }[]; });
const openList = async (page: Page) => {
  await page.getByRole("button", { name: "More for the calendar" }).click();
  await page.getByRole("menuitem", { name: /^Waiting list/ }).click();
};
/** Nobody has room today: everybody works from 11:00 to 11:15. */
const nobodyFree = (page: Page) => page.evaluate(() => window.desk.spa((spa) => { spa.hours = { from: "11:00", to: "11:15" }; }));
type Waits = { name: string; staff?: string; time?: "after12" | "after15"; people?: number; phone?: string; notes?: string; day?: string; minutesAgo?: number };
const puts = (page: Page, rows: Waits[]) => page.evaluate(({ rows, serviceId }) => window.desk.spa((spa) => {
  for (const [i, one] of rows.entries()) spa.waiting.push({
    _id: `fxsample${i}` as never, guestName: one.name, guestPhone: one.phone, serviceId: serviceId as never, durationMin: 60, people: one.people ?? 1, date: one.day ?? "2026-11-12", time: one.time, staffId: one.staff as never, notes: one.notes,
    createdBy: "ploy@auraliscove.co", createdAt: Date.now() - (one.minutesAgo ?? 60) * 60_000,
  });
}), { rows, serviceId: THAI });
const visit = (page: Page, staff: string, start: number, name: string, asked?: string) => page.evaluate(({ staff, start, name, asked, serviceId }) => window.desk.spa((spa) => {
  Object.assign(spa.add({ staffId: staff as never, serviceId: serviceId as never, start, guestName: name, guestPhone: "" }), { askedStaffId: asked });
}), { staff, start, name, asked, serviceId: THAI });

for (const size of ["ipad", "phone"] as const) {
  test(`no place left: the guest goes on the list with what they said, and Undo gives the booking back (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar");
    await nobodyFree(page);
    const t = new Taps(page);
    await t.tap(page.getByRole("button", { name: "New appointment" }).first(), "New");
    await t.type(search(page), "Mayumi", "guest");
    await t.tap(guests(page).getByRole("button", { name: /^Mayumi Sato/ }), "Mayumi");
    await t.tap(bar(page).getByRole("button", { name: "Keep on the waiting list" }), "Keep on the waiting list");
    expect(t.summary()).toMatchObject({ taps: 3, typed: 1 });
    await expect(page.getByText("Mayumi Sato is on the waiting list: Thu 12 Nov.")).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
    expect(await waits(page)).toMatchObject([{ guestName: "Mayumi Sato", date: "2026-11-12", people: 1 }]);
    await undo(page).click();
    await expect(bar(page)).toContainText("Mayumi Sato");
    expect(await waits(page)).toEqual([]);
  });
}

test("what the list has no room for is said, and a guest without a name is chosen first", async ({ page }) => {
  await open(page, "ipad");
  await nobodyFree(page);
  await page.getByRole("button", { name: "New appointment" }).first().click();
  await page.keyboard.press("Escape");
  await bar(page).getByRole("button", { name: "Add-ons: Add-ons" }).click();
  await page.getByRole("checkbox", { name: /Herbal compress/ }).check();
  await page.keyboard.press("Escape");
  await bar(page).getByRole("button", { name: "When: Any time" }).click();
  await page.getByRole("button", { name: "After 15:00" }).click();
  await bar(page).getByRole("button", { name: "Keep on the waiting list" }).click();
  expect(await saves(page, "keepOnList")).toEqual([]);
  await choose(page, "Ruth", /^Ruth Sample/);
  await bar(page).getByRole("button", { name: "Keep on the waiting list" }).click();
  await expect(page.getByText("Ruth Sample is on the waiting list: Thu 12 Nov, after 15:00. Not kept there: add-ons.")).toBeVisible();
  expect(await waits(page)).toMatchObject([{ guestName: "Ruth Sample", time: "after15" }]);
});

test("the list: one line each by day with who added it; a booking from it starts with what they said and they stay on it until it is saved", async ({ page }) => {
  await open(page, "ipad");
  await puts(page, [{ name: "Anna Sample", staff: MALI, time: "after12", phone: "+66 81 555 0144", notes: "Any room is fine" }, { name: "Bo Sample", people: 2, day: "2026-11-14" }, { name: "Over Already", day: "2026-11-11" }]);
  const before = await booked(page);
  // The count is asked for once the menu is open.
  await page.getByRole("button", { name: "More for the calendar" }).click();
  await expect(page.getByRole("menuitem", { name: "Waiting list 2 waiting" })).toBeVisible();
  await page.getByRole("menuitem", { name: /^Waiting list/ }).click();
  await expect(list(page).getByRole("listitem")).toHaveCount(2);
  await expect(list(page).getByRole("listitem").first()).toContainText("Thai massage 60 · after 12:00 · asked for Mali");
  await expect(list(page).getByRole("listitem").first()).toContainText("Added 12 Nov by ploy");
  await expect(list(page).getByRole("link", { name: "+66 81 555 0144" })).toHaveAttribute("href", "tel:+66 81 555 0144");
  await list(page).getByRole("button", { name: /^Anna Sample/ }).click();
  await expect(bar(page)).toContainText("Anna Sample");
  await expect(bar(page).getByRole("button", { name: "Therapist: Mali" })).toBeVisible();
  await expect(bar(page).getByRole("button", { name: "When: After 12:00" })).toBeVisible();
  await expect(main(page)).toContainText("12:00 with Mali");
  // Closed without booking: nothing is lost, and the list is back.
  await bar(page).getByRole("button", { name: "Close without booking" }).click();
  await expect(list(page).getByRole("listitem")).toHaveCount(2);
  await list(page).getByRole("button", { name: /^Anna Sample/ }).click();
  await main(page).click();
  await expect(page.getByText(/^Anna Sample is booked, 12:00 with Mali/)).toBeVisible();
  const [sent] = await saves(page);
  expect(sent).toMatchObject({ waitingId: "fxsample0", people: [{ guestName: "Anna Sample", guestPhone: "+66 81 555 0144", staffId: MALI, askedStaffId: MALI, notes: "Any room is fine" }] });
  expect((await waits(page)).map((one) => one.guestName)).toEqual(["Bo Sample", "Over Already"]);
  expect(await booked(page)).toBe(before + 1);
  // Undo puts them back on the list, and the booking back in the hand.
  await undo(page).click();
  await expect(bar(page)).toContainText("Anna Sample");
  expect((await waits(page)).map((one) => one.guestName)).toEqual(["Anna Sample", "Bo Sample", "Over Already"]);
});

test("two people from the list are two people in the bar, on their day", async ({ page }) => {
  await open(page, "ipad");
  await puts(page, [{ name: "Bo Sample", people: 2, day: "2026-11-14" }]);
  await openList(page);
  await list(page).getByRole("button", { name: /^Bo Sample/ }).click();
  await expect(bar(page).getByRole("button", { name: "People: 2 people" })).toBeVisible();
  await expect(main(page)).toContainText("Sat 14 Nov");
  await expect(held(page)).toHaveCount(2);
});

test("somebody is taken off the list, and Undo puts them back", async ({ page }) => {
  await open(page, "phone");
  await puts(page, [{ name: "Anna Sample" }]);
  await openList(page);
  await list(page).getByRole("button", { name: "Take Anna off the list" }).click();
  await expect(page.getByText("Anna Sample is off the waiting list")).toBeVisible();
  await expect(list(page)).toContainText("Nobody is waiting");
  await undo(page).click();
  await expect(list(page).getByRole("listitem")).toHaveCount(1);
});

test("added from the list: the button puts them on it, until a place is tapped", async ({ page }) => {
  await open(page, "ipad");
  await openList(page);
  await list(page).getByRole("button", { name: "Add somebody" }).click();
  await choose(page, "Ruth", /^Ruth Sample/);
  await expect(main(page)).toContainText("Put on the waiting list");
  await expect(main(page)).toContainText("Thu 12 Nov");
  await tap(page, PLOY, 15);
  await expect(main(page)).toContainText("Book 15:00 with Ploy");
  await bar(page).getByRole("button", { name: "When: Any time" }).click();
  await page.getByRole("button", { name: "After 17:00" }).click();
  await main(page).click();
  await expect(page.getByText("Ruth Sample is on the waiting list: Thu 12 Nov, after 17:00.")).toBeVisible();
  await expect(list(page).getByRole("listitem")).toHaveCount(1);
  expect(await booked(page)).toBe(2);
});

for (const size of ["ipad", "phone"] as const) {
  test(`a booking is cancelled: who wanted that time is named, and two taps book them there (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar");
    await visit(page, NOK, at(14), "Ines Calder");
    await puts(page, [{ name: "Anna Sample", staff: NOK, time: "after12" }, { name: "Bo Sample", staff: DAO }]);
    // Nok is taken but for 14:00.
    for (const hour of [11.25, 12.5, 15.25, 16.5, 17.75]) await visit(page, NOK, at(hour), "Somebody Else");
    await page.locator("[data-appointment]").filter({ hasText: "Ines Calder" }).first().click();
    await page.getByTestId("open-booking").getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Cancel this booking" }).click();
    await page.waitForTimeout(350);
    await page.getByRole("button", { name: "Guest changed plans" }).click();
    await expect(page.getByTestId("toast")).toContainText("Ines is cancelled");
    const t = new Taps(page);
    await t.tap(page.getByRole("button", { name: "Anna wanted this: 14:00" }), "Anna wanted this");
    await expect(main(page)).toContainText("14:00 with Nok");
    await t.tap(main(page), "Book");
    expect(t.summary()).toMatchObject({ taps: 2, typed: 0 });
    await expect(page.getByText(/^Anna Sample is booked, 14:00 with Nok/)).toBeVisible();
    expect((await waits(page)).map((one) => one.guestName)).toEqual(["Bo Sample"]);
  });
}

test("a booking moves away, and several wanted its time: the list says who fits where", async ({ page }) => {
  await open(page, "ipad");
  await visit(page, NOK, at(14), "Ines Calder");
  await puts(page, [{ name: "Anna Sample", staff: NOK, time: "after12" }, { name: "Bo Sample", staff: NOK, minutesAgo: 30 }, { name: "Cleo Sample", staff: DAO }]);
  for (const hour of [11.25, 12.5, 15.25, 16.5, 17.75]) await visit(page, NOK, at(hour), "Somebody Else");
  await page.locator("[data-appointment]").filter({ hasText: "Ines Calder" }).first().click();
  await page.getByTestId("open-booking").getByRole("button", { name: "Move" }).click();
  await tap(page, PLOY, 14);
  await page.getByTestId("move-hand-main").click();
  await expect(page.getByTestId("toast")).toContainText("Ines moved to 14:00 with Ploy");
  await page.getByRole("button", { name: "Anna and 1 more wanted this" }).click();
  await expect(list(page).getByRole("listitem").filter({ hasText: "14:00 with Nok is free" })).toHaveCount(2);
  await list(page).getByRole("button", { name: /^Bo Sample/ }).click();
  await expect(main(page)).toContainText("14:00 with Nok");
});

test("back at work: who waited for them is named. Undo after it takes the time off back", async ({ page }) => {
  await open(page, "ipad", "&sick");
  await puts(page, [{ name: "Anna Sample", staff: NOK, time: "after15" }]);
  await page.getByRole("button", { name: "Nok: break or time off" }).click();
  await page.getByRole("button", { name: "Back at work" }).click();
  await expect(page.getByTestId("toast")).toContainText("Nok is back today");
  await expect(page.getByRole("button", { name: /^Anna wanted this: 1[5-9]:/ })).toBeVisible();
  await undo(page).click();
  await expect(page.getByRole("button", { name: /need cover/ })).toBeVisible();
});

test("nobody is named when nobody fits, or when the calendar went on meanwhile", async ({ page }) => {
  await open(page, "ipad");
  await visit(page, NOK, at(14), "Ines Calder");
  await puts(page, [{ name: "Bo Sample", staff: DAO }, { name: "Anna Sample", staff: NOK, day: "2026-11-13" }]);
  await page.locator("[data-appointment]").filter({ hasText: "Ines Calder" }).first().click();
  await page.getByTestId("open-booking").getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Cancel this booking" }).click();
  await page.waitForTimeout(350);
  await page.getByRole("button", { name: "Guest unwell" }).click();
  await expect(page.getByTestId("toast")).toContainText("Ines is cancelled");
  await page.waitForTimeout(200);
  await expect(page.getByRole("button", { name: /wanted this/ })).toHaveCount(0);
});

test("a booking that finds no other place: cancelled and on the list in one save, and Undo takes both back", async ({ page }) => {
  await open(page, "ipad");
  await visit(page, PLOY, at(14), "Ines Calder", PLOY);
  await page.locator("[data-appointment]").filter({ hasText: "Ines Calder" }).first().click();
  await page.getByTestId("open-booking").getByRole("button", { name: "Move" }).click();
  const move = page.getByTestId("move-hand");
  await move.getByRole("button", { name: "When: Any time" }).click();
  await page.getByRole("button", { name: "After 15:00" }).click();
  await move.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Keep Ines on the waiting list" }).click();
  const why = page.getByRole("dialog", { name: "Cancel this booking" });
  await expect(why).toContainText("Cancel Ines, and keep them on the waiting list. Why?");
  await expect(why).toContainText("The list: Thu 12 Nov, after 15:00.");
  await page.waitForTimeout(350);
  await why.getByRole("button", { name: "No therapist free" }).click();
  await expect(page.getByTestId("toast")).toContainText("Ines is cancelled and on the waiting list: Thu 12 Nov, after 15:00");
  expect(await waits(page)).toMatchObject([{ guestName: "Ines Calder", time: "after15", staffId: PLOY }]);
  expect(await saves(page, "cancelTogether")).toMatchObject([{ waits: { time: "after15" } }]);
  await undo(page).click();
  await expect.poll(() => waits(page)).toEqual([]);
  expect(await booked(page)).toBe(3);
});

test("from the move bar a booking can be cancelled: it asks why at once", async ({ page }) => {
  await open(page, "phone", "&tabbar");
  await visit(page, PLOY, at(14), "Ines Calder");
  await page.locator("[data-appointment]").filter({ hasText: "Ines Calder" }).first().click();
  await page.getByTestId("open-booking").getByRole("button", { name: "Move" }).click();
  await page.getByTestId("move-hand").getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Cancel this booking" }).click();
  const why = page.getByRole("dialog", { name: "Cancel this booking" });
  await expect(why).toContainText("Cancel Ines. Why?");
  await page.waitForTimeout(350);
  await why.getByRole("button", { name: "Guest unwell" }).click();
  await expect(page.getByTestId("toast")).toContainText("Ines is cancelled");
  expect(await waits(page)).toEqual([]);
});

test("asked for: a heart with words while they are with that therapist, said on the card, put right with one line and taken back", async ({ page }) => {
  await open(page, "ipad");
  await visit(page, NOK, at(14), "Ines Calder", NOK);
  await visit(page, PLOY, at(14), "Jonas Perrin", NOK);
  const ines = page.locator("[data-slot=event-calendar-event]").filter({ hasText: "Ines Calder" }), jonas = page.locator("[data-slot=event-calendar-event]").filter({ hasText: "Jonas Perrin" });
  await expect(ines.locator("[data-asked]")).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Ines Calder.*asked for Nok/ })).toBeVisible();
  await expect(jonas.locator("[data-asked]")).toHaveCount(0);
  await jonas.click();
  const card = page.getByTestId("open-booking");
  await expect(card).toContainText("Asked for Nok");
  await ines.click();
  await expect(card).toContainText("Asked for Nok");
  await card.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Take off “asked for Nok”" }).click();
  await expect(card).not.toContainText("Asked for Nok");
  await expect(ines.locator("[data-asked]")).toHaveCount(0);
  await undo(page).click();
  await expect(card).toContainText("Asked for Nok");
  // Nobody knows for Ken: the line says who it would be.
  await page.locator("[data-slot=event-calendar-event]").filter({ hasText: "Anna Schmidt" }).click();
  await expect(card).not.toContainText("Asked for");
  await card.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Anna asked for Mali" }).click();
  await expect(card).toContainText("Asked for Mali");
});

test("a therapist chosen in the bar is the one they asked for; a place that was tapped is only a place", async ({ page }) => {
  await open(page, "ipad");
  await page.getByRole("button", { name: "New appointment" }).first().click();
  await choose(page, "Ruth", /^Ruth Sample/);
  await tap(page, NOK, 15);
  await main(page).click();
  await expect(page.getByText(/is booked, 15:00 with Nok/)).toBeVisible();
  await page.getByRole("button", { name: "New appointment" }).first().click();
  await choose(page, "Ruth", /^Ruth Sample/);
  await bar(page).getByRole("button", { name: "Therapist: Anyone" }).click();
  await page.getByRole("dialog", { name: "Therapist" }).getByRole("button", { name: /^Mali/ }).click();
  await main(page).click();
  const sent = await saves(page) as unknown as { people: { askedStaffId?: string }[] }[];
  expect(sent.map((one) => one.people[0].askedStaffId)).toEqual([undefined, MALI]);
  await expect(said(page)).toHaveCount(0);
});

/** Mali is off from Thursday noon on, and Anna waits for Mali. */
const maliOff = (page: Page) => page.evaluate(({ mali, serviceId }) => window.desk.spa((spa) => {
  spa.off.push({ _id: "fxoffsample1" as never, _creationTime: Date.now(), staffId: mali as never, start: Date.parse("2026-11-12T12:00:00+07:00"), end: Date.parse("2026-11-14T00:00:00+07:00"), label: "Leave" });
  spa.waiting.push({ _id: "fxwait1" as never, guestName: "Anna Sample", serviceId: serviceId as never, durationMin: 60, people: 1, date: "2026-11-12", staffId: mali as never, createdBy: "ploy@example.com", createdAt: Date.now() - 3_600_000 });
}), { mali: MALI, serviceId: THAI });

test("time off taken away in its own window names who waits for that time, beside Undo", async ({ page }) => {
  await open(page, "ipad");
  await maliOff(page);
  await page.getByRole("button", { name: "Mali: break or time off" }).click();
  await page.getByRole("button", { name: /^Change “Leave”/ }).click();
  await page.getByRole("dialog", { name: /Edit time off/ }).getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Removed “Leave” time off.")).toBeVisible();
  await expect(undo(page)).toBeVisible();
  await expect(page.getByText(/Anna.*wanted this/)).toBeVisible();
});

test("time off changed over a booking says who needs somebody else, by name who takes over, and Undo brings the old days back", async ({ page }) => {
  await open(page, "ipad");
  await maliOff(page);
  await visit(page, MALI, at(11), "Ruth Sample");
  await page.getByRole("button", { name: "Mali: break or time off" }).click();
  await page.getByRole("button", { name: /^Change “Leave”/ }).click();
  const box = page.getByRole("dialog", { name: /Edit time off/ });
  await box.getByRole("button", { name: "Clear Start time" }).click();
  await box.getByRole("button", { name: "Save" }).click();
  await expect(box).toContainText("2 bookings need cover");
  await expect(box.getByTestId("cover-list")).toContainText("Ruth Sample");
  await expect(box.getByTestId("cover-list")).not.toContainText("Somebody");
  await undo(page).click();
  await expect(box).toBeHidden();
  const off = await page.evaluate(() => { let rows: { start: number }[] = []; window.desk.spa((spa) => { rows = spa.off.filter((one) => one.label === "Leave"); }); return rows; });
  expect(off.map((one) => one.start)).toEqual([Date.parse("2026-11-12T12:00:00+07:00")]);
});

test("without the right to book there is no list in the menu", async ({ page }) => {
  await open(page, "ipad", "&mayNotBook");
  await page.getByRole("button", { name: "More for the calendar" }).click();
  await expect(page.getByRole("menuitem", { name: "Add time off…" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /Waiting list/ })).toHaveCount(0);
});
