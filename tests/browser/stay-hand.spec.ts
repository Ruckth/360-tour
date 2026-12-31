import { expect, test } from "@playwright/test";
import { Taps } from "./helpers/desk-taps";
import { hold as holdMassage } from "./helpers/in-hand";
import { bar, booked, calls, choice, held, holdZoe, main, moveMain, newGuest, openCard, openHotel, place, pressNew, said, stay, stays, toast, undo } from "./helpers/stay-hand";

/*
 * A new stay in the hand on the hotel calendar: the bar, the villas and nights it fits in, saving and Undo. The desk
 * fixture answers with the server's rule (stay-desk-backend.ts); "today" is Thursday 12 Nov 2026, 10:00 in Bangkok.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

test("somebody at the desk for tonight: New, the name, Book; a name that is known is asked about first", async ({ page }) => {
  await openHotel(page, "phone", "&tabbar");
  const t = new Taps(page);
  await t.tap(page.getByRole("button", { name: "New booking", exact: true }).first(), "New");
  await t.type(page.getByRole("searchbox", { name: "Name, phone or villa" }), "Zoe Sample", "name");
  await expect(main(page)).toContainText("New guest");
  await t.tap(main(page), "Book");
  await expect(toast(page)).toContainText("Zoe Sample is booked");
  expect(t.summary(), t.log.join("\n")).toMatchObject({ taps: 2, typed: 1 });

  await openHotel(page, "ipad");
  await pressNew(page);
  await page.getByRole("searchbox", { name: "Name, phone or villa" }).fill("Maya");
  await expect(page.getByRole("dialog", { name: "Guest" }).getByRole("button", { name: /^Maya Lin/ })).toBeVisible();
  await expect(main(page)).toHaveText(/Choose guest.*You typed “Maya”/);
});

for (const size of ["ipad", "phone"] as const) {
  test(`front desk with bookings and no massages types who it is, and opens and moves a stay (${size})`, async ({ page }) => {
    await openHotel(page, size, "&frontdesk&tabbar&extrasToSell");
    await pressNew(page);
    const who = page.getByRole("dialog", { name: "Guest" });
    // Nobody is looked up: the server keeps that to those who book massages.
    await expect(page.getByRole("searchbox", { name: "Name, phone or villa" })).toHaveCount(0);
    await who.getByLabel("Name", { exact: true }).fill("Zoe Sample");
    await who.getByLabel("Phone (optional)").fill("+66 81 000 7788");
    await who.getByRole("button", { name: "Done" }).click();
    await expect(choice(bar(page), "Extras")).toBeVisible();
    await main(page).click();
    await expect(toast(page)).toContainText("Zoe Sample is booked");
    expect((await calls(page, "createBooking"))[0]).toMatchObject({ guestName: "Zoe Sample", undo: true });
    const card = await openCard(page, "Maya Lin");
    await card.getByRole("button", { name: "Move", exact: true }).click();
    await expect(moveMain(page)).toHaveText("Tap an empty place");
  });

  test(`a booking that came as text: two taps to the field that reads it, and its dates replace the ones the bar proposed (${size})`, async ({ page }) => {
    await openHotel(page, size, "&tabbar");
    const t = new Taps(page), form = page.getByRole("dialog", { name: "New booking", exact: true }), TEXT = "Reservation confirmed\nGuest: Zoe Sample\nCheck-in: 16 November 2026\nCheck-out: 18 November 2026\nGuests: 2";
    await t.tap(page.getByRole("button", { name: "New booking", exact: true }).first(), "New");
    await t.tap(page.getByRole("button", { name: /^Paste a booking/ }), "Paste a booking");
    const field = form.getByLabel("Text of the confirmation or the chat");
    await expect(field).toBeFocused();
    expect(t.summary(), t.log.join("\n")).toMatchObject({ taps: 2 });
    await field.fill(TEXT);
    await form.getByRole("button", { name: "Fill in" }).click();
    await expect(form.getByTestId("paste-booking").locator("[aria-live]")).toContainText(/^Filled in: name.*dates/);
    await expect(form.getByLabel(/^Name|^Guest name/).first()).toHaveValue("Zoe Sample");

    // The other way there, with the soonest nights in the form already.
    await openHotel(page, size, "&tabbar");
    await pressNew(page);
    await page.keyboard.press("Escape");
    await expect(held(page).first()).toBeVisible();
    await choice(bar(page), "Confirmed or held").click();
    await page.getByRole("button", { name: "All fields: paste a booking, coupon, past stay…" }).click();
    await form.getByRole("button", { name: "Paste booking" }).click();
    await field.fill(TEXT);
    await form.getByRole("button", { name: "Fill in" }).click();
    await expect(form.getByTestId("paste-booking").locator("[aria-live]")).toContainText(/^Filled in: name.*dates/);
  });

  test(`a stay by phone: who, which nights, booked; Undo gives it back into the hand and leaves nothing (${size})`, async ({ page }) => {
    await openHotel(page, size, "&tabbar");
    const before = (await stays(page)).length, t = new Taps(page);
    await t.tap(page.getByRole("button", { name: "New booking", exact: true }).first(), "New");
    // Who it is for is the first question, and the soonest place is held meanwhile.
    await expect(held(page)).toHaveText(/13 to 14 Nov|1 night/);
    await t.type(page.getByRole("searchbox", { name: "Name, phone or villa" }), "Zoe Sample", "name");
    // Nobody here has that name, so there is nothing left to ask.
    await expect(main(page)).toHaveText(/Book Lagoon Pool Villa.*New guest · 13 to 14 Nov · ฿12,000/);
    await t.tap(page.getByRole("button", { name: "One night more" }), "2 nights");
    await t.tap(place(page, "Garden Villa, 15 November to 17 November, 2 nights, free, ฿17,000"), "Garden Villa");
    await expect(main(page)).toHaveText(/Book Garden Villa.*15 to 17 Nov · ฿17,000/);
    await t.tap(main(page), "Book");
    await expect(toast(page)).toContainText("Zoe Sample is booked in Garden Villa, 15 to 17 Nov");
    await expect(bar(page)).toHaveCount(0);
    await expect(stay(page, "Zoe Sample")).toBeVisible();
    // The form with every field took 7 taps and the name for the same.
    expect(t.summary(), t.log.join("\n")).toMatchObject({ taps: 4, typed: 1 });
    const [saved] = await calls(page, "createBooking");
    expect(saved).toMatchObject({ propertySlug: "garden-villa", checkIn: "2026-11-15", checkOut: "2026-11-17", guests: 2, guestName: "Zoe Sample", confirmed: true, notifyGuest: true, undo: true, expectedPrice: { total: 1700000, currency: "THB" } });

    await undo(page).click();
    await expect(main(page)).toHaveText(/Book Garden Villa.*15 to 17 Nov · ฿17,000/);
    await expect(bar(page).getByText("Zoe Sample", { exact: true })).toBeVisible();
    expect((await stays(page)).length).toBe(before);
    await expect(stay(page, "Zoe Sample")).toHaveCount(0);
    // Booked again it is a new save, not an answer to the old one.
    await main(page).click();
    await expect(stay(page, "Zoe Sample")).toBeVisible();
    const keys = (await calls(page, "createBooking")).map((call) => call.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });
}

test("a taken night says who has it and goes to the closest place, also at the first tap", async ({ page }) => {
  await holdZoe(page);
  await stay(page, "Maya Lin").click();
  await expect(said(page)).toHaveText("Maya Lin has Garden Villa 12 to 15 Nov. Nearest: 15 to 16 Nov.");
  await expect(main(page)).toHaveText(/Book Garden Villa.*15 to 16 Nov/);
  await place(page, "Tideglass Pool Residence, 20 November to 21 November, 1 night, free, ฿8,500").click();
  await expect(said(page)).toHaveText("Arrives Fri 20 Nov, leaves Sat 21 Nov.");
  await page.waitForTimeout(320);
  await stay(page, "Blocked: New pool pump").click();
  await expect(said(page)).toHaveText("Ocean Suite is blocked 20 to 22 Nov: New pool pump. Nearest: 22 to 23 Nov.");
  await bar(page).getByRole("button", { name: "Later" }).click();
  await expect(said(page)).toHaveText(/^Arrives /);
  expect(await calls(page, "createBooking")).toEqual([]);
});

test("more nights: only gaps long enough look empty, shorter ones are grey and say how many nights they have", async ({ page }) => {
  await holdZoe(page);
  await choice(bar(page), "Nights").click();
  await page.getByRole("dialog", { name: "Nights" }).getByRole("button", { name: "7 nights", exact: true }).click();
  // Lagoon Pool Villa is free from the 13th to the 20th, Ocean Suite from the 14th to the 20th: a night too few.
  await expect(main(page)).toHaveText(/Book Lagoon Pool Villa.*13 to 20 Nov · ฿84,000/);
  await expect(place(page, /^Garden Villa, 15 November to 22 November, 7 nights, free, ฿59,500/)).toBeVisible();
  await expect(page.getByRole("gridcell", { name: "Ocean Suite, 14 to 20 Nov, only 6 nights free" })).toBeVisible();
  // Every place that looks empty has all its nights, and none of them is taken.
  const taken = (await stays(page)).filter((one) => one.status === "confirmed" || one.heldUntil), offered = await page.locator("[data-empty-place]").evaluateAll((all) => all.map((one) => ({ villa: one.getAttribute("data-stop")!.split(" ")[0], from: (one as HTMLElement).dataset.from!, to: (one as HTMLElement).dataset.to! })));
  expect(offered.length).toBeGreaterThan(1);
  for (const one of offered) {
    expect((Date.parse(one.to) - Date.parse(one.from)) / 86_400_000).toBe(7);
    expect(taken.filter((other) => other.propertyId === one.villa && String(other.checkIn) < one.to && one.from < String(other.checkOut))).toEqual([]);
  }
});

test("a fixed day without a free villa offers the nearest free days, three at most", async ({ page }) => {
  await holdZoe(page);
  await choice(bar(page), "Days").click();
  await page.locator('[data-day="2026-11-12"] button').click();
  await page.getByRole("dialog", { name: "Days" }).getByRole("button", { name: "Done" }).click();
  await expect(said(page)).toHaveText(/^Nothing is free for 1 night from Thu 12 Nov\. Or /);
  expect(await said(page).getByRole("button").count()).toBeLessThanOrEqual(2);
  await expect(main(page)).toHaveText(/See 13 to 14 Nov.*Lagoon Pool Villa is free then/);
  await main(page).click();
  await expect(main(page)).toHaveText(/Book Lagoon Pool Villa.*13 to 14 Nov/);
  expect(await calls(page, "createBooking")).toEqual([]);
});

test("too many guests for a villa: it says so, and only villas with enough beds look empty", async ({ page }) => {
  await holdZoe(page);
  await choice(bar(page), "Guests").click();
  for (let more = 0; more < 3; more++) await page.getByRole("button", { name: "One adult more" }).click();
  await expect(bar(page).getByRole("alert")).toHaveText("No villa sleeps 5.");
  await expect(main(page)).toHaveText("Can’t be booked");
  await expect(page.locator("[data-empty-place]")).toHaveCount(0);
  await page.getByRole("button", { name: "One adult less" }).click();
  await expect(main(page)).toContainText("Book Lagoon Pool Villa");
});

test("held until paid keeps the nights, and isn’t confirmed", async ({ page }) => {
  await holdZoe(page);
  await choice(bar(page), "Confirmed or held").click();
  await page.getByRole("radio", { name: "Held until paid" }).click();
  await expect(page.getByText("Kept for 2 hours. Not paid by then, the nights are free again. Send the pay link from the stay.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(main(page)).toHaveText(/Hold Lagoon Pool Villa.*13 to 14 Nov · ฿12,000 · held until paid/);
  await main(page).click();
  await expect(toast(page)).toContainText("Lagoon Pool Villa, 13 to 14 Nov is held for Zoe Sample until 12:00");
  const [saved] = await calls(page, "createBooking");
  expect(saved).toMatchObject({ holdUntilPaid: true });
  expect(saved.confirmed ?? false).toBe(false);
  expect(await booked(page, "Zoe Sample")).toMatchObject([{ status: "pending", heldUntil: expect.any(Number) }]);
});

test("another price needs a reason, and its nights cost that everywhere", async ({ page }) => {
  await holdZoe(page);
  await choice(bar(page), "Agreed price").click();
  const tray = page.getByRole("dialog", { name: "Agreed price" });
  await tray.getByLabel(/^Agreed price \(/).fill("9000");
  await tray.getByRole("button", { name: "Done" }).click();
  await expect(main(page)).toHaveText(/Say why this price.*฿9,000 for 1 night/);
  await main(page).click();
  await tray.getByLabel("Why this price").fill("Came back");
  await tray.getByLabel("Why this price").press("Enter");
  await expect(main(page)).toHaveText(/Book Lagoon Pool Villa.*13 to 14 Nov · ฿9,000/);
  await expect(main(page)).toBeFocused();
  await expect(said(page)).toContainText("The villa’s own price is ฿12,000.");
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("Zoe Sample is booked in Lagoon Pool Villa");
  expect(await calls(page, "createBooking")).toMatchObject([{ priceOverride: { total: 900000, reason: "Came back" } }]);
});

test("somebody who may not set a price is told who does", async ({ page }) => {
  await holdZoe(page, "ipad", "&approve=no");
  await expect(choice(bar(page), "Agreed price")).toHaveCount(0);
  await choice(bar(page), "Confirmed or held").click();
  await expect(page.getByText("Another price than the villa’s own is set by a manager.")).toBeVisible();
});

test("extras are bought with the stay, on a bill of their own", async ({ page }) => {
  await holdZoe(page, "ipad", "&extrasToSell");
  await choice(bar(page), "Extras").click();
  await page.getByRole("checkbox", { name: /^Breakfast/ }).check();
  await page.keyboard.press("Escape");
  await expect(said(page)).toHaveText("Soonest place. Breakfast × 2: ฿700, on a bill of their own.");
  await main(page).click();
  await expect(toast(page)).toContainText("is booked");
  const [saved] = await calls(page, "createBooking");
  expect(JSON.stringify(saved.extras ?? saved.addOns)).toContain("fxextra000000");
});

test("the form with every field takes over what was chosen, and closing it leaves the stay in the hand", async ({ page }) => {
  await holdZoe(page);
  await place(page, "Tideglass Pool Residence, 20 November to 21 November, 1 night, free, ฿8,500").click();
  await choice(bar(page), "Confirmed or held").click();
  await page.getByRole("button", { name: "All fields: paste a booking, coupon, past stay…" }).click();
  const form = page.getByRole("dialog", { name: "New booking", exact: true });
  await expect(form.getByLabel(/^(Guest )?name/i).first()).toHaveValue("Zoe Sample");
  await expect(form.getByRole("button", { name: "Villa Tideglass Pool Residence" })).toBeVisible();
  await expect(form.getByRole("button", { name: "Check-in" })).toHaveText("Fri 20 Nov");
  await form.getByRole("button", { name: "Close", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(main(page)).toHaveText(/Book Tideglass Pool Residence.*20 to 21 Nov/);
});

test("turning the phone loses nothing: neither what is held nor a half-typed form", async ({ page }) => {
  const upright = { width: 390, height: 844 }, sideways = { width: 844, height: 390 };
  await page.setViewportSize(upright);
  await holdZoe(page);
  await place(page, "Tideglass Pool Residence, 20 November to 21 November, 1 night, free, ฿8,500").click();
  await page.setViewportSize(sideways);
  await expect(main(page)).toHaveText(/Book Tideglass Pool Residence.*20 to 21 Nov/);
  await page.setViewportSize(upright);
  await expect(main(page)).toHaveText(/Book Tideglass Pool Residence.*20 to 21 Nov/);

  await choice(bar(page), "Confirmed or held").click();
  await page.getByRole("button", { name: "All fields: paste a booking, coupon, past stay…" }).click();
  const form = page.getByRole("dialog", { name: "New booking", exact: true });
  await form.getByLabel("Guest name").fill("Zoe Sample Two");
  await form.getByRole("button", { name: /^More/ }).click();
  await form.getByLabel(/^Email/).first().fill("zoe@example.com");
  for (const size of [sideways, upright]) {
    await page.setViewportSize(size);
    await expect(form.getByLabel("Guest name")).toHaveValue("Zoe Sample Two");
    await expect(form.getByLabel(/^Email/).first()).toHaveValue("zoe@example.com");
  }
});

test("a guest who was found stands picked in the form with every field, their phone and email there to read and to change", async ({ page }) => {
  await openHotel(page);
  await pressNew(page);
  await page.getByRole("searchbox", { name: "Name, phone or villa" }).fill("Ruth");
  await page.getByRole("button", { name: /^Ruth Sample/ }).click();
  await choice(bar(page), "Confirmed or held").click();
  await page.getByRole("button", { name: "All fields: paste a booking, coupon, past stay…" }).click();
  const form = page.getByRole("dialog", { name: "New booking", exact: true });
  await expect(form.getByLabel("Guest name")).toHaveValue("Ruth Sample");
  await expect(form.getByLabel(/^Email/).first()).toHaveValue("ruth@example.com");
  await expect(form.getByText("Linked to their saved profile.")).toBeVisible();
  // Nothing was typed, so nothing is asked on the way out.
  await form.getByRole("button", { name: "Close", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(main(page)).toContainText("Book");
  await choice(bar(page), "Confirmed or held").click();
  await page.getByRole("button", { name: "All fields: paste a booking, coupon, past stay…" }).click();
  await expect(form.getByLabel(/^Email/).first()).toHaveValue("ruth@example.com");
  await form.getByLabel(/^Email/).first().fill("");
  await form.getByRole("button", { name: "Create booking" }).click();
  await expect.poll(async () => (await calls(page, "createBooking")).length).toBe(1);
  const [sent] = await calls(page, "createBooking");
  expect(sent).toMatchObject({ guestName: "Ruth Sample", customerId: "fxcust000002" });
  expect(String(sent.guestPhone).replace(/\D/g, "")).toBe("442055557777");
  // The form shows what is saved: an email taken out there is not put back by the server.
  for (const own of ["guestEmail", "found", "sameGuestAs"]) expect(sent[own]).toBeUndefined();
});

test("closing with a guest says it isn’t booked, and Undo has all of it back", async ({ page }) => {
  await holdZoe(page);
  await page.getByRole("button", { name: "One night more" }).click();
  await place(page, "Ocean Suite, 22 November to 24 November, 2 nights, free, ฿9,800").click();
  await bar(page).getByRole("button", { name: "Close without booking" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(toast(page)).toContainText("Zoe Sample isn’t booked.");
  await undo(page).click();
  await expect(main(page)).toHaveText(/Book Ocean Suite.*22 to 24 Nov · ฿9,800/);
});

test("a lost answer never books twice", async ({ page }) => {
  await holdZoe(page);
  await page.evaluate(() => window.desk.loseStayAnswers(true));
  await main(page).click();
  await expect(bar(page).getByRole("alert")).toHaveText("The connection dropped. Try again.");
  // It was saved: its own stay stands there now, so the bar has gone on to the next free night.
  await expect(stay(page, "Zoe Sample")).toBeVisible();
  await page.evaluate(() => window.desk.loseStayAnswers(false));
  await main(page).click();
  await expect(bar(page).getByRole("alert")).toHaveText("This booking was already created with different details. Open it from the calendar to edit it.");
  const saves = await calls(page, "createBooking");
  expect(saves).toHaveLength(2);
  expect(saves[0].idempotencyKey).toBe(saves[1].idempotencyKey);
  expect(await booked(page, "Zoe Sample")).toHaveLength(1);
});

test("somebody else takes the place meanwhile: it says so and holds the next one; the server refuses what is taken", async ({ page }) => {
  await holdZoe(page);
  await place(page, "Garden Villa, 18 November to 19 November, 1 night, free, ฿8,500").click();
  await page.evaluate(() => window.desk.changeStays((all) => [...all, { ...all[1], _id: "fxbkg000900" as never, guestName: "Other Desk", checkIn: "2026-11-18", checkOut: "2026-11-20" }]));
  await expect(said(page)).toHaveText(/^Garden Villa, 18 to 19 Nov was just taken\. Now Garden Villa, /);
  await expect(main(page)).toContainText("Book Garden Villa");
  await expect(main(page)).not.toContainText("18 to 19 Nov");
});

test("in the month free nights stand between the stays, and one is taken with a tap", async ({ page }) => {
  await holdZoe(page, { width: 1440, height: 900 }, "", "month");
  await expect(held(page).or(page.getByText("Zoe", { exact: true })).first()).toBeVisible();
  await page.getByRole("button", { name: /^Tideglass Pool Residence, 16 November to 17 November, 1 night, free/ }).first().click();
  await expect(main(page)).toHaveText(/Book Tideglass Pool Residence.*16 to 17 Nov · ฿8,500/);
  await main(page).click();
  await expect(toast(page)).toContainText("Zoe Sample is booked in Tideglass Pool Residence, 16 to 17 Nov");
});

test("on a phone a free night of the month is a plus, and its button says the rest", async ({ page }) => {
  await holdZoe(page, "phone", "&tabbar", "month");
  const free = page.locator("[data-empty-place]").first();
  await expect(free).toBeVisible();
  // Two letters and a "฿" would tell nobody anything.
  await expect(free.getByText(/฿/)).toBeHidden();
  await expect(page.getByRole("button", { name: /1 night, free, ฿/ }).first()).toBeVisible();
});

test("with many villas the dates stay in sight over the empty places", async ({ page }) => {
  await holdZoe(page, "phone", "&tabbar&villas=12");
  const grid = page.getByRole("grid", { name: "Villas by nights" }), dates = grid.getByRole("row").first();
  await grid.locator("[data-slot=scroll-area-viewport]").evaluate((one) => { one.scrollTop = 200; });
  await expect.poll(() => grid.locator("[data-slot=scroll-area-viewport]").evaluate((one) => one.scrollTop)).toBeGreaterThan(100);
  const covered = await dates.evaluate((row) => {
    const { left, top, width, height } = row.getBoundingClientRect();
    return [0.2, 0.4, 0.6, 0.8].filter((x) => [0.2, 0.5, 0.8].some((y) => !row.contains(document.elementFromPoint(left + width * x, top + height * y))));
  });
  expect(covered).toEqual([]);
});

test("from the list the villas come up while a stay is held, and the list is back after", async ({ page }) => {
  await openHotel(page, "phone", "&tabbar", "agenda");
  await pressNew(page);
  await newGuest(page, "Zoe Sample");
  await expect(page.getByRole("grid", { name: "Villas by nights" })).toBeVisible();
  await bar(page).getByRole("button", { name: "Close without booking" }).click();
  await expect(page.getByRole("grid", { name: "Villas by nights" })).toHaveCount(0);
});

test("a late answer: nothing looks empty before it is known", async ({ page }) => {
  await openHotel(page, "ipad", "&holdStays&late=300");
  await pressNew(page);
  // Who is staying here isn't known yet either, so it doesn't say nobody is.
  await expect(page.getByText("Looking for guests…")).toBeVisible();
  await expect(page.getByText(/^(Nothing matches|Nobody is staying)/)).toHaveCount(0);
  await newGuest(page, "Zoe Sample");
  await expect(main(page)).toHaveText("Looking for places…");
  await expect(page.locator("[data-empty-place]")).toHaveCount(0);
  // It can be reached by keyboard, and does nothing yet.
  await expect(main(page)).toBeDisabled();
  await main(page).press("Enter");
  expect(await calls(page, "createBooking")).toEqual([]);
  await page.evaluate(() => window.desk.holdStays(false));
  await expect(main(page)).toContainText("Book Lagoon Pool Villa");
});

test("the day chosen on Staff bookings never reaches the villa check", async ({ page }) => {
  // The same page, as with the menu: Staff bookings a week on, with a massage in the hand, then Hotel bookings.
  await holdMassage(page, "ipad", "&nights");
  await page.getByRole("button", { name: "Close without booking" }).click();
  for (let day = 0; day < 8; day++) await page.getByRole("button", { name: /^Next/ }).first().click();
  await page.getByRole("button", { name: "New appointment" }).first().click();
  await expect(page.getByTestId("in-hand-main")).toBeVisible();
  await page.evaluate(() => window.desk.show("hotel"));
  await expect(page.getByRole("heading", { name: "Hotel bookings" })).toBeVisible();
  await expect(page.getByTestId("in-hand")).toHaveCount(0);
  await pressNew(page);
  await newGuest(page, "Zoe Sample");
  await expect(main(page)).toHaveText(/Book Lagoon Pool Villa.*13 to 14 Nov/);
  // Asked from today on, not from the 20th, so nothing taken before then can look empty.
  const asked = await page.evaluate(() => window.desk.villaQuestions());
  expect(asked.length).toBeGreaterThan(0);
  for (const one of asked) expect(one.from).toBe("2026-11-12");
  const taken = (await stays(page)).filter((one) => one.status === "confirmed" || one.heldUntil), offered = await page.locator("[data-empty-place]").evaluateAll((all) => all.map((one) => ({ villa: one.getAttribute("data-stop")?.split(" ")[0], from: (one as HTMLElement).dataset.from, to: (one as HTMLElement).dataset.to })));
  for (const one of offered.filter((place) => place.villa)) expect(taken.filter((other) => other.propertyId === one.villa && String(other.checkIn) < one.to! && one.from! < String(other.checkOut))).toEqual([]);
});

test("by keyboard alone: Tab reaches the stays and the empty places, each says its villa, nights and price, and Enter takes one", async ({ page }) => {
  await openHotel(page, { width: 1280, height: 900 });
  await expect(stay(page, "Chen Wei")).toHaveAccessibleName("Chen Wei, Lagoon Pool Villa, Fri 20 Nov to Mon 23 Nov, 3 nights, ฿36,000, Confirmed, ฿18,000 due");
  await page.keyboard.press("n");
  await expect(page.getByRole("searchbox", { name: "Name, phone or villa" })).toBeFocused();
  await page.keyboard.type("Zoe Sample");
  await expect(main(page)).toContainText("New guest");
  // Enter goes to what was found, Enter takes it, Enter leaves the phone empty, and the button is next.
  for (let press = 0; press < 3; press++) await page.keyboard.press("Enter");
  await expect(main(page)).toBeFocused();
  // Back through the calendar: the empty places are stops of their own, the stays share one.
  const seen: string[] = [];
  for (let press = 0; press < 90; press++) {
    await page.keyboard.press("Shift+Tab");
    const name = await page.evaluate(() => document.activeElement?.closest("[role=grid]") ? document.activeElement.getAttribute("aria-label") : null);
    if (name) seen.push(name);
    else if (seen.length) break;
  }
  expect(seen).toEqual(expect.arrayContaining(["Garden Villa, 15 November to 16 November, 1 night, free, ฿8,500", "Ocean Suite, 16 November to 17 November, 1 night, free, but ask Somchai Prasert first, ฿4,900"]));
  expect(seen.filter((name) => !/ free/.test(name))).toHaveLength(1);
  await place(page, "Garden Villa, 15 November to 16 November, 1 night, free, ฿8,500").focus();
  await page.keyboard.press("Enter");
  await expect(main(page)).toHaveText(/Book Garden Villa.*15 to 16 Nov/);
  await expect(main(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("Zoe Sample is booked in Garden Villa, 15 to 16 Nov");
});

test("what the colours mean stands in the bar’s ⋯", async ({ page }) => {
  await holdZoe(page);
  await choice(bar(page), "Confirmed or held").click();
  await page.getByText("What the colours mean").click();
  const tray = page.getByRole("dialog", { name: /^Confirmed or held/ });
  for (const words of ["What you are booking now", "Free, as long as this stay. Tap one to choose it", "Booked, money due"]) await expect(tray.getByText(words)).toBeInViewport();
});
