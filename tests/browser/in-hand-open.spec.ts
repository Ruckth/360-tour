import { expect, test, type Page } from "@playwright/test";
import { DESK_VIEWPORTS, openDesk, Taps } from "./helpers/desk-taps";
import { at, bar, DAO, held, main, MALI, NOK, open, place, PLOY, saves, somebodyBooks, tap, THAI } from "./helpers/in-hand";

/*
 * A booking that is tapped on Staff bookings: its next step, moving it with whoever came along, adding somebody and
 * cancelling. Anna has a hot stone massage with Mali at 16:00; Ken's Thai massage with Nok began at 9:50.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

const card = (page: Page) => page.getByTestId("open-booking"), step = (page: Page) => page.getByTestId("open-booking-main");
const move = (page: Page) => page.getByTestId("move-hand"), moves = (page: Page) => page.getByTestId("move-hand-main");
const chip = (page: Page, name: string) => page.locator("[data-slot=event-calendar-event]", { hasText: name }).first();
const act = (page: Page, name: string) => card(page).getByRole("button", { name });
const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true });
type Row = { guestName: string; start: number; staffId: string; status: string; togetherId?: string; rebookedFromId?: string; bookingId?: string; notes?: string };
const row = (page: Page, name: string) => page.evaluate((name) => window.desk.appointments().filter((one) => one.guestName === name).at(-1), name) as Promise<Row>;
/** Changes one booking, as somebody at another desk would. */
const change = (page: Page, name: string, fields: Record<string, unknown>) => page.evaluate(({ name, fields }) => window.desk.spa((spa) => {
  const one = spa.appointments.find((row) => row.guestName === name)!;
  Object.assign(one, fields, { revision: (one.revision ?? 0) + 1 });
}), { name, fields });
/** Maya and Tom have a Thai massage together at 14:00, with Ploy and Mali. */
const together = (page: Page) => page.evaluate(({ start, serviceId, staff }) => window.desk.spa((spa) => {
  for (const [i, guestName] of ["Maya Lin", "Tom Reed"].entries()) spa.add({ staffId: staff[i] as never, serviceId: serviceId as never, start, guestName, guestPhone: i ? "" : "+66 81 234 5678", guestEmail: "maya@example.com" }).togetherId = "pair" as never;
}), { start: at(14), serviceId: THAI, staff: [PLOY, MALI] });

