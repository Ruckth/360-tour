import { expect, test, type Page } from "@playwright/test";
import { DESK_NOW, DESK_VIEWPORTS, Taps, openDesk } from "./helpers/desk-taps";

/*
 * A booking in the hand on Staff bookings: the bar, the empty places for it, saving and Undo. The desk fixture's
 * places and saves run the real rules (spa-desk-backend.ts); "today" is Thursday 12 Nov 2026, 10:00 in Bangkok.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

const HOUR = 3_600_000, at = (hours: number, day = 0) => DESK_NOW.getTime() + (hours - 10 + day * 24) * HOUR;
const [NOK, PLOY, MALI, DAO] = ["fxstaff000001", "fxstaff000002", "fxstaff000003", "fxstaff000004"], THAI = "fxsvc000001";
const bar = (page: Page) => page.getByTestId("in-hand"), main = (page: Page) => page.getByTestId("in-hand-main");
const said = (page: Page) => bar(page).getByRole("status");
const place = (page: Page, name: string) => page.locator("[data-empty-place]").and(page.getByRole("button", { name }));
const held = (page: Page) => page.locator("[data-held-place]");
const saves = (page: Page, name = "bookTogether") => page.evaluate((name) => window.desk.calls().filter((call) => call.name === name).map((call) => call.args as { key: string; start: number; people: { staffId: string; guestName: string; serviceId: string }[] }), name);
const booked = (page: Page) => page.evaluate(() => window.desk.appointments().filter((one) => one.status === "booked").length);
const DAY_VIEW = `view=staff&addOns&prefs=${encodeURIComponent(JSON.stringify({ staff: { calendar: "staff", view: "resource", updatedAt: 1 } }))}`;

async function open(page: Page, size: keyof typeof DESK_VIEWPORTS, query = "") {
  await page.setViewportSize(DESK_VIEWPORTS[size]);
  await openDesk(page, `?${DAY_VIEW}${query}`);
}
async function hold(page: Page, size: keyof typeof DESK_VIEWPORTS = "ipad", query = "") {
  await open(page, size, query);
  await page.getByRole("button", { name: "New appointment" }).first().click();
  await expect(main(page)).toContainText("10:00 with Ploy");
}
const search = (page: Page) => page.getByRole("searchbox", { name: "Name, phone or villa" });
const guests = (page: Page) => page.getByRole("dialog", { name: "Guest" });
async function choose(page: Page, words: string, name: RegExp) {
  await search(page).fill(words);
  await guests(page).getByRole("button", { name }).click();
}
/** Presses a therapist's column at this time, after bringing it into sight. */
async function tap(page: Page, staffId: string, hour: number) {
  const column = page.locator(`[data-slot=event-calendar-day-column][data-ec-resource=${staffId}]`);
  const y = await column.evaluate((el, hour) => {
    const [from, to] = [Number(el.dataset.ecBoundsStart), Number(el.dataset.ecBoundsEnd)], offset = ((hour * 60 - from) / (to - from)) * el.getBoundingClientRect().height;
    const scroller = el.closest("[data-slot=scroll-area-viewport]")!;
    scroller.scrollTop += el.getBoundingClientRect().top + offset - scroller.getBoundingClientRect().top - scroller.clientHeight / 2;
    return el.getBoundingClientRect().top + offset;
  }, hour);
  const box = (await column.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, y + 4);
}
/** Somebody at another desk books this. */
const somebodyBooks = (page: Page, staffId: string, start: number) =>
  page.evaluate(({ staffId, start, serviceId }) => window.desk.spa((spa) => { spa.add({ staffId: staffId as never, serviceId: serviceId as never, start, guestName: "Other Desk", guestPhone: "" }); }), { staffId, start, serviceId: THAI });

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

  test("on a phone the bar stands on the tab bar, everybody's places are in sight and nothing is too small", async ({ page }) => {
    await hold(page, "phone", "&tabbar");
    const measured = await page.evaluate(() => {
      const box = (el: Element) => el.getBoundingClientRect();
      const bar = document.querySelector("[data-testid=in-hand]")!, tabs = [...document.querySelectorAll("nav")].map(box).filter((nav) => nav.height > 0 && nav.bottom >= innerHeight - 1)[0];
      const small = [...bar.querySelectorAll("button"), ...document.querySelectorAll("[data-empty-place], [data-testid=hand-days] button")].filter((el) => box(el).height < 43.5).map((el) => `${el.getAttribute("aria-label") ?? el.textContent} ${Math.round(box(el).height)}`);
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
