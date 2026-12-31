import { expect, test } from "@playwright/test";
import { Taps } from "./helpers/desk-taps";
import { at, bar, booked, choose, DAO, guests, held, hold, main, MALI, NOK, open, place, PLOY, said, saves, search, somebodyBooks, tap, THAI } from "./helpers/in-hand";

/*
 * A booking in the hand on Staff bookings: the bar, the empty places for it, saving and Undo. The desk fixture's
 * places and saves run the real rules (spa-desk-backend.ts); "today" is Thursday 12 Nov 2026, 10:00 in Bangkok.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

for (const size of ["ipad", "phone"] as const) {
  test(`a walk-in right now takes two taps, and Undo gives it back into the hand (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar");
    const t = new Taps(page);
    await t.tap(page.getByRole("button", { name: "New appointment" }).first(), "New");
    await expect(main(page)).toHaveText(/Book walk-in.*10:00 with Ploy · ฿1,200/);
    await t.tap(main(page), "Book walk-in");
    const toast = page.getByText("Walk-in is booked, 10:00 with Ploy");
    await expect(toast).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
    expect(t.summary()).toMatchObject({ taps: 2, typed: 0, scrolls: 0 });
    expect(await saves(page)).toMatchObject([{ start: at(10), people: [{ staffId: PLOY, guestName: "", serviceId: THAI }] }]);
    expect(await booked(page)).toBe(3);

    // Above the tab bar, so it can be pressed.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(main(page)).toHaveText(/Book walk-in.*10:00 with Ploy/);
    await expect(held(page)).toHaveCount(1);
    expect(await booked(page)).toBe(2);
    await main(page).click();
    await expect(toast).toBeVisible();
    const keys = (await saves(page)).map((save) => save.key);
    expect(new Set(keys).size).toBe(2);
    expect(await booked(page)).toBe(3);
  });
}

test("a taken time says who has it and goes to the closest place; an empty place is chosen as it is", async ({ page }) => {
  await hold(page);
  await page.getByRole("button", { name: /^Ken Tanaka · Thai massage/ }).click();
  await expect(said(page)).toHaveText("Nok has Ken 09:50 to 10:50. Nearest: 11:15.");
  await expect(main(page)).toContainText("11:15 with Nok");
  // More than an hour ahead: that is no walk-in any more, so it asks for the guest.
  await expect(main(page)).toContainText("Choose guest");
  await place(page, "Mali, 12:30 to 13:30, free").click();
  await expect(main(page)).toContainText("12:30 with Mali");
  await expect(said(page)).toHaveText("Mali has 1 massage today.");
  // Dao doesn't do Thai massage: it says so and keeps the place.
  // The calendar lets no press through within 0.3 s of one on a booking.
  await page.waitForTimeout(320);
  await tap(page, DAO, 14);
  await expect(said(page)).toHaveText("Dao doesn’t do Thai massage 60.");
  await expect(main(page)).toContainText("12:30 with Mali");
  await bar(page).getByRole("button", { name: "Later" }).click();
  await expect(main(page)).toContainText("12:45 with Mali");
  await bar(page).getByRole("button", { name: "Earlier" }).click();
  await bar(page).getByRole("button", { name: "Earlier" }).click();
  await expect(main(page)).toContainText("12:15 with Mali");
  expect(await saves(page)).toEqual([]);
});

test("a tap on an empty time starts there; a time that is over still opens the form for work done", async ({ page }) => {
  await open(page, "ipad");
  await tap(page, PLOY, 12);
  await expect(main(page)).toContainText("12:00 with Ploy");
  await expect(held(page)).toContainText("12:00–13:00");
  await bar(page).getByRole("button", { name: "Close without booking" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByText("isn’t booked")).toHaveCount(0);
  await tap(page, PLOY, 9.25);
  await expect(page.getByRole("dialog", { name: "New appointment" })).toBeVisible();
});

test("a place somebody else takes is given up with a word, and never while a finger is down", async ({ page }) => {
  await hold(page);
  await page.keyboard.press("Escape");
  await somebodyBooks(page, PLOY, at(10));
  await expect(said(page)).toHaveText("10:00 with Ploy was just taken. Now 10:00 with Mali.");
  await expect(main(page)).toContainText("10:00 with Mali");
  // Pressed, and in that moment the place goes: the button still means what it said, and the server says no.
  await main(page).hover();
  await page.mouse.down();
  await somebodyBooks(page, MALI, at(10));
  await page.waitForTimeout(150);
  await expect(main(page)).toContainText("10:00 with Mali");
  await page.mouse.up();
  await expect(bar(page).getByRole("alert")).toHaveText("That time is no longer available. Pick another time.");
  await expect(main(page)).not.toContainText("with Mali");
  expect((await saves(page)).map((save) => [save.start, save.people[0].staffId])).toEqual([[at(10), MALI]]);
  // An empty place under a finger stays too.
  const tile = place(page, "Ploy, 12:30 to 13:30, free");
  await tile.hover();
  await page.mouse.down();
  await somebodyBooks(page, PLOY, at(12.5));
  await page.waitForTimeout(150);
  await expect(tile).toBeVisible();
  await page.mouse.up();
  await expect(tile).toHaveCount(0);
  await expect(page.locator(`[data-ec-resource=${PLOY}] [data-empty-place]`).filter({ hasText: "13:45" })).toHaveCount(1);
});

test("other people's changes in the settings count at once, and a chosen place stays chosen", async ({ page }) => {
  await hold(page);
  await place(page, "Nok, 12:30 to 13:30, free").click();
  await page.evaluate(() => window.desk.spa((spa) => { spa.beds = { have: 1, whenFull: "never" }; }));
  await somebodyBooks(page, MALI, at(12.5));
  // One bed and nothing over it: the time is closed for everybody.
  await expect(said(page)).toHaveText(/^12:30 with Nok was just taken\. Now 1\d:\d\d with Nok\.$/);
  await expect(page.getByRole("button", { name: /^\w+, (11:[34]|12:|13:[0-3]).* free/ })).toHaveCount(0);
  await page.evaluate(() => window.desk.spa((spa) => { spa.beds = { have: 1, whenFull: "warn" }; }));
  await expect(place(page, "Ploy, 12:30 to 13:30, free. 2 beds needed, you have 1 (12:30 to 13:45).")).toBeVisible();
});

test("a double tap books once, and its second tap lands on nothing", async ({ page }) => {
  await hold(page);
  await main(page).dblclick();
  await expect(page.getByText("Walk-in is booked, 10:00 with Ploy")).toBeVisible();
  await page.waitForTimeout(400);
  expect(await saves(page)).toHaveLength(1);
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("while it is being saved nothing can be pressed twice, and a lost answer never books twice", async ({ page }) => {
  await hold(page);
  await page.evaluate(() => window.desk.holdSaves(true));
  await main(page).click();
  await expect(main(page)).toHaveText("Saving…");
  await main(page).click({ force: true });
  await main(page).click({ force: true });
  await expect(bar(page).getByRole("button", { name: "Close without booking" })).toBeDisabled();
  await expect(bar(page).getByRole("button", { name: "Later" })).toBeDisabled();
  expect(await saves(page)).toHaveLength(1);
  await page.evaluate(() => window.desk.holdSaves(false));
  await expect(page.getByText("Walk-in is booked, 10:00 with Ploy")).toBeVisible();

  await page.getByRole("button", { name: "New appointment" }).first().click();
  await expect(main(page)).toContainText("10:00 with Mali");
  await page.evaluate(() => window.desk.loseAnswers(true));
  await main(page).click();
  await expect(bar(page).getByRole("alert")).toHaveText("The connection dropped. Try again.");
  await page.evaluate(() => window.desk.loseAnswers(false));
  expect(await booked(page)).toBe(4);
  // It stands there by now, so the bar went on to the next place: the server knows this bar's key and books nobody twice.
  // That is over an hour away, so it asks who it is for first.
  await main(page).click();
  await page.getByRole("button", { name: /^Walk-in/ }).click();
  await main(page).click();
  await expect(bar(page).getByRole("alert")).toHaveText("This was saved already with other details. Look at the calendar, then start again.");
  const [, second, third] = await saves(page);
  expect(third.key).toBe(second.key);
  expect(await booked(page)).toBe(4);
});

test("closing with a guest in it says so and gives it back", async ({ page }) => {
  await hold(page);
  await choose(page, "maya", /^Maya Lin/);
  await place(page, "Mali, 12:30 to 13:30, free").click();
  await bar(page).getByRole("button", { name: "1 person" }).click();
  await page.getByRole("radio", { name: "2 people" }).click();
  await page.keyboard.press("Escape");
  await expect(main(page)).toContainText("Book 12:30 with Mali and Ploy");
  await bar(page).getByRole("button", { name: "Close without booking" }).click();
  await expect(page.getByText("Maya Lin isn’t booked.")).toBeVisible();
  await expect(page.locator("[data-empty-place]")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(main(page)).toContainText("Book 12:30 with Mali and Ploy");
  await expect(bar(page)).toContainText("Maya Lin");
  await main(page).click();
  await expect(page.getByText("Maya Lin and 1 more are booked, 12:30 with Mali and Ploy")).toBeVisible();
  expect(await saves(page)).toMatchObject([{ start: at(12.5), people: [{ staffId: MALI, guestName: "Maya Lin" }, { staffId: PLOY, guestName: "Maya Lin +1" }] }]);
});

test.describe("with a finger", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("everything in the bar is wide and high enough", async ({ page }) => {
    await hold(page, "phone", "&tabbar");
    await page.keyboard.press("Escape");
    const small = await bar(page).getByRole("button").evaluateAll((all) => all.flatMap((one) => {
      const { width, height } = one.getBoundingClientRect();
      return Math.min(width, height) < 43.5 ? [`${one.getAttribute("aria-label") ?? one.textContent} ${Math.round(width)}x${Math.round(height)}`] : [];
    }));
    expect(small).toEqual([]);
  });
});

test("another day keeps the time and the therapist, and tells how many more fit", async ({ page }) => {
  await hold(page);
  await place(page, "Nok, 12:30 to 13:30, free").click();
  const days = page.getByTestId("hand-days");
  await days.getByRole("button", { name: "Fri 13 Nov, 24 free" }).click();
  await expect(main(page)).toContainText("12:30 with Nok");
  await expect(said(page)).toHaveText("Nok has no massages that day.");
  await somebodyBooks(page, NOK, at(12.5, 2));
  await expect(days.getByRole("button", { name: "Sat 14 Nov, 23 free" })).toBeVisible();
  await days.getByRole("button", { name: "Sat 14 Nov, 23 free" }).click();
  await expect(said(page)).toHaveText(/^12:30 doesn’t fit\. Nearest: 1\d:\d\d with Nok\.$/);
  await days.getByRole("button", { name: "Seven days later" }).click();
  await expect(days.getByRole("button", { name: /^Sat 21 Nov/ })).toHaveAttribute("aria-pressed", "true");
  await expect(main(page)).toContainText("with Nok");
  // Seven days before today there is nothing to book: it stops at today.
  await days.getByRole("button", { name: "Seven days earlier" }).click();
  await days.getByRole("button", { name: "Seven days earlier" }).click();
  await expect(days.getByRole("button", { name: /^Thu 12 Nov/ })).toHaveAttribute("aria-pressed", "true");
});

test("a full day offers the next one with a place", async ({ page }) => {
  await hold(page);
  await page.evaluate((from) => window.desk.spa((spa) => { spa.breaks.push(...spa.staff.map((one) => ({ staffId: one._id, start: from - 3_600_000, end: from + 11 * 3_600_000 }))); }), at(10));
  await expect(page.getByTestId("hand-days").getByRole("button", { name: "Thu 12 Nov, full" })).toBeVisible();
  await expect(said(page)).toHaveText(/^10:00 with Ploy was just taken\./);
  await expect(main(page)).toHaveText(/See Fri 13 Nov/);
  await main(page).click();
  await expect(main(page)).toContainText(/09:00 with \w+/);
});

test("the massage, its length and add-ons change the places, and what they cost", async ({ page }) => {
  await hold(page);
  await bar(page).getByRole("button", { name: "Add-ons" }).click();
  await page.getByRole("checkbox", { name: /Herbal compress/ }).check();
  await expect(main(page)).toContainText("฿1,600");
  await expect(held(page)).toContainText("10:00–11:30");
  await page.keyboard.press("Escape");
  await bar(page).getByRole("button", { name: "Massage: Thai massage 60" }).click();
  await page.getByRole("button", { name: /^Hot stone 60/ }).click();
  // Hot stone has no herbal compress, and Ploy doesn't do it.
  await expect(main(page)).toContainText("10:00 with Dao · ฿1,500");
  await bar(page).getByRole("button", { name: "Therapist: Anyone" }).click();
  const therapists = page.getByRole("dialog", { name: "Therapist" });
  await expect(therapists.getByRole("button", { name: /^Ploy/ })).toBeDisabled();
  await therapists.getByRole("button", { name: /^Mali/ }).click();
  await expect(main(page)).toContainText("10:00 with Mali");
  await expect(page.locator(`[data-ec-resource=fxstaff000004] [data-empty-place]`)).toHaveCount(0);
  await bar(page).getByRole("button", { name: "When: Any time" }).click();
  await page.getByRole("button", { name: "After 17:00" }).click();
  await expect(main(page)).toContainText("17:15 with Mali");
  await expect(page.locator("[data-empty-place]", { hasText: "11:" })).toHaveCount(0);
});

test.describe("with a finger", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("a short massage draws the day higher, so no place lies over another", async ({ page }) => {
    await open(page, "phone", "&tabbar");
    await page.evaluate((id) => window.desk.spa((spa) => { Object.assign(spa.services.find((one) => one._id === id)!, { durationMin: 30, bufferMin: 0 }); }), THAI);
    await page.getByRole("button", { name: "New appointment" }).first().click();
    await expect(place(page, "Mali, 10:00 to 10:30, free")).toBeVisible();
    const boxes = await page.locator(`[data-ec-resource=${MALI}] [data-empty-place]`).evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map(({ top, bottom }) => [top, bottom]).sort((a, b) => a[0] - b[0]));
    expect(boxes.length).toBeGreaterThan(5);
    for (const [i, [top, bottom]] of boxes.entries()) {
      expect(bottom - top).toBeGreaterThanOrEqual(43.5);
      if (i) expect(top).toBeGreaterThanOrEqual(boxes[i - 1][1] - 1);
    }
  });

  test("on a phone the bar stands on the tab bar, everybody's places are in sight and nothing is too small", async ({ page }) => {
    await hold(page, "phone", "&tabbar");
    const measured = await page.evaluate(() => {
      const box = (el: Element) => el.getBoundingClientRect();
      const bar = document.querySelector("[data-testid=in-hand]")!, tabs = [...document.querySelectorAll("nav")].map(box).filter((nav) => nav.height > 0 && nav.bottom >= innerHeight - 1)[0];
      const small = [...bar.querySelectorAll("button"), ...document.querySelectorAll("[data-empty-place], [data-testid=hand-days] button")].filter((el) => el.checkVisibility() && box(el).height < 43.5).map((el) => `${el.getAttribute("aria-label") ?? el.textContent} ${Math.round(box(el).height)}`);
      const columns = [...document.querySelectorAll("[data-slot=event-calendar-day-column][data-ec-resource]")].map((el) => Math.round(box(el).right));
      return { barBottom: Math.round(box(bar).bottom), tabsTop: Math.round(tabs.top), small, columns, width: innerWidth, page: document.documentElement.scrollWidth };
    });
    expect(measured.barBottom).toBe(measured.tabsTop);
    expect(measured.small).toEqual([]);
    expect(measured.columns).toHaveLength(4);
    expect(Math.max(...measured.columns)).toBeLessThanOrEqual(measured.width);
    expect(measured.page).toBe(measured.width);
    // Nothing of the held place is behind the bar.
    const [block, top] = await Promise.all([held(page).boundingBox(), bar(page).evaluate((el) => el.getBoundingClientRect().top)]);
    expect(block!.y + block!.height).toBeLessThanOrEqual(top);
  });
});

test("the form with every field opens over the bar with what is held, and closing it keeps the bar", async ({ page }) => {
  await hold(page);
  await choose(page, "maya", /^Maya Lin/);
  await bar(page).getByRole("button", { name: "Massage: Thai massage 60" }).click();
  await page.getByRole("button", { name: /^Hot stone 60/ }).click();
  const openForm = async () => {
    await bar(page).getByRole("button", { name: "How it’s paid, pressure and note" }).click();
    await page.getByRole("button", { name: "Another start time, or work already done…" }).click();
  };
  await openForm();
  const form = page.getByRole("dialog", { name: "New appointment" });
  await expect(form.getByText(/^Maya Lin · Garden Villa/)).toBeVisible();
  await expect(form.getByRole("button", { name: /^Hot stone 60/ })).toHaveAttribute("aria-pressed", "true");
  // Nothing was typed in it, so it asks nothing.
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
  await expect(main(page)).toContainText("Book 10:00 with Dao");
  await openForm();
  await form.getByRole("button", { name: /^Book Hot stone 60/ }).click();
  await expect(bar(page)).toHaveCount(0);
  expect((await page.evaluate(() => window.desk.calls())).find((call) => call.name === "createAppointment")?.args).toMatchObject({ guestName: "Maya Lin", serviceId: "fxsvc000005", bookingId: expect.stringContaining("fx") });
});

test("the form with every field takes over all that was said in the bar, as long as it is the same guest", async ({ page }) => {
  const created = async () => (await page.evaluate(() => window.desk.calls())).filter((call) => call.name === "createAppointment").map((call) => call.args as Record<string, unknown>);
  const openForm = async () => {
    await hold(page, "ipad", "&pressure");
    await choose(page, "ruth", /^Ruth Sample/);
    await bar(page).getByRole("button", { name: /^How it’s paid/ }).click();
    await page.getByRole("button", { name: /^Uses 1 session/ }).click();
    await page.getByRole("radio", { name: "Firm" }).click();
    await page.getByRole("textbox", { name: "Note for the therapist" }).fill("Left knee, no pressure there");
    await page.getByRole("button", { name: "Another start time, or work already done…" }).click();
    return page.getByRole("dialog", { name: "New appointment" });
  };
  const form = await openForm(), paid = form.getByRole("combobox", { name: "How it’s paid" });
  await expect(paid).toHaveText("Uses 1 session");
  await expect(form.getByText("Pressure: Firm")).toBeVisible();
  await expect(form.getByRole("textbox", { name: "Note for the therapist" })).toHaveValue("Left knee, no pressure there");
  await expect(form.getByText("Leave phone and email empty to use the ones we have for Ruth Sample.")).toBeVisible();
  await expect(form.getByRole("combobox", { name: "Language" })).toHaveText("Their own, else English");
  await page.evaluate(() => window.desk.spa((spa) => { spa.rules.fxcust000002 = "gentle"; }));
  await form.getByRole("button", { name: /^Book Thai massage 60/ }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByText("Ruth Sample is booked. Gentle pressure only for this customer.")).toBeVisible();
  expect(await created()).toMatchObject([{ guestName: "Ruth Sample", customerId: "fxcust000002", found: true, payPlan: "package", pressure: "Firm", notes: "Left knee, no pressure there" }]);
  // Another name is another person: no profile, no session of theirs.
  const other = await openForm();
  await other.getByRole("textbox", { name: "Guest name (optional)" }).fill("Ruth Friend");
  await expect(other.getByRole("combobox", { name: "How it’s paid" })).toHaveText("Not said yet");
  await expect(other.getByText(/^Leave phone and email empty/)).toHaveCount(0);
  await other.getByRole("button", { name: /^Book Thai massage 60/ }).click();
  await expect.poll(created).toHaveLength(1);
  const [args] = await created();
  expect(args).toMatchObject({ guestName: "Ruth Friend", notes: "Left knee, no pressure there" });
  for (const theirs of ["customerId", "found", "payPlan"]) expect(args).not.toHaveProperty(theirs);
});

test("beds in use stand beside the hours only once their number is set, amber where it is over", async ({ page }) => {
  const beds = page.locator("[data-beds]");
  await open(page, "ipad");
  await expect(page.locator("[data-slot=event-calendar-event]", { hasText: "Anna Schmidt" })).toBeVisible();
  await expect(beds).toHaveCount(0);
  await open(page, "ipad", "&beds=1");
  // Ken 9:50 to 11:05, Anna 16:00 to 17:15.
  await expect(beds).toHaveText(["1/11 of 1 bed in use", "1/11 of 1 bed in use", "1/11 of 1 bed in use", "1/11 of 1 bed in use", "1/11 of 1 bed in use"]);
  const amber = () => beds.evaluateAll((all) => all.filter((one) => one.className.includes("amber")).length);
  expect(await amber()).toBe(0);
  await somebodyBooks(page, PLOY, at(16));
  await expect(beds.filter({ hasText: "2 of 1 bed in use" })).toHaveCount(2);
  expect(await amber()).toBe(2);
});

for (const size of ["ipad", "phone"] as const) {
  test(`a break is put in an empty place, that day only, and Undo takes it out (${size})`, async ({ page }) => {
    const rest = page.getByTestId("break-hand"), add = page.getByTestId("break-hand-main"), shown = page.locator("[data-slot=event-calendar-event]", { hasText: "Break" });
    await hold(page, size, "&tabbar");
    await choose(page, "maya", /^Maya Lin/);
    await bar(page).getByRole("button", { name: "How it’s paid, pressure and note" }).click();
    await page.getByRole("button", { name: "Add a break instead" }).click();
    // It starts where the booking was, and what was chosen for the booking can be had back.
    await expect(add).toContainText("Add break 10:00");
    await expect(add).toContainText("Ploy");
    await expect(page.getByText("Maya Lin isn’t booked.")).toBeVisible();
    await expect(page.locator("[data-held-place]")).toContainText("Break");
    // Everybody can have one, also who doesn't do this massage.
    await rest.getByRole("button", { name: "Length: 30 min" }).click();
    await page.getByRole("button", { name: "45 min" }).click();
    // Each free stretch is one place, and the press says when.
    await expect(place(page, "Dao, 10:00 to 20:00, free")).toBeVisible();
    await tap(page, DAO, 13);
    await expect(add).toContainText("Add break 13:00");
    await add.click();
    await expect(page.getByText("Dao has a break, 13:00 to 13:45")).toBeVisible();
    await expect(rest).toHaveCount(0);
    await expect(shown).toHaveCount(1);
    expect(await page.evaluate(() => window.desk.calls().filter((call) => call.name === "addBreak").map((call) => call.args))).toEqual([{ staffId: DAO, start: at(13), minutes: 45 }]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(shown).toHaveCount(0);
  });
}

test("a bar that didn't arrive says so, the calendar stays, and Try again fetches it", async ({ page }) => {
  let blocked = true;
  // Its name in the source, and once it is built.
  await page.route(/in-hand\/chunk|\/assets\/chunk-/, (route) => blocked ? route.abort() : route.continue());
  await open(page, "phone", "&tabbar");
  await page.getByRole("button", { name: "New appointment" }).first().click();
  const failed = page.getByRole("alert").filter({ hasText: "Couldn’t load this. Check your connection." });
  await expect(failed).toBeVisible();
  // The day is still there, and it can be put away.
  await expect(page.locator("[data-slot=event-calendar-event]", { hasText: "Ken Tanaka" }).first()).toBeVisible();
  await failed.getByRole("button", { name: "Close" }).click();
  await expect(failed).toHaveCount(0);
  await page.locator("[data-slot=event-calendar-event]", { hasText: "Ken Tanaka" }).first().click();
  await expect(failed).toBeVisible();
  blocked = false;
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("open-booking")).toContainText("Ken Tanaka");
  await page.getByTestId("open-booking").getByRole("button", { name: "Move" }).click();
  await expect(page.locator("[data-empty-place]").first()).toBeVisible();
});

test("with the keyboard: N, a name, and Enter to the end", async ({ page }) => {
  await open(page, "ipad");
  await page.keyboard.press("n");
  await expect(main(page)).toContainText("10:00 with Ploy");
  await expect(search(page)).toBeFocused();
  await page.keyboard.type("Leo Nan");
  // Enter goes to what was found, and only the next one takes it: a name typed fast never books somebody else.
  const add = page.getByRole("button", { name: "Add “Leo Nan” as a new guest" });
  await expect(add).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(add).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Phone (optional)" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(main(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Leo Nan is booked, 10:00 with Ploy")).toBeVisible();
  expect(await saves(page)).toMatchObject([{ people: [{ guestName: "Leo Nan" }] }]);
});

for (const size of ["ipad", "phone"] as const) {
  test(`a guest staying here, at a later time: four taps, linked to the stay (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar");
    const t = new Taps(page);
    await t.tap(page.getByRole("button", { name: "New appointment" }).first(), "New");
    await t.tap(guests(page).getByRole("button", { name: /^Maya Lin/ }), "Maya Lin");
    await t.tap(place(page, "Mali, 12:30 to 13:30, free"), "12:30 with Mali");
    await t.tap(main(page), "Book");
    await expect(page.getByText("Maya Lin is booked, 12:30 with Mali")).toBeVisible();
    expect(t.summary()).toMatchObject({ taps: 4, typed: 0, scrolls: 0 });
    expect(await saves(page)).toMatchObject([{ start: at(12.5), people: [{ staffId: MALI, guestName: "Maya Lin", bookingId: expect.stringContaining("fx") }] }]);
  });

  test(`two people together: five taps (${size})`, async ({ page }) => {
    await open(page, size, "&tabbar");
    const t = new Taps(page);
    await t.tap(page.getByRole("button", { name: "New appointment" }).first(), "New");
    await t.tap(guests(page).getByRole("button", { name: /^Maya Lin/ }), "Maya Lin");
    await t.tap(bar(page).getByRole("button", { name: "People: 1 person" }), "People");
    await t.tap(page.getByRole("radio", { name: "2 people" }), "2");
    await page.keyboard.press("Escape");
    await t.tap(main(page), "Book");
    await expect(page.getByText("Maya Lin and 1 more are booked, 10:00 with Mali and Ploy")).toBeVisible();
    expect(t.summary().taps).toBeLessThanOrEqual(5);
  });
}

test("guests staying here come first, then those who came before, found by name, villa or phone", async ({ page }) => {
  await hold(page);
  await expect(guests(page).getByText("Staying here")).toBeVisible();
  await expect(guests(page).getByText("Been before")).toHaveCount(0);
  await search(page).fill("ma");
  const found = guests(page).getByRole("button");
  await expect(found).toHaveText([/^Walk-in/, /^Maya LinGarden Villa/, /^Mayumi SatoPhone ending 4821 · Aroma oil massage 90, Nok, 13 Oct/, /^Add “ma” as a new guest/]);
  await search(page).fill("garden");
  await expect(found).toHaveText([/^Walk-in/, /^Maya Lin/, /^Add/]);
  await search(page).fill("4821");
  await expect(found).toHaveText([/^Walk-in/, /^Mayumi Sato/, /^Add/]);
  // On a day after the stay nobody from it is offered.
  await page.getByTestId("hand-days").getByRole("button", { name: /^Fri 13 Nov/ }).click();
  await expect(bar(page)).toBeVisible();
});

test("what is typed to find somebody is kept, and is the start of a new guest", async ({ page }) => {
  await hold(page);
  await search(page).fill("Noa B");
  await page.keyboard.press("Escape");
  await bar(page).getByRole("button", { name: /^Guest/ }).click();
  await expect(search(page)).toHaveValue("Noa B");
  await page.keyboard.press("Escape");
  // Closed by mistake: the half-typed name comes back with the rest.
  await bar(page).getByRole("button", { name: "Close without booking" }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await bar(page).getByRole("button", { name: /^Guest/ }).click();
  await expect(search(page)).toHaveValue("Noa B");
  await page.getByRole("button", { name: "Add “Noa B” as a new guest" }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Noa B");
  await page.getByRole("textbox", { name: "Phone (optional)" }).fill("+66 80 000 0000");
  await page.getByRole("textbox", { name: "Email (optional)" }).fill("noa@example.com");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(bar(page).getByRole("button", { name: /^Guest/ })).toContainText("+66 80 000 0000");
  await main(page).click();
  await expect(page.getByText("Noa B is booked, 10:00 with Ploy")).toBeVisible();
  expect(await saves(page)).toMatchObject([{ people: [{ guestName: "Noa B", guestPhone: "+66 80 000 0000", guestEmail: "noa@example.com" }] }]);
});

test("a name that is typed and not chosen isn't thrown away: the main button asks for the guest", async ({ page }) => {
  await hold(page);
  await expect(main(page)).toContainText("Book walk-in");
  await search(page).fill("Noa B");
  await expect(main(page)).toContainText("Choose guest");
  await expect(main(page)).toContainText("You typed “Noa B”");
  await page.keyboard.press("Escape");
  await main(page).click();
  await expect(search(page)).toHaveValue("Noa B");
  expect(await saves(page)).toEqual([]);
  await search(page).fill("");
  await expect(main(page)).toContainText("Book walk-in");
  // The form has a field for it.
  await search(page).fill("Noa B");
  await page.keyboard.press("Escape");
  await bar(page).getByRole("button", { name: /^How it’s paid/ }).click();
  await page.getByRole("button", { name: "Another start time, or work already done…" }).click();
  await expect(page.getByRole("textbox", { name: "Guest name (optional)" })).toHaveValue("Noa B");
});

test("as last time takes the massage and the therapist, and a session can be used", async ({ page }) => {
  await hold(page, "ipad", "&pressure");
  await choose(page, "ruth", /^Ruth Sample/);
  await expect(bar(page).getByRole("button", { name: /^Guest/ })).toContainText("3 sessions left");
  await bar(page).getByRole("button", { name: "As last time: Thai massage 60 with Mali" }).click();
  await expect(main(page)).toContainText("Book 10:00 with Mali");
  await expect(bar(page).getByRole("button", { name: /^As last time/ })).toHaveCount(0);
  await bar(page).getByRole("button", { name: /^How it’s paid/ }).click();
  await expect(page.getByRole("button", { name: /^On the villa bill/ })).toHaveCount(0);
  await page.getByRole("button", { name: /^Uses 1 session/ }).click();
  await page.getByRole("radio", { name: "Firm" }).click();
  await page.getByRole("textbox", { name: "Note for the therapist" }).fill("Left knee");
  await page.keyboard.press("Escape");
  await expect(main(page)).toContainText("Uses 1 session");
  await expect(bar(page).getByRole("button", { name: /^How it’s paid/ })).toContainText("Firm, Note");
  await main(page).click();
  await expect(page.getByText("Ruth Sample is booked, 10:00 with Mali")).toBeVisible();
  expect(await saves(page)).toMatchObject([{ people: [{ staffId: MALI, customerId: "fxcust000002", payPlan: "package", pressure: "Firm", notes: "Left knee" }] }]);
});

test("pressure is only offered where the massage asks for it", async ({ page }) => {
  await hold(page);
  await page.keyboard.press("Escape");
  await bar(page).getByRole("button", { name: /^How it’s paid/ }).click();
  await expect(page.getByRole("textbox", { name: "Note for the therapist" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Firm" })).toHaveCount(0);
});

test("a stay is only linked on its own days, and the bar says so", async ({ page }) => {
  await hold(page);
  await choose(page, "maya", /^Maya Lin/);
  await bar(page).getByRole("button", { name: /^How it’s paid/ }).click();
  await page.getByRole("button", { name: /^On the villa bill/ }).click();
  await page.keyboard.press("Escape");
  await expect(main(page)).toContainText("On the villa bill");
  await page.getByTestId("hand-days").getByRole("button", { name: "Seven days later" }).click();
  await expect(said(page)).toContainText("Maya isn’t staying here that day, so this isn’t linked to Garden Villa.");
  await expect(main(page)).not.toContainText("On the villa bill");
  await main(page).click();
  await expect(page.getByText(/^Maya Lin is booked, Thu 19 Nov/)).toBeVisible();
  const [{ people: [person] }] = await saves(page);
  expect(person).not.toHaveProperty("bookingId");
  expect(person).not.toHaveProperty("payPlan");
});

test("a doctor's rule for this guest waits on screen until it is read", async ({ page }) => {
  await hold(page);
  await page.evaluate(() => window.desk.spa((spa) => { spa.rules.fxcust000001 = "hold"; }));
  await choose(page, "mayumi", /^Mayumi Sato/);
  await main(page).click();
  const message = page.getByText(/^Mayumi Sato is booked, 10:00 with Ploy\. Ask the doctor before treatment\./);
  await expect(message).toBeVisible();
  await page.waitForTimeout(7_000);
  await expect(message).toBeVisible();
});