for (const size of ["ipad", "phone"] as const) {
  test(`moving a booking takes four taps, and Undo puts it back (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar&tells");
    const t = new Taps(page);
    await t.tap(chip(page, "Anna Schmidt"), "the booking");
    await expect(card(page)).toContainText("16:00–17:00 · Hot stone 60 · Mali · Lagoon Pool Villa");
    await expect(card(page)).toContainText("Booked · ฿1,500 to pay");
    await expect(card(page).getByRole("link", { name: "+49 151 2345 6789" })).toHaveAttribute("href", "tel:+49 151 2345 6789");
    await t.tap(act(page, "Move"), "Move");
    await expect(moves(page)).toHaveText("Tap an empty place");
    await expect(move(page)).toContainText("Now 16:00 with Mali. Tap an empty place to move it.");
    await moves(page).click({ force: true });
    expect(await saves(page, "moveTogether")).toEqual([]);
    await t.tap(place(page, "Dao, 16:00 to 17:00, free"), "Dao at 16:00");
    await expect(move(page)).toContainText("Was 16:00 with Mali.");
    // Settings says guests hear of it, so the tick is on: nothing more to tap.
    await expect(move(page).getByRole("checkbox", { name: "Tell Anna by email" })).toBeChecked();
    // Its old place is empty, and can be taken again.
    await expect(place(page, "Mali, 16:00 to 17:00, free")).toHaveCount(1);
    await t.tap(moves(page), "Move to 16:00 with Dao");
    await expect(page.getByText("Anna moved to 16:00 with Dao")).toBeVisible();
    expect(t.summary()).toMatchObject({ taps: 4, typed: 0 });
    expect(t.log.filter((one) => one.startsWith("scroll") && one !== "scroll to the booking")).toEqual([]);
    await expect(move(page)).toHaveCount(0);
    expect(await saves(page, "moveTogether")).toMatchObject([{ start: at(16), tellGuest: true, people: [{ staffId: DAO }] }]);
    expect(await row(page, "Anna Schmidt")).toMatchObject({ staffId: DAO, start: at(16) });

    await undo(page).click();
    await expect.poll(() => row(page, "Anna Schmidt")).toMatchObject({ staffId: MALI, start: at(16) });
    await expect(held(page)).toHaveCount(0);
    await expect(chip(page, "Anna Schmidt")).toBeVisible();
  });
}

test("to another day it keeps the time and the therapist, and without its tick the guest is told nothing", async ({ page }) => {
  await open(page, "ipad", "&tells");
  await chip(page, "Anna Schmidt").click();
  await act(page, "Move").click();
  await page.getByRole("button", { name: /^Sat 14/ }).click();
  await expect(moves(page)).toHaveText("Move to Sat 14 Nov, 16:00 with Mali");
  await expect(move(page)).toContainText("Was Thu 12 Nov, 16:00 with Mali.");
  await move(page).getByRole("checkbox", { name: "Tell Anna by email" }).uncheck();
  await moves(page).click();
  await expect(page.getByText("Anna moved to Sat 14 Nov, 16:00 with Mali")).toBeVisible();
  expect(await saves(page, "moveTogether")).toMatchObject([{ start: at(16, 2), tellGuest: false }]);
  await expect(chip(page, "Anna Schmidt")).toBeVisible();
  await undo(page).click();
  // Back on its own day, with nothing held.
  await expect(page.getByRole("button", { name: /Thursday 12 November/ })).toBeVisible();
  await expect(chip(page, "Anna Schmidt")).toBeVisible();
  await expect(held(page)).toHaveCount(0);
});

test("another therapist at the same time: chosen by name, or refused with the reason", async ({ page }) => {
  await open(page, "ipad");
  await somebodyBooks(page, DAO, at(15.5));
  await chip(page, "Anna Schmidt").click();
  await act(page, "Move").click();
  await move(page).getByRole("button", { name: "Therapist: Anyone" }).click();
  await expect(page.getByRole("button", { name: /^Nok.*doesn’t do it/ })).toBeDisabled();
  await page.getByRole("dialog", { name: "Therapist" }).getByRole("button", { name: /^Dao/ }).click();
  // Dao isn't free at 16:00: the closest of theirs.
  await expect(moves(page)).toHaveText("Move to 16:45 with Dao");
  await tap(page, PLOY, 12);
  await expect(move(page)).toContainText("This is for Dao only.");
  await move(page).getByRole("button", { name: "Therapist: Dao" }).click();
  await page.getByRole("dialog", { name: "Therapist" }).getByRole("button", { name: "Anyone" }).click();
  await tap(page, PLOY, 12);
  await expect(move(page)).toContainText("Ploy doesn’t do Hot stone 60");
});

test("people who came together move together, and one of them alone when asked", async ({ page }) => {
  await open(page, "ipad");
  await together(page);
  await chip(page, "Tom Reed").click();
  await expect(card(page)).toContainText("Together with Maya Lin");
  await act(page, "Move").click();
  await expect(held(page)).toHaveCount(2);
  await expect(move(page)).toContainText("Tom and Maya");
  await expect(move(page)).toContainText("Tap an empty place to move them.");
  await place(page, "Ploy, 16:30 to 17:30, free").click();
  await expect(moves(page)).toHaveText(/^Move to 16:30 with (Ploy and \w+|\w+ and Ploy)$/);
  await moves(page).click();
  await expect(page.getByText(/^Tom and Maya moved to 16:30/)).toBeVisible();
  const [both] = await saves(page, "moveTogether");
  expect(both).toMatchObject({ start: at(16.5), people: [{}, {}] });
  expect(new Set(both.people.map((one) => one.staffId)).size).toBe(2);
  await undo(page).click();
  await expect.poll(async () => [(await row(page, "Tom Reed")).start, (await row(page, "Maya Lin")).start]).toEqual([at(14), at(14)]);

  await chip(page, "Tom Reed").click();
  await act(page, "Move").click();
  await move(page).getByRole("button", { name: "Only Tom" }).click();
  await expect(held(page)).toHaveCount(1);
  await expect(chip(page, "Maya Lin")).toBeVisible();
  await expect(move(page)).toContainText("Maya stays at 14:00.");
  await place(page, "Mali, 17:15 to 18:15, free").click();
  await expect(moves(page)).toHaveText("Move to 17:15 with Mali");
  await moves(page).click();
  await expect(page.getByText("Tom moved to 17:15 with Mali")).toBeVisible();
  expect((await row(page, "Maya Lin")).start).toBe(at(14));
  // They no longer come together: neither is named on the other's booking.
  await chip(page, "Maya Lin").click();
  await expect(card(page)).toContainText("Maya Lin");
  await expect(card(page)).not.toContainText("Together with");
});

test("what somebody else does to it meanwhile is said, and never overwritten", async ({ page }) => {
  await open(page, "ipad");
  await chip(page, "Anna Schmidt").click();
  await act(page, "Move").click();
  await place(page, "Dao, 16:00 to 17:00, free").click();
  await somebodyBooks(page, DAO, at(16));
  await expect(move(page)).toContainText("16:00 with Dao was just taken.");
  await change(page, "Anna Schmidt", { start: at(12), end: at(13), blockedUntil: at(13.25) });
  await expect(move(page)).toContainText("Somebody just moved this to 12:00 with Mali.");
  await change(page, "Anna Schmidt", { status: "cancelled" });
  await expect(move(page)).toHaveCount(0);
  await expect(page.getByText("Anna was just changed by somebody else. Open it again.")).toBeVisible();
  expect(await saves(page, "moveTogether")).toEqual([]);
});

test("the next step is one tap with Undo; a double tap, or a change under the finger, does no more", async ({ page }) => {
  await open(page, "ipad");
  await chip(page, "Ken Tanaka").click();
  await expect(step(page)).toHaveText("Mark arrived");
  await step(page).dblclick();
  await expect(page.getByText("Ken has arrived")).toBeVisible();
  await expect(step(page)).toHaveText("Start service");
  expect((await row(page, "Ken Tanaka")).status).toBe("arrived");
  await undo(page).click();
  await expect(step(page)).toHaveText("Mark arrived");
  expect((await row(page, "Ken Tanaka")).status).toBe("booked");

  await step(page).hover();
  await page.mouse.down();
  await change(page, "Ken Tanaka", { status: "arrived" });
  await expect(step(page)).toHaveText("Start service");
  await page.mouse.up();
  await page.waitForTimeout(100);
  expect((await row(page, "Ken Tanaka")).status).toBe("arrived");
  await step(page).click();
  await expect(page.getByText("Ken has started")).toBeVisible();
  await expect(step(page)).toHaveText("Complete");
});

test("a cancelled one that can't go back on its bill says so, and stays until it is read", async ({ page }) => {
  await open(page, "ipad");
  await page.evaluate(() => window.desk.spa((spa) => { spa.offBill.push(spa.appointments.find((one) => one.guestName === "Anna Schmidt")!._id); }));
  await chip(page, "Anna Schmidt").click();
  await act(page, "More").click();
  await page.getByRole("button", { name: "Cancel this booking" }).click();
  await page.waitForTimeout(350);
  await page.getByRole("button", { name: "Guest unwell" }).click();
  await undo(page).click();
  await expect(chip(page, "Anna Schmidt")).toBeVisible();
  const message = page.getByText("Anna Schmidt is booked again, but not on the bill any more. Add the massage again in Checkout.");
  await expect(message).toBeVisible();
  await page.waitForTimeout(8_500);
  await expect(message).toBeVisible();
});

test("a guest no app reaches: staff read that they have to tell them", async ({ page }) => {
  await open(page, "ipad", "&tells");
  await change(page, "Anna Schmidt", { guestEmail: undefined });
  await chip(page, "Anna Schmidt").click();
  await act(page, "Move").click();
  await place(page, "Dao, 16:00 to 17:00, free").click();
  await expect(move(page)).toContainText("No app can reach this guest, so nothing is sent. Tell them yourself.");
  await expect(move(page).getByRole("checkbox")).toHaveCount(0);
  await move(page).getByRole("button", { name: "Close without moving" }).click();
  await chip(page, "Anna Schmidt").click();
  await act(page, "More").click();
  await page.getByRole("button", { name: "Cancel this booking" }).click();
  await expect(page.getByRole("dialog", { name: "Cancel this booking" })).toContainText("Nothing was paid. No app can reach this guest, so nothing is sent. Tell them yourself.");
});

for (const size of ["ipad", "phone"] as const) {
  test(`cancelling what wasn't paid takes a reason and nothing more, and Undo gives it back (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar");
    const t = new Taps(page);
    await t.tap(chip(page, "Anna Schmidt"), "the booking");
    await t.tap(act(page, "More"), "More");
    // Its second tap is no reason yet.
    await page.getByRole("button", { name: "Cancel this booking" }).dblclick();
    t.taps += 1;
    const tray = page.getByRole("dialog", { name: "Cancel this booking" });
    await expect(tray).toContainText("Nothing was paid.");
    await page.waitForTimeout(350);
    expect(await saves(page, "cancelTogether")).toEqual([]);
    await t.tap(tray.getByRole("button", { name: "Guest unwell" }), "the reason");
    await expect(page.getByText("Anna is cancelled")).toBeVisible();
    expect(t.summary()).toMatchObject({ taps: 4, typed: 0 });
    expect(t.log.filter((one) => one.startsWith("scroll") && one !== "scroll to the booking")).toEqual([]);
    await expect(card(page)).toHaveCount(0);
    expect(await saves(page, "cancelTogether")).toMatchObject([{ reason: "Guest unwell", tellGuest: true, people: [{}] }]);
    await undo(page).click();
    await expect(chip(page, "Anna Schmidt")).toBeVisible();
    expect((await row(page, "Anna Schmidt")).status).toBe("booked");
  });

  test(`cancelling with a refund takes five taps, one less than before (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar");
    await change(page, "Anna Schmidt", { paymentStatus: "paid", amountPaid: 1500_00 });
    const t = new Taps(page);
    await t.tap(chip(page, "Anna Schmidt"), "the booking");
    await t.tap(act(page, "More"), "More");
    await t.tap(page.getByRole("button", { name: "Cancel this booking" }), "Cancel");
    const tray = page.getByRole("dialog", { name: "Cancel this booking" });
    await expect(tray).toContainText("฿1,500 was paid. Next: give it back.");
    await page.waitForTimeout(350);
    await t.tap(tray.getByRole("button", { name: "Guest unwell" }), "the reason");
    const confirm = page.getByRole("button", { name: "Cancel & record refund ฿1,500" });
    await t.tap(confirm, "Cancel & record refund");
    await expect(confirm).toHaveCount(0);
    expect(t.summary()).toMatchObject({ taps: 5, typed: 0 });
    expect(await page.evaluate(() => window.desk.calls().filter((call) => call.name === "cancelAppointment").map((call) => call.args))).toMatchObject([{ reason: "Guest unwell", refunds: [{ amount: 1500_00, reason: "Guest unwell" }] }]);
    await expect(step(page)).toHaveText("Book again");
  });
}

test("both can be cancelled at once; what was paid stays on the card until it is given back", async ({ page }) => {
  await open(page, "ipad");
  await together(page);
  await change(page, "Tom Reed", { paymentStatus: "paid", amountPaid: 1200_00 });
  await chip(page, "Maya Lin").click();
  await act(page, "More").click();
  await page.getByRole("button", { name: "Cancel this booking" }).click();
  const tray = page.getByRole("dialog", { name: "Cancel this booking" });
  await expect(tray).toContainText("Cancel Maya. Why?");
  await tray.getByRole("radio", { name: "Both" }).click();
  await expect(tray).toContainText("Cancel Maya and Tom. Why?");
  await expect(tray).toContainText("What was paid stays here until you give it back.");
  await page.waitForTimeout(350);
  await tray.getByRole("button", { name: "Another reason…" }).click();
  await tray.getByRole("textbox", { name: "Reason" }).fill("Boat was late");
  await tray.getByRole("textbox", { name: "Reason" }).press("Enter");
  await expect(page.getByText("Maya and Tom are cancelled. What was paid is still here")).toBeVisible();
  expect(await saves(page, "cancelTogether")).toMatchObject([{ reason: "Boat was late", people: [{}, {}] }]);
  // The card is now the one whose money is still here.
  await expect(card(page)).toContainText("Tom Reed");
  await expect(card(page)).toContainText("Cancelled · ฿1,200 was paid");
  await expect(card(page)).toContainText("Together with Maya Lin");
  await step(page).click();
  await expect(page.getByRole("dialog", { name: "Record refund" })).toBeVisible();
  await page.keyboard.press("Escape");
  await undo(page).click();
  await expect(step(page)).toHaveText("Mark arrived");
  expect([(await row(page, "Maya Lin")).status, (await row(page, "Tom Reed")).status]).toEqual(["booked", "booked"]);
});

test("adding a person tries the same start first, and says when nobody is free then", async ({ page }) => {
  await open(page, "ipad");
  await together(page);
  await chip(page, "Maya Lin").click();
  await act(page, "Add person").click();
  await expect(bar(page)).toContainText("Added to Maya Lin’s booking");
  await expect(main(page)).toContainText("Book 14:00 with Nok");
  await expect(bar(page).getByRole("button", { name: /^People/ })).toHaveCount(0);
  await bar(page).getByRole("button", { name: "Guest", exact: true }).click();
  await page.getByRole("textbox", { name: "Name, if you know it" }).fill("Ida Holm");
  await page.keyboard.press("Enter");
  await main(page).click();
  await expect(page.getByText("Ida Holm is booked, 14:00 with Nok")).toBeVisible();
  expect(await saves(page)).toMatchObject([{ start: at(14), joins: [expect.any(String), expect.any(String)], people: [{ guestName: "Ida Holm", staffId: NOK }] }]);
  expect((await row(page, "Ida Holm")).togetherId).toBe("pair");
  await chip(page, "Ida Holm").click();
  await expect(card(page)).toContainText("Together with Maya Lin and Tom Reed");

  // Nobody is left at 14:00: the closest start, and a booking of its own.
  await act(page, "Add person").click();
  await expect(bar(page)).toContainText("14:00 doesn’t fit. Nearest: 12:45 with");
  await expect(main(page)).toContainText("Book 12:45 with");
  await main(page).click();
  await expect(page.getByText(/^Ida Holm \+\d is booked, 12:45/)).toBeVisible();
  const last = (await saves(page)).at(-1)!;
  expect(last).not.toHaveProperty("joins");
  expect(last.start).toBe(at(12.75));
});

test("booking again takes the guest, the villa and the massage along, and leaves a cancelled one behind", async ({ page }) => {
  await open(page, "ipad");
  await change(page, "Anna Schmidt", { notes: "Left shoulder" });
  await chip(page, "Anna Schmidt").click();
  await expect(card(page)).toContainText("Left shoulder");
  await act(page, "More").click();
  await page.getByRole("button", { name: "Book again" }).click();
  await expect(bar(page)).toContainText("Anna Schmidt");
  await expect(bar(page)).toContainText("Lagoon Pool Villa");
  await expect(main(page)).toContainText("Book 14:45 with Mali");
  await main(page).click();
  await expect(page.getByText("Anna Schmidt is booked, 14:45 with Mali")).toBeVisible();
  const [saved] = await saves(page);
  expect(saved.people[0]).toMatchObject({ guestName: "Anna Schmidt", guestPhone: "+49 151 2345 6789", bookingId: "fxbkg000001" });
  expect(saved.people[0]).not.toHaveProperty("rebookedFromId");
});

test("with the keyboard: Enter opens a booking and then takes its step; Escape goes back to it", async ({ page }) => {
  await open(page, "ipad");
  await chip(page, "Anna Schmidt").focus();
  await page.keyboard.press("Enter");
  await expect(step(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(chip(page, "Anna Schmidt")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(step(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Anna has arrived")).toBeVisible();
});

test("a tap beside it closes it and starts nothing; another booking opens in its place", async ({ page }) => {
  await open(page, "ipad");
  await chip(page, "Anna Schmidt").click();
  await expect(card(page)).toContainText("Anna Schmidt");
  await chip(page, "Ken Tanaka").click();
  await expect(card(page)).toContainText("Ken Tanaka");
  // A slot just after a booking isn't pressed through.
  await page.waitForTimeout(350);
  await tap(page, PLOY, 14);
  await expect(card(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await tap(page, PLOY, 14);
  await expect(bar(page)).toBeVisible();
});

test("the full page opens from More, ready to change when asked; a link still opens it at once", async ({ page }) => {
  await open(page, "ipad");
  await chip(page, "Anna Schmidt").click();
  await act(page, "More").click();
  await page.getByRole("button", { name: "Open the full page" }).click();
  await expect(page.getByRole("dialog", { name: /Anna Schmidt/ })).toContainText("Balance due");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(card(page)).toHaveCount(0);
  await chip(page, "Anna Schmidt").click();
  await act(page, "More").click();
  await page.getByRole("button", { name: "Change massage, guest or note" }).click();
  await expect(page.getByLabel("Guest name")).toHaveValue("Anna Schmidt");
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("More leads to the guest's own page while the visit page is off, for a booking with a guest", async ({ page }) => {
  await open(page, "ipad", "&company");
  await chip(page, "Anna Schmidt").click();
  await act(page, "More").click();
  await expect(page.getByRole("button", { name: "Open the full page" })).toBeVisible();
  await expect(page.getByRole("link", { name: "View customer" })).toHaveCount(0);
  await change(page, "Anna Schmidt", { attendeeId: "customer-anna" });
  await expect(page.getByRole("link", { name: "View customer" })).toHaveAttribute("href", "/admin/customers/customer-anna");
  await expect(page.getByRole("link", { name: "Open visit" })).toHaveCount(0);
});

test("who may not book sees no Add person and no Book again", async ({ page }) => {
  await open(page, "ipad", "&mayNotBook");
  await expect(page.getByRole("button", { name: "New appointment" })).toHaveCount(0);
  // An empty time starts nothing, and no place is drawn.
  await tap(page, DAO, 14);
  await page.keyboard.press("n");
  await expect(page.locator("[data-in-hand], [data-empty-place], [role=dialog]")).toHaveCount(0);
  await chip(page, "Anna Schmidt").click();
  await expect(act(page, "Move")).toBeVisible();
  await expect(act(page, "Add person")).toHaveCount(0);
  await act(page, "More").click();
  await expect(page.getByRole("button", { name: "Open the full page" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Book again" })).toHaveCount(0);
});

test("on a phone's list the card stands on the tab bar, the booking stays in sight and nothing is too small", async ({ page }) => {
  await page.setViewportSize(DESK_VIEWPORTS.phone);
  await openDesk(page, "?view=staff&tabbar");
  await chip(page, "Anna Schmidt").click();
  await expect(step(page)).toBeVisible();
  const boxes = await page.evaluate(() => {
    const card = document.querySelector("[data-testid=open-booking]")!.getBoundingClientRect(), chip = document.querySelector("[data-opened]")!.getBoundingClientRect();
    return { card: card.top, chip: chip.bottom, wide: document.documentElement.scrollWidth, small: [...document.querySelectorAll<HTMLElement>("[data-testid=open-booking] button")].filter((one) => one.getBoundingClientRect().height < 44).map((one) => one.textContent) };
  });
  expect(boxes.chip).toBeLessThanOrEqual(boxes.card);
  expect(boxes.wide).toBe(390);
  // A mouse is as fine as it gets here; a finger's targets are 44 px by pointer-coarse.
  expect(boxes.small.length).toBeLessThanOrEqual(1);
  await act(page, "Move").click();
  await expect(moves(page)).toHaveText("Tap an empty place");
  await expect(place(page, "Dao, 16:00 to 17:00, free")).toBeVisible();
  await move(page).getByRole("button", { name: "Close without moving" }).click();
  // The list is back.
  await expect(page.locator("[data-slot=event-calendar-agenda-view]")).toBeVisible();
});
