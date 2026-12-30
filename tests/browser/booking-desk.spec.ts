import { expect, test, type Locator, type Page } from "@playwright/test";
import { census } from "./helpers/screen-census";
import { expectAtMostSentences } from "./helpers/sentence-budget";
import { DESK_NOW, DESK_VIEWPORTS, Taps, openDesk } from "./helpers/desk-taps";

/*
 * P5 bookings and the round-2 desk pass: the desk journeys, counted on the desk fixture
 * (booking-desk-fixture.tsx) at iPad landscape and phone size. Targets are from
 * the regression assertions below and docs/guides/admin-ux.md; counts are taps from the page where
 * the work happens. The fixture's "today" is Thursday 12 Nov 2026, 10:00 in Bangkok.
 */
test.use({ timezoneId: "Asia/Bangkok" });

const calls = (page: Page) => page.evaluate(() => window.desk.calls());
const chip = (page: Page, guest: string) => page.locator("[data-slot=event-calendar-event]", { hasText: guest }).first();
const popover = (page: Page, guest: string) => page.getByRole("dialog", { name: `Booking for ${guest}` });
/** The hotel calendar with Month saved as this person's view (phones otherwise open the list). */
async function openDeskWithMonthView(page: Page, extra = "") {
  await openDesk(page, `?prefs=${encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view: "month", updatedAt: 1 } }))}${extra}`);
}
/** Visible controls (buttons, fields, comboboxes…) inside `scope`, counted like the click audit. */
const controls = async (page: Page, scope: Locator) => {
  await scope.evaluate((el) => el.setAttribute("data-census", "1"));
  const counted = await census(page, "[data-census]");
  await scope.evaluate((el) => el.removeAttribute("data-census"));
  return counted.controlsOnPage;
};
/** Whether `target` is fully inside the viewport and not clipped by a scroller, so no scroll is needed. */
const inView = (target: Locator) =>
  target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) return false;
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      if (!/(auto|scroll)/.test(getComputedStyle(node).overflowY)) continue;
      const p = node.getBoundingClientRect();
      if (r.bottom > p.bottom + 1 || r.top < p.top - 1) return false;
    }
    return true;
  });

test("opens a stay on the first click within the drag suppression window", async ({ page }) => {
  await page.setViewportSize(DESK_VIEWPORTS.phone);
  await openDesk(page);
  await page.evaluate(() => {
    // Simulate an early click without requiring the fixture to render within 250 ms.
    performance.now = () => 100;
  });
  await chip(page, "Anna Schmidt").click();
  await expect(page.getByRole("dialog", { name: "Anna Schmidt", exact: true })).toBeVisible();
});

for (const view of ["hotel", "staff"]) {
  test(`the ${view} calendar runs edge to edge on a phone`, async ({ page }) => {
    await page.setViewportSize(DESK_VIEWPORTS.phone);
    await openDesk(page, `?view=${view}`);
    const bar = (await page.getByTestId("calendar-toolbar").boundingBox())!;
    expect([bar.x, bar.width]).toEqual([0, DESK_VIEWPORTS.phone.width]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(DESK_VIEWPORTS.phone.width);
  });
}

for (const width of [360, 390, 430]) {
  test(`hotel agenda opens stay details in one tap and restores focus at ${width}px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true, timezoneId: "Asia/Bangkok" });
    try {
      const page = await context.newPage();
      await openDesk(page);
      const toolbar = page.getByTestId("calendar-toolbar");
      expect((await toolbar.boundingBox())?.height ?? Infinity).toBeLessThanOrEqual(60);
      const row = chip(page, "Anna Schmidt");
      await expect(row).toBeVisible();
      expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await row.tap();
      const details = page.getByRole("dialog", { name: "Anna Schmidt", exact: true });
      await expect(details.getByRole("region", { name: "Balance due" })).toBeVisible();
      await expect(details.getByRole("button", { name: "Book spa", exact: true })).toBeVisible();
      await expect(popover(page, "Anna Schmidt")).toHaveCount(0);
      await details.getByRole("button", { name: "Close", exact: true }).tap();
      await expect(row).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    } finally {
      await context.close();
    }
  });
}

test("replaces a pending villa calendar response when the filter changes", async ({ page }) => {
  await page.setViewportSize(DESK_VIEWPORTS.ipad);
  await page.addInitScript(() => localStorage.setItem("admin.hotel.villa", "removed-villa"));
  await openDesk(page, "?holdVilla=fxvilla000001");
  const picker = page.getByRole("button", { name: /^Villa:/ });
  await expect(picker).toContainText("All villas");
  await expect(chip(page, "Anna Schmidt")).toBeVisible();
  await expect(chip(page, "Maya Lin")).toBeVisible();

  await picker.click();
  await page.getByRole("option", { name: /Lagoon Pool Villa/ }).click();
  await expect(page.getByRole("status", { name: "Loading bookings" })).toBeVisible();
  await expect(chip(page, "Maya Lin")).toHaveCount(0);
  await picker.click();
  await page.getByRole("option", { name: /Garden Villa/ }).click();
  await expect(chip(page, "Maya Lin")).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new Event("fixture-release-villa")));
  await expect(chip(page, "Maya Lin")).toBeVisible();
  await expect(chip(page, "Anna Schmidt")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Today" }).getByRole("button", { name: /Arriving/ })).toContainText("2");
});

test("books spa from a searched stay after resolving unsaved notes", async ({ page }) => {
  await page.setViewportSize(DESK_VIEWPORTS.ipad);
  await openDesk(page);
  const search = page.getByRole("searchbox", { name: "Search bookings" });
  await search.click();
  await search.fill("CONF-2026-MAYA");
  await page.getByRole("button", { name: /Maya Lin.*CONF-2026-MAYA/ }).click();
  const stay = page.getByRole("dialog", { name: "Maya Lin" });
  const notes = stay.getByLabel("Notes (staff only)");
  const bookSpa = stay.getByRole("button", { name: "Book spa" });
  const guard = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
  const appointment = page.getByRole("dialog", { name: "Book spa" });
  await notes.fill("Keep this draft if I stay on this screen.");
  await bookSpa.click();
  await guard.getByRole("button", { name: "Keep editing" }).click();
  await expect(notes).toHaveValue("Keep this draft if I stay on this screen.");
  await expect(appointment).toHaveCount(0);
  await bookSpa.click();
  await guard.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(stay).toHaveCount(0);
  await expect(appointment).toContainText("On Maya Lin’s stay · Garden Villa");
  await appointment.getByRole("button", { name: /^Hot stone 60/ }).click();
  await appointment.getByRole("button", { name: "15:00", exact: true }).click();
  await appointment.getByRole("button", { name: "Book Hot stone 60 · 15:00" }).click();
  await expect(page.getByTestId("toast")).toContainText("Maya Lin: spa booked");
  expect((await calls(page)).find((call) => call.name === "createAppointment")?.args)
    .toMatchObject({ bookingId: "fxbkg000003", guestName: "Maya Lin", guestPhone: "+66 81 234 5678" });
});

for (const [size, viewport] of Object.entries(DESK_VIEWPORTS)) {
  test.describe(size, () => {
    test.use({ viewport });

    test("staff calendar keeps a search visible and restores the schedule in one click", async ({ page }) => {
      await openDesk(page, "?view=staff");
      if (size !== "phone") await page.getByRole("radio", { name: "List" }).click();
      const search = page.getByRole("searchbox", { name: "Search appointments" });
      const ken = chip(page, "Ken Tanaka");
      const anna = chip(page, "Anna Schmidt");
      await expect(anna).toBeVisible();
      await search.fill("Ken");
      await search.press("Tab");
      await expect(search).toHaveValue("Ken");
      await expect(ken).toBeVisible();
      await expect(anna).toHaveCount(0);
      await search.fill("Absent guest");
      const noMatches = page.getByRole("status").filter({ hasText: "No matching appointments in" });
      await expect(noMatches).toBeVisible();
      await expect(page.getByText("No appointments.", { exact: true })).toBeHidden();
      for (const view of ["Day", "Week", "List"]) {
        if (size === "phone") {
          await page.getByRole("combobox", { name: "Calendar view" }).click();
          await page.getByRole("option", { name: view, exact: true }).click();
        } else {
          await page.getByRole("radio", { name: view, exact: true }).click();
        }
        await expect(noMatches).toBeVisible();
      }
      await page.getByRole("button", { name: "Clear search" }).click();
      await expect(search).toBeFocused();
      await expect(search).toHaveValue("");
      await expect(noMatches).toHaveCount(0);
      await expect(ken).toBeVisible();
      await expect(anna).toBeVisible();
    });

    test("stay popover: Take payment · Book spa · Details, the rest in ⋯", async ({ page }) => {
      await openDeskWithMonthView(page);
      await chip(page, "Anna Schmidt").click();
      const pop = popover(page, "Anna Schmidt");
      await expect(pop.getByRole("button")).toHaveText(["Take payment ฿27,500", "Book spa", "Details", ""]);
      await pop.getByRole("button", { name: "More stay actions" }).click();
      await expect(page.getByRole("menu", { name: "More stay actions" }).getByRole("menuitem")).toHaveText(["Record payment…", "Copy reference"]);
      // Anna is in the villa: she can leave early, never be cancelled. A guest still to come can.
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await chip(page, "Maya Lin").click();
      await popover(page, "Maya Lin").getByRole("button", { name: "More stay actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Cancel stay" })).toBeVisible();
    });

    test("the keyboard is back on the stay when its card closes, and when Book spa, Details or a payment opened from it does", async ({ page }) => {
      await openDeskWithMonthView(page);
      const stay = chip(page, "Maya Lin");
      const card = popover(page, "Maya Lin");
      const back = async (opened: Locator) => {
        await expect(opened).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(opened).toHaveCount(0);
        await expect(stay).toBeFocused();
      };
      await stay.focus();
      await page.keyboard.press("Enter");
      await back(card);
      for (const name of ["Book spa", "Details"]) {
        await page.keyboard.press("Enter");
        await card.getByRole("button", { name }).press("Enter");
        await back(page.getByRole("dialog", { name: name === "Book spa" ? "Book spa" : "Maya Lin", exact: true }));
      }
      await page.keyboard.press("Enter");
      await card.getByRole("button", { name: "More stay actions" }).press("Enter");
      await page.getByRole("menuitem", { name: "Record payment…" }).press("Enter");
      await back(page.getByRole("dialog", { name: "Record a payment taken elsewhere" }));
    });

    test("already paid from the calendar: 4 taps, its own dialog, same revision and one attempt key", async ({ page }) => {
      await openDeskWithMonthView(page);
      const t = new Taps(page);
      await t.tap(chip(page, "Maya Lin"), "Maya's stay");
      await t.tap(popover(page, "Maya Lin").getByRole("button", { name: "More stay actions" }), "⋯");
      await t.tap(page.getByRole("menuitem", { name: "Record payment…" }), "Record payment…");
      // The dialog opens on the calendar, not inside the stay sheet.
      const dialog = page.getByRole("dialog", { name: "Record a payment taken elsewhere" });
      await expect(dialog).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Maya Lin" })).toHaveCount(0);
      // One sentence; the date waits behind "Received now · Change", as at the till; ✕ closes it.
      await expectAtMostSentences(dialog, 1);
      await expect(dialog).not.toContainText("This does not charge the guest.");
      await expect(dialog).toContainText("Received now");
      await expect(dialog.getByLabel("Time (Bangkok)")).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toHaveCount(1);
      expect(await controls(page, dialog)).toBeLessThanOrEqual(9);
      await t.tap(page.getByRole("button", { name: "Record ฿8,500" }), "Record ฿8,500");
      await expect(page.getByTestId("toast")).toContainText("Maya Lin: Payment recorded.");
      expect(t.summary()).toMatchObject({ taps: 4, typed: 0, scrolls: 0 });
      const [payment] = (await calls(page)).filter((call) => call.name === "recordPayment");
      expect(payment.args).toMatchObject({ bookingId: "fxbkg000003", expectedRevision: 1, expectedAmount: 850000, method: "cash" });
      expect((payment.args as { idempotencyKey: string }).idempotencyKey).toMatch(/^pay-/);
    });

    test("cancel a paid stay opens its own dialog, with Keep stay", async ({ page }) => {
      await openDeskWithMonthView(page);
      await chip(page, "Maya Lin").click();
      await popover(page, "Maya Lin").getByRole("button", { name: "More stay actions" }).click();
      await page.getByRole("menuitem", { name: "Cancel stay" }).click();
      const dialog = page.getByRole("dialog", { name: "Cancel this stay?" });
      await expect(dialog).toBeVisible();
      const keepPayment = dialog.getByRole("radio", { name: "Keep the payment" });
      await expect(keepPayment).toBeChecked();
      await expect(dialog.getByRole("radiogroup", { name: "What happens to the payment" })).toHaveAttribute("data-tone", "strong");
      await expect(dialog.getByRole("button", { name: "Keep stay" })).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel stay" }).click();
      await expect(dialog).toHaveCount(0);
      expect((await calls(page)).find((call) => call.name === "cancelStay")?.args).toMatchObject({ bookingId: "fxbkg000003", expectedRevision: 1 });
    });

    test("arrivals: 1 tap for the list, then 1 per guest", async ({ page }) => {
      await openDesk(page);
      const t = new Taps(page);
      const today = page.getByRole("region", { name: "Today" });
      await expect(today.getByRole("button", { name: /Arriving/ })).toContainText("2");
      await expect(today.getByRole("button", { name: /Leaving/ })).toContainText("1");
      await expect(today.getByRole("button", { name: /In house/ })).toContainText("2");
      await expect(today.getByRole("button", { name: /Balance due/ })).toContainText("฿47,000");
      await t.tap(today.getByRole("button", { name: /Arriving/ }), "Arriving");
      const list = today.getByRole("list", { name: "Arriving" });
      await expect(list.getByRole("button")).toHaveText([/Ken Tanaka.*฿11,000 due/, /Maya Lin.*฿8,500 due/]);
      await t.tap(list.getByRole("button", { name: /Ken Tanaka/ }), "Ken");
      await expect(popover(page, "Ken Tanaka")).toBeVisible();
      await page.keyboard.press("Escape");
      await t.tap(list.getByRole("button", { name: /Maya Lin/ }), "Maya");
      await expect(popover(page, "Maya Lin")).toBeVisible();
      expect(t.summary()).toMatchObject({ taps: 3, typed: 0, scrolls: 0 });
    });

    test("Today strip: one plain line of numbers, no boxes, nothing clipped", async ({ page }) => {
      await openDesk(page);
      const tiles = page.getByRole("region", { name: "Today" }).locator("button[aria-controls=today-list]");
      await expect(tiles).toHaveCount(4);
      const boxes = await tiles.evaluateAll((els) => els.map((el) => {
        const r = el.getBoundingClientRect();
        const clipped = [...el.querySelectorAll("span")].some((span) => span.scrollWidth > span.clientWidth + 1 || span.getBoundingClientRect().right > r.right + 1);
        return { top: Math.round(r.top), right: r.right, clipped };
      }));
      for (const box of boxes) {
        expect(box.right).toBeLessThanOrEqual(viewport.width);
        expect(box.clipped).toBe(false);
      }
      expect(new Set(boxes.map((b) => b.top)).size).toBe(1);
      const edges = await tiles.evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopWidth));
      expect(edges).toEqual(["0px", "0px", "0px", "0px"]);
    });

    test("hotel toolbar shares navigation; villa, search and cancelled tools stay reachable", async ({ page }) => {
      await openDesk(page);
      const toolbar = page.getByTestId("calendar-toolbar");
      const today = page.getByRole("region", { name: "Today" });
      await expect(today).not.toContainText("all villas");
      if (size === "phone") {
        await expect(page.locator('[data-slot="event-calendar-agenda-view"]')).toBeVisible();
        // Nothing on screen names the open view, so the date title does for a screen reader.
        await expect(toolbar.getByRole("button", { name: /, List view, go to date$/ })).toBeVisible();
        // One row, and only New booking looks like a button.
        expect((await toolbar.boundingBox())!.height).toBeLessThanOrEqual(60);
        const outlined = await toolbar.getByRole("button").evaluateAll((els) => els.filter((el) => {
          const { borderTopColor, borderTopWidth } = getComputedStyle(el);
          return borderTopWidth !== "0px" && !/, 0\)$|\/ 0\)$/.test(borderTopColor);
        }).map((el) => el.getAttribute("aria-label")));
        expect(outlined).toEqual([]);
        await toolbar.getByRole("button", { name: "Search bookings", exact: true }).click();
        await expect(page.getByRole("searchbox", { name: "Search bookings" })).toBeFocused();
        await page.keyboard.press("Escape");
      } else {
        await expect(toolbar.getByRole("button", { name: "Today", exact: true })).toBeVisible();
        await toolbar.getByRole("searchbox", { name: "Search bookings", exact: true }).click();
        await expect(toolbar.getByRole("searchbox", { name: "Search bookings" })).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(toolbar.getByRole("radio", { name: "Month", exact: true })).toHaveAttribute("data-state", "on");
      }
      await page.getByRole("button", { name: "More calendar tools" }).click();
      const menu = page.getByRole("menu", { name: "More calendar tools" });
      await expect(menu.getByRole("menuitemcheckbox", { name: "Show cancelled" })).toHaveAttribute("aria-checked", "false");
      await menu.getByRole("menuitemcheckbox", { name: "Show cancelled" }).click();
      await page.getByRole("button", { name: "More calendar tools" }).click();
      await expect(page.getByRole("menuitemcheckbox", { name: "Show cancelled" })).toHaveAttribute("aria-checked", "true");
      if (size === "phone") {
        await page.getByRole("menuitemcheckbox", { name: "Garden Villa" }).click();
        await expect(today).toContainText("Counts and balance due: all villas");
        await expect(chip(page, "Maya Lin")).toBeVisible();
        await expect(chip(page, "Anna Schmidt")).toHaveCount(0);
        await page.getByRole("button", { name: /Show all villas/ }).click();
        await expect(chip(page, "Anna Schmidt")).toBeVisible();
        await expect(today).not.toContainText("all villas");
      }
    });

    test("book spa for a staying guest: 5 taps, nothing typed, on the stay", async ({ page }) => {
      await openDeskWithMonthView(page);
      const t = new Taps(page);
      await t.tap(chip(page, "Maya Lin"), "Maya's stay");
      await t.tap(popover(page, "Maya Lin").getByRole("button", { name: "Book spa" }), "Book spa");
      const dialog = page.getByRole("dialog", { name: "Book spa" });
      await expect(dialog).toContainText("On Maya Lin’s stay · Garden Villa");
      await expect(dialog.getByLabel(/Guest name|Phone|Email/)).toHaveCount(0);
      await t.tap(dialog.getByRole("button", { name: /^Hot stone 60/ }), "Hot stone 60");
      // Later today is a normal booking: 24-hour chips plus "Other time…", no time box, Auto staff.
      await expect(dialog.getByRole("group", { name: "Time" }).getByRole("button")).toHaveText(["10:30", "12:00", "13:30", "15:00", "16:30", "18:00", "Other time…"]);
      await expect(dialog.locator("input[type=time]")).toHaveCount(0);
      await expect(dialog.getByRole("radiogroup", { name: "Staff" }).getByRole("radio", { name: /^Auto\b/ })).toBeChecked();
      await expect(dialog).not.toContainText("Booked · Unpaid");
      await expectAtMostSentences(dialog, 1);
      await t.tap(dialog.getByRole("button", { name: "15:00", exact: true }), "15:00");
      await t.tap(dialog.getByRole("button", { name: "Book Hot stone 60 · 15:00" }), "Book");
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("toast")).toContainText("Maya Lin: spa booked");
      expect(t.summary()).toMatchObject({ taps: 5, typed: 0, scrolls: 0 });
      const created = (await calls(page)).find((call) => call.name === "createAppointment")!.args;
      expect(created).toMatchObject({ bookingId: "fxbkg000003", guestName: "Maya Lin", guestPhone: "+66 81 234 5678", serviceId: "fxsvc000005" });
      // Auto picked the least busy qualified person; nobody was typed or chosen.
      expect((created as { staffId?: string }).staffId).toBeTruthy();
      // Taking payment from her stay now takes the spa too.
      await chip(page, "Maya Lin").click();
      await expect(popover(page, "Maya Lin").getByRole("button", { name: "Take payment ฿10,000" })).toBeVisible();
    });

    test("reschedule from the appointment sheet: 4 taps, time chips, no Correct step", async ({ page }) => {
      await openDesk(page, "?view=staff");
      const t = new Taps(page);
      await t.tap(chip(page, "Anna Schmidt"), "Anna's appointment");
      const sheet = page.getByRole("dialog", { name: /Appointment · Anna Schmidt/ });
      // An upcoming booking moves from its time; corrections stay in ⋯.
      await t.tap(sheet.getByRole("button", { name: "Reschedule", exact: true }), "Reschedule");
      const dialog = page.getByRole("dialog", { name: "Reschedule Anna Schmidt — Hot stone 60?" });
      await expect(page.getByRole("dialog", { name: "Correct" })).toHaveCount(0);
      await expectAtMostSentences(dialog, 3);
      const times = dialog.getByRole("group", { name: "Time" });
      // The booked 16:00 stays selected among the open times, without a "not open" flag.
      await expect(times.getByRole("button")).toHaveText(["10:30", "12:00", "13:30", "15:00", "16:00", "16:30", "18:00"]);
      await expect(times.getByRole("button", { name: "16:00", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(dialog.getByRole("combobox", { name: "Time" })).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Confirm reschedule" })).toBeDisabled();
      await t.tap(times.getByRole("button", { name: "16:30", exact: true }), "16:30");
      await t.tap(dialog.getByRole("button", { name: "Confirm reschedule" }), "Confirm reschedule");
      await expect(dialog).toHaveCount(0);
      expect(t.summary()).toMatchObject({ taps: 4, typed: 0 });
      expect((await calls(page)).find((call) => call.name === "rescheduleAppointment")?.args)
        .toMatchObject({ appointmentId: "fxappt000001", staffId: "fxstaff000003", start: DESK_NOW.getTime() + 6.5 * 3_600_000 });
    });

    test("spa for a staying guest from the staff calendar: the guest from Guest name, typed once", async ({ page }) => {
      await openDesk(page, "?view=staff");
      const t = new Taps(page);
      if (size === "phone") {
        await t.tap(page.getByRole("button", { name: "New appointment" }).first(), "New appointment");
      } else {
        // Nok's column at 15:00.
        const column = page.locator("[data-slot=event-calendar-day-column][data-ec-resource=fxstaff000001]");
        const y = await column.evaluate((el) => {
          const start = Number(el.getAttribute("data-ec-bounds-start"));
          const end = Number(el.getAttribute("data-ec-bounds-end"));
          const offset = ((15 * 60 - start) / (end - start)) * el.getBoundingClientRect().height;
          for (let node = el.parentElement; node; node = node.parentElement) {
            if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) {
              node.scrollTop += el.getBoundingClientRect().top + offset - node.getBoundingClientRect().top - node.clientHeight / 2;
              break;
            }
          }
          return el.getBoundingClientRect().top + offset;
        });
        const box = (await column.boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, y + 4);
        t.taps += 1;
      }
      const dialog = page.getByRole("dialog", { name: "New appointment" });
      await t.tap(dialog.getByRole("button", { name: /^Foot spa 45/ }), "Foot spa 45");
      const at15 = dialog.getByRole("button", { name: "15:00", exact: true });
      // The tapped slot's time survives choosing the service.
      if (size === "phone") await t.tap(at15, "15:00");
      await expect(at15).toHaveAttribute("aria-pressed", "true");
      await t.type(dialog.getByLabel("Guest name (optional)"), "Lena", "Guest name");
      const staying = dialog.getByRole("list", { name: "Staying guests" });
      await t.tap(staying.getByRole("button", { name: /^Lena Fischer · Tideglass Pool Residence · confirmed · 11 Nov → 14 Nov · CONF-2026-LENA$/ }), "Lena Fischer");
      await expect(dialog.getByLabel("Guest name (optional)")).toHaveValue("Lena Fischer");
      await expect(dialog.getByText("Attached hotel stay")).toBeVisible();
      await expect(staying).toHaveCount(0);
      await t.tap(dialog.getByRole("button", { name: "Book Foot spa 45 · 15:00" }), "Book");
      await expect.poll(async () => (await calls(page)).find((call) => call.name === "createAppointment")?.args)
        .toMatchObject({ bookingId: "fxbkg000005", guestName: "Lena Fischer", start: DESK_NOW.getTime() + 5 * 3_600_000, ...(size === "phone" ? {} : { staffId: "fxstaff000001" }) });
      expect(t.summary(), t.log.join("\n")).toMatchObject({ taps: size === "phone" ? 5 : 4, typed: 1, scrolls: 0 });
    });

    test("edit a stay's guest count: + instead of the keyboard, Save in view", async ({ page }) => {
      // A phone opens the stay from its agenda row; iPad from the month popover's Details.
      if (size === "phone") await openDesk(page);
      else await openDeskWithMonthView(page);
      const t = new Taps(page);
      await t.tap(chip(page, "Maya Lin"), "Maya's stay");
      if (size !== "phone") await t.tap(popover(page, "Maya Lin").getByRole("button", { name: "Details" }), "Details");
      await t.tap(page.getByRole("dialog", { name: "Maya Lin", exact: true }).getByRole("button", { name: "Edit stay" }), "Edit stay");
      const dialog = page.getByRole("dialog", { name: "Edit booking" });
      const guests = dialog.getByLabel("Guests", { exact: true });
      await expect(guests).toHaveValue("2");
      await expect(dialog.getByRole("button", { name: "Remove a guest" })).toBeEnabled();
      await t.tap(dialog.getByRole("button", { name: "Add a guest" }), "+");
      await expect(guests).toHaveValue("3");
      await expect(dialog.getByRole("button", { name: "Add a guest" })).toBeEnabled();
      const save = dialog.getByRole("button", { name: "Save changes" });
      expect(await inView(save)).toBe(true);
      await t.tap(save, "Save changes");
      expect(t.summary()).toMatchObject({ taps: size === "phone" ? 4 : 5, typed: 0, scrolls: 0 });
      await expect(page.locator("body")).toHaveAttribute("data-submission", /"guests":3/);
    });

    test("guest counts stay between 1 and the villa's maximum in New and Edit booking", async ({ page }) => {
      await openDesk(page);
      await page.getByRole("button", { name: "New booking", exact: true }).first().click();
      const dialog = page.getByRole("dialog", { name: "New booking" });
      const guests = dialog.getByLabel(/^Guests/);
      const add = dialog.getByRole("button", { name: "Add a guest" });
      const remove = dialog.getByRole("button", { name: "Remove a guest" });
      // Every fixture villa sleeps 4.
      await add.click();
      await add.click();
      await expect(guests).toHaveValue("4");
      await expect(add).toBeDisabled();
      for (let i = 0; i < 3; i++) await remove.click();
      await expect(guests).toHaveValue("1");
      await expect(remove).toBeDisabled();
    });

    test("Other time… swaps the chips for a time box", async ({ page }) => {
      await openDeskWithMonthView(page);
      await chip(page, "Maya Lin").click();
      await popover(page, "Maya Lin").getByRole("button", { name: "Book spa" }).click();
      const dialog = page.getByRole("dialog", { name: "Book spa" });
      await dialog.getByRole("button", { name: "Other time…" }).click();
      await expect(dialog.getByRole("button", { name: "15:00", exact: true })).toHaveCount(0);
      await expect(dialog.getByLabel("Time", { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Open times" }).click();
      await expect(dialog.getByRole("button", { name: "15:00", exact: true })).toBeVisible();
    });

    test("new appointment for later today: normal form, Auto staff, Guest name without a scroll, one sentence", async ({ page }) => {
      await openDesk(page, "?view=staff");
      await page.getByRole("button", { name: "New appointment" }).click();
      const dialog = page.getByRole("dialog", { name: "New appointment" });
      await expect(dialog.getByRole("radiogroup", { name: "Staff" }).getByRole("radio", { name: /^Auto\b/ })).toBeChecked();
      await expect(dialog.locator("input[type=time]")).toHaveCount(0);
      await expect(dialog).not.toContainText("Past work");
      await expect(dialog.getByRole("button", { name: "Other time…" })).toBeVisible();
      await expectAtMostSentences(dialog, 1);
      expect(await inView(dialog.getByLabel("Guest name (optional)"))).toBe(true);
      // ✕ closes it; no footer Cancel.
      await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
      const t = new Taps(page);
      await t.tap(dialog.getByRole("group", { name: "Service" }).getByRole("button", { name: /^Hot stone 60/ }), "Hot stone 60");
      await t.tap(dialog.getByRole("button", { name: "15:00", exact: true }), "15:00");
      await t.type(dialog.getByLabel("Guest name (optional)"), "Walk-in Guest", "Guest name");
      await t.tap(dialog.getByRole("button", { name: "Book Hot stone 60 · 15:00" }), "Book");
      await expect.poll(async () => (await calls(page)).some((call) => call.name === "createAppointment")).toBe(true);
      expect(await page.evaluate(() => window.desk.stayReads())).toBe(0);
      expect(t.summary()).toMatchObject({ taps: 3, typed: 1, scrolls: 0 });
    });

    test("guest leaves: balance with spa, paid, receipt printed in 5 taps, check-out beside it", async ({ page }, info) => {
      await openDeskWithMonthView(page, "&resort"); // checks guests out, so works at the resort
      const t = new Taps(page);
      await t.tap(chip(page, "Anna Schmidt"), "Anna's stay");
      // ฿26,000 left on the stay and her unpaid Hot stone 60 (฿1,500).
      await t.tap(popover(page, "Anna Schmidt").getByRole("button", { name: "Take payment ฿27,500" }), "Take payment ฿27,500");
      // A cold Vite-hosted checkout backend loads openStayCheckout's Convex modules on first call; busy CI runners need over 5 s.
      await expect(page.locator("[data-route=order]")).toBeVisible({ timeout: 15_000 });
      expect(await calls(page)).toEqual([{ name: "openStayCheckout", args: { bookingId: "fxbkg000001" } }]);
      if (size === "phone") await t.tap(page.getByRole("button", { name: /^View order/ }), "View order");
      await expect(page.getByText("Hot stone 60").first()).toBeVisible();
      const checkoutOrder = size === "phone" ? page.getByRole("dialog") : page.getByRole("complementary", { name: "Order", exact: true });
      await t.tap(checkoutOrder.getByRole("button", { name: /^Cash ฿[\d,.]+$/, exact: true }), "Cash");
      await t.tap(page.getByRole("button", { name: /^Confirm · ฿[\d,.]+ cash received$/ }), "Confirm cash");
      await t.tap(page.getByRole("button", { name: "Print", exact: true }), "Print");
      await expect(page.locator("body")).toHaveAttribute("data-printed", "1");
      await expect(page.getByRole("article", { name: "Receipt", includeHidden: true })).toContainText("27,500");
      await expect(page.getByRole("button", { name: "Record check-out", exact: true })).toBeInViewport();
      await page.screenshot({ path: info.outputPath(`receipt-check-out-${size}.png`) });
      // iPad: 5, since cash opens with the amount due. A phone adds "View order" (plan: counts are iPad).
      expect(t.summary()).toMatchObject({ taps: size === "phone" ? 6 : 5, typed: 0 });
    });

    test("stay sheet: one money block, one closed History, reference in ⋯, staff by name", async ({ page }) => {
      await openDesk(page);
      await chip(page, "Anna Schmidt").click();
      if (size !== "phone") await popover(page, "Anna Schmidt").getByRole("button", { name: "Details" }).click();
      const sheet = page.getByRole("dialog", { name: "Anna Schmidt" });
      const money = sheet.getByRole("region", { name: "Balance due" });
      await expect(money).toContainText("฿27,500");
      await expect(money).toContainText("Stay ฿26,000 · Spa ฿1,500");
      await expect(money.locator("button:not([data-info-tip])")).toHaveText(["Take payment", "Record external payment…"]);
      for (const action of await money.locator("button:not([data-info-tip])").all()) {
        const actionBox = (await action.boundingBox())!;
        const moneyBox = (await money.boundingBox())!;
        expect(actionBox.x).toBeGreaterThanOrEqual(moneyBox.x);
        expect(actionBox.x + actionBox.width).toBeLessThanOrEqual(moneyBox.x + moneyBox.width);
      }
      // Attendance is shown before the money block, which stays above History.
      const attendance = await sheet.getByRole("region", { name: "Guest stay status" }).boundingBox();
      const moneyBox = await money.boundingBox();
      const history = await sheet.locator("summary", { hasText: "History" }).boundingBox();
      expect(moneyBox!.y).toBeGreaterThanOrEqual(attendance!.y + attendance!.height);
      expect(moneyBox!.y + moneyBox!.height).toBeLessThanOrEqual(history!.y);
      await expectAtMostSentences(sheet, 1);
      // Price, payments and changes share one closed History.
      await expect(sheet.locator("summary")).toHaveText(["History"]);
      await expect(sheet).not.toContainText("CONF-2026-A1B2C3");
      await expect(sheet).not.toContainText("ploy@auraliscove.co");
      await expect(sheet).toContainText("by ploy");
      await sheet.locator("summary", { hasText: "History" }).click();
      await expect(sheet.getByRole("heading", { name: "Payments and refunds" })).toBeVisible();
      await expect(sheet.getByRole("heading", { name: "Price" })).toBeVisible();
      await money.getByRole("button", { name: "Record external payment…" }).click();
      const paid = page.getByRole("dialog", { name: "Record a payment taken elsewhere" });
      await expect(paid.getByRole("button", { name: "Record ฿26,000" })).toBeVisible();
      await paid.getByRole("button", { name: "Close", exact: true }).click();
      await sheet.getByRole("button", { name: "More booking actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Copy reference" })).toBeVisible();
    });

    test("appointment sheet: one filled primary, no Payment row, ⋯ of 6 with one Correct…", async ({ page }) => {
      await openDesk(page, "?view=staff");
      await page.locator("[data-slot=event-calendar-event]", { hasText: "Ken Tanaka" }).first().click();
      const sheet = page.getByRole("dialog", { name: /Ken Tanaka/ });
      await expect(sheet.getByRole("region", { name: "Balance due" })).toContainText("฿1,200");
      // Header Edit and Close are icon actions; the payment and status actions keep their hierarchy.
      const buttons = sheet.locator('button:visible:not([aria-label="Close"]):not([aria-label="Edit appointment"]):not([data-info-tip])').filter({ hasNotText: /^(Record external payment…|Take payment)$/ });
      const take = sheet.getByRole("button", { name: "Take payment", exact: true });
      await expect(take).toBeEnabled();
      await expect(buttons).toHaveText(["Mark arrived", "", "Open stay · Ocean Suite · until Sat 14 Nov"]);
      await expect(sheet.getByRole("button", { name: "Edit appointment" })).toBeVisible();
      expect((await buttons.count()) + (await take.count())).toBe(4);
      // While a balance is due, Take payment is the one filled button.
      await expect(take).toHaveClass(/bg-primary/);
      await expect(sheet.getByRole("button", { name: "Mark arrived" })).not.toHaveClass(/bg-primary/);
      await expect(sheet.locator("dt", { hasText: /^Payment$/ })).toHaveCount(0);
      await expect(sheet).not.toContainText("SVC-0007");
      await expectAtMostSentences(sheet, 1);
      await sheet.getByRole("button", { name: "More appointment actions" }).click();
      const menu = page.getByRole("menu", { name: "More appointment actions" });
      await expect(menu.getByRole("menuitem")).toHaveText(["Start service", "Complete", "No-show", "Fix time, turnaround or status…", "Copy reference", "Cancel appointment"]);
      await menu.getByRole("menuitem", { name: "Fix time, turnaround or status…" }).click();
      const choose = page.getByRole("dialog", { name: "Correct" });
      await expect(choose.getByRole("button").filter({ hasNotText: /^Close$/ })).toHaveText(["Date or time", "Turnaround", "Status", "Guest, service or notes"]);
      await choose.getByRole("button", { name: "Status" }).click();
      await expect(page.getByRole("dialog", { name: "Correct status" })).toBeVisible();
      await page.keyboard.press("Escape");
      await sheet.getByRole("button", { name: "More appointment actions" }).click();
      await page.getByRole("menu", { name: "More appointment actions" }).getByRole("menuitem", { name: "Complete" }).click();
      await expect.poll(async () => (await calls(page)).find((call) => call.name === "updateAppointmentStatus")?.args).toMatchObject({ status: "completed" });
    });

    test("new booking: no description, no email note, no Clear on required dates, sticky Create", async ({ page }) => {
      await openDesk(page);
      await page.getByRole("button", { name: "New booking" }).click();
      const dialog = page.getByRole("dialog", { name: "New booking" });
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toHaveCount(1);
      await expect(dialog).not.toContainText("Holds the dates now");
      await expect(dialog).not.toContainText("Manual bookings never expire");
      await expect(dialog).not.toContainText("No guest email on file");
      await page.getByTestId("booking-check-in").click();
      await expect(page.getByRole("button", { name: /^Clear / })).toHaveCount(0);
      await page.locator(`[data-day="2026-11-20"] button`).click();
      await page.locator(`[data-day="2026-11-23"] button`).click();
      await expect(dialog.getByText("Total ฿36,000")).toBeVisible();
      expect(await inView(dialog.getByText("Total ฿36,000"))).toBe(true);
      const checkIn = await dialog.getByTestId("booking-check-in").boundingBox();
      const checkOut = await dialog.getByTestId("booking-check-out").boundingBox();
      expect(checkIn!.y).toBe(checkOut!.y);
      await expect(dialog).toContainText("3 nights");
      if (size === "ipad") {
        // The two Price fields fit together on iPad without clipping the coupon input.
        expect(await inView(dialog.getByLabel("Coupon code"))).toBe(true);
        await dialog.getByLabel("Coupon code").scrollIntoViewIfNeeded();
        expect(await inView(dialog.getByRole("button", { name: "Create booking" }))).toBe(true);
      }
      await expectAtMostSentences(dialog, 1);
      const create = dialog.getByRole("button", { name: "Create booking" });
      const box = await create.boundingBox();
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
      await expect(dialog.getByRole("button", { name: "Block these dates instead" })).toBeVisible();
      const customPrice = dialog.getByRole("switch", { name: "Custom price" });
      await customPrice.press("Control+Enter");
      await expect(customPrice).not.toBeChecked();
      await customPrice.press("Enter");
      await expect(customPrice).toBeChecked();
      await expect(dialog.getByLabel(/Stay total/)).toBeVisible();
      await customPrice.press("Space");
      await expect(customPrice).not.toBeChecked();
      // The email choice shows once there is an email to send to.
      await dialog.getByLabel("Email (optional)").fill("guest@example.com");
      await expect(dialog.getByLabel(/Email guest about this booking/)).toBeVisible();
    });
  });
}

test.describe("touch", () => {
  test.use({ viewport: DESK_VIEWPORTS.ipad, hasTouch: true });
  test("the drag hint is for a mouse, so touch screens don't show it", async ({ page }) => {
    await openDesk(page);
    await expect(page.getByText(/Drag across days to book or block/)).toBeHidden();
  });
});

test("a mouse sees the drag hint", async ({ page }) => {
  await page.setViewportSize(DESK_VIEWPORTS.ipad);
  await openDesk(page);
  await expect(page.getByText(/Drag across days to book or block/)).toBeVisible();
});

test("the staff calendar remembers its view and filters on this device", async ({ page }) => {
  await page.setViewportSize(DESK_VIEWPORTS.ipad);
  await openDesk(page, "?view=staff");
  await page.getByRole("radio", { name: "Week", exact: true }).click();
  await page.getByRole("button", { name: /Filters/ }).click();
  await page.getByRole("group", { name: "Status" }).getByRole("checkbox", { name: "Completed" }).uncheck();
  await page.getByRole("checkbox", { name: "Show cancelled" }).check();
  await page.reload();
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByRole("radio", { name: "Week", exact: true })).toHaveAttribute("data-state", "on");
  await page.getByRole("button", { name: /Filters/ }).click();
  await expect(page.getByRole("checkbox", { name: "Show cancelled" })).toBeChecked();
  await expect(page.getByRole("group", { name: "Status" }).getByRole("checkbox", { name: "Completed" })).not.toBeChecked();
});

for (const [size, viewport] of Object.entries(DESK_VIEWPORTS)) {
  test.describe(`round 1 ${size}`, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });
    test("agendas are the phone default and explicit view choices survive reload", async ({ page }) => {
      await openDesk(page);
      await expect(page.locator(`[data-slot=event-calendar-${size === "phone" ? "agenda" : "month"}-view]`)).toBeVisible();
      if (size === "phone") {
        await page.getByRole("button", { name: "More calendar tools" }).click();
        await page.getByRole("menuitemcheckbox", { name: "Month", exact: true }).click();
        await page.locator('[data-slot="event-calendar-month-view"]').waitFor();
        await page.reload();
        await expect(page.locator('[data-slot="event-calendar-month-view"]')).toBeVisible();
      }
      await openDesk(page, "?view=staff");
      await expect(page.locator(`[data-slot=event-calendar-${size === "phone" ? "agenda-view" : "resource-view"}]`)).toBeVisible();
    });
    test("stay notes survive Keep editing on every sheet close route", async ({ page }) => {
      await openDesk(page);
      await chip(page, "Anna Schmidt").click();
      if (size !== "phone") await page.getByRole("button", { name: "Details", exact: true }).click();
      const sheet = page.getByRole("dialog", { name: "Anna Schmidt", exact: true });
      await sheet.getByLabel("Notes (staff only)").fill("Please keep this unsaved note");
      for (const close of [() => sheet.getByRole("button", { name: "Close", exact: true }).click(), () => page.keyboard.press("Escape"), ...(size === "ipad" ? [() => page.mouse.click(10, 10)] : [])]) {
        await close();
        const guard = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
        await expect(guard).toBeVisible();
        await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
        await expect(sheet.getByLabel("Notes (staff only)")).toHaveValue("Please keep this unsaved note");
      }
      expect(await page.evaluate(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })).toBe(true);
      await page.keyboard.press("Escape");
      await page.getByRole("alertdialog").getByRole("button", { name: "Discard", exact: true }).click();
      await expect(sheet).toHaveCount(0);
      expect((await calls(page)).filter(call => call.name === "updateNotes")).toHaveLength(0);
    });
    test("appointment details survive a cancelled close and discard without writing", async ({ page }) => {
      await openDesk(page, "?view=staff");
      await chip(page, "Ken Tanaka").click();
      const sheet = page.getByRole("dialog", { name: /Appointment · Ken Tanaka/ });
      await sheet.getByRole("button", { name: "Edit appointment", exact: true }).click();
      await sheet.getByLabel("Notes (optional)").fill("Unsaved pressure preference");
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Keep editing", exact: true }).click();
      await expect(sheet.getByLabel("Notes (optional)")).toHaveValue("Unsaved pressure preference");
      await sheet.getByRole("button", { name: "Discard changes", exact: true }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Discard", exact: true }).click();
      await expect(sheet.getByRole("button", { name: "Edit appointment", exact: true })).toBeEnabled();
      expect((await calls(page)).filter(call => call.name === "updateAppointmentDetails")).toHaveLength(0);
    });
  });
}

test.describe("a question over a dialog, on a phone", () => {
  test.use({ viewport: DESK_VIEWPORTS.phone, hasTouch: true, isMobile: true });
  test("answering it is not also a tap outside the dialog behind it", async ({ page }) => {
    await openDesk(page);
    await page.getByRole("button", { name: "New booking", exact: true }).tap();
    const dialog = page.getByRole("dialog", { name: "New booking", exact: true });
    const name = dialog.getByLabel("Guest name", { exact: true });
    await name.fill("New Guest");
    const question = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await dialog.getByRole("button", { name: "Close", exact: true }).tap();
    await question.getByRole("button", { name: "Keep editing", exact: true }).tap();
    // It came straight back within the same tap when the dialog took the tap for one outside it.
    await page.waitForTimeout(300);
    await expect(question).toHaveCount(0);
    await expect(name).toHaveValue("New Guest");
  });
});

test("new booking explains disabled Create and focuses an incomplete phone number", async ({ page }) => {
  await page.setViewportSize(DESK_VIEWPORTS.phone);
  await openDesk(page);
  await page.getByRole("button", { name: "New booking", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New booking", exact: true });
  await expect(dialog.getByRole("button", { name: "Create booking", exact: true })).toBeDisabled();
  await expect(dialog.getByText("Choose check-in and check-out dates.")).toBeVisible();
  await page.getByTestId("booking-check-in").click();
  await page.locator('[data-day="2026-11-20"] button').click();
  await page.locator('[data-day="2026-11-23"] button').click();
  await dialog.getByLabel("Guest name", { exact: true }).fill("New Guest");
  await dialog.getByLabel("Phone (optional)", { exact: true }).fill("081");
  await dialog.getByRole("button", { name: "Create booking", exact: true }).click();
  await expect(dialog.getByText("Enter a complete phone number for the selected country.")).toBeVisible();
  await expect(dialog.getByLabel("Phone (optional)", { exact: true })).toBeFocused();
  expect((await calls(page)).filter(call => call.name === "createBooking")).toHaveLength(0);
});

test("phone agenda rows expose their visible balance and appointment status to assistive technology", async ({ page }) => {
  await page.setViewportSize(DESK_VIEWPORTS.phone);
  await openDesk(page);
  await expect(page.getByRole("button", { name: /Anna Schmidt.*฿27,500/ }).first()).toBeVisible();
  await openDesk(page, "?view=staff");
  await expect(page.getByRole("button", { name: /Ken Tanaka.*09:50–10:50.*Booked/ }).first()).toBeVisible();
});

test.describe("phone agenda touch scrolling", () => {
  test.use({ viewport: DESK_VIEWPORTS.phone, hasTouch: true, isMobile: true });
  test("a finger can scroll from a guest row without starting a drag", async ({ page, context }) => {
    await openDesk(page);
    const agenda = page.locator('[data-slot="event-calendar-agenda-view"]');
    await expect(agenda.locator('[data-slot="scroll-area-viewport"]')).toHaveCount(0);
    const row = agenda.locator('[data-slot="event-calendar-event"]').first();
    const box = (await row.boundingBox())!;
    const touch = await context.newCDPSession(page);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= 8; step++) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step * 18 }] });
      await page.waitForTimeout(16);
    }
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(60);
    expect(await calls(page)).toHaveLength(0);
    await openDesk(page, "?view=staff");
    await expect(page.locator('[data-slot="event-calendar-event"]').first()).toHaveCSS("touch-action", "pan-y");
  });
});


test("a phone opens a linked resort stay with a secondary working branch, and denies it without resort access", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    sessionStorage.setItem("admin:branch:ploy@auraliscove.co", "phuket");
    localStorage.setItem("admin.hotel.villa:resort", "fxvilla000002");
  });
  const link = "/tests/browser/booking-desk.html?path=/admin/hotel&directResortLink=1&booking=fxbkg000000000000000000000000001";
  await page.goto(link);
  await expect(page.getByRole("dialog", { name: "Anna Schmidt", exact: true })).toBeVisible({ timeout: 15_000 });
  await page.goto(link + "&denyResort=1");
  await expect(page.getByRole("status")).toHaveText("You don’t have access to this resort desk.");
  await expect(page.getByRole("dialog", { name: "Anna Schmidt" })).toHaveCount(0);
  expect(await page.evaluate(() => window.desk.stayReads())).toBe(0);
});

test("N opens New booking and New appointment from a keyboard, but not while typing or with a dialog open", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDesk(page);
  const newBooking = page.getByRole("dialog", { name: "New booking" });
  await expect(page.getByRole("button", { name: "New booking", exact: true }).first()).toHaveAttribute("aria-keyshortcuts", "N");
  // Typing an n in the search box is just typing.
  await page.getByRole("searchbox", { name: "Search bookings" }).pressSequentially("n");
  await expect(newBooking).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Search bookings" }).fill("");
  // An open popover owns the keyboard.
  await chip(page, "Maya Lin").click();
  await expect(popover(page, "Maya Lin")).toBeVisible();
  await page.keyboard.press("n");
  await expect(newBooking).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(popover(page, "Maya Lin")).toHaveCount(0);
  await page.keyboard.press("n");
  await expect(newBooking).toBeVisible();
  // Inside the dialog an n goes into the field, and no second form opens.
  await newBooking.getByLabel("Guest name", { exact: true }).pressSequentially("Nan");
  await expect(newBooking.getByLabel("Guest name", { exact: true })).toHaveValue("Nan");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await openDesk(page, "?view=staff");
  await page.keyboard.press("n");
  const newAppointment = page.getByRole("dialog", { name: "New appointment" });
  await expect(newAppointment).toBeVisible();
  await newAppointment.getByLabel("Guest name (optional)").pressSequentially("n");
  await expect(page.getByRole("dialog")).toHaveCount(1);
});

test("Ctrl+Enter saves a stay note once, even when the keys are held", async ({ page }) => {
  await page.setViewportSize(DESK_VIEWPORTS.ipad);
  await openDesk(page);
  await chip(page, "Maya Lin").click();
  await popover(page, "Maya Lin").getByRole("button", { name: "Details" }).click();
  const notes = page.getByRole("dialog", { name: "Maya Lin", exact: true }).getByLabel("Notes (staff only)");
  // A plain n in the note is text, not the New booking shortcut.
  await notes.fill("Late arrival, around 22:00");
  await notes.press("n");
  await expect(page.getByRole("dialog", { name: "New booking" })).toHaveCount(0);
  await page.keyboard.down("Control");
  await page.keyboard.down("Enter");
  // Holding the keys repeats keydown; only the first one saves.
  await notes.evaluate((el) => {
    for (let i = 0; i < 5; i++) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, repeat: true, bubbles: true }));
  });
  await page.keyboard.up("Enter");
  await page.keyboard.up("Control");
  await expect.poll(async () => (await calls(page)).filter((call) => call.name === "updateNotes").length).toBe(1);
  await page.waitForTimeout(300);
  const saved = (await calls(page)).filter((call) => call.name === "updateNotes");
  expect(saved).toHaveLength(1);
  expect(saved[0].args).toMatchObject({ bookingId: "fxbkg000003", notes: "Late arrival, around 22:00n" });
});

test("resource and agenda appointment shortcuts work independently of the opener", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const view of ["resource", "agenda"]) {
    const prefs = encodeURIComponent(JSON.stringify({ staff: { calendar: "staff", view, updatedAt: 1 } }));
    await openDesk(page, `?view=staff&account=${view}&prefs=${prefs}`);
    await expect(page.locator(`[data-slot=event-calendar-${view}-view]`)).toBeVisible();
    if (view === "resource") {
      await page.getByText("Key", { exact: true }).click();
      await expect(page.locator("details[open]").getByText("Break or time off", { exact: true })).toBeVisible();
    }
    const action = page.getByRole("button", { name: "Mark arrived: Ken Tanaka", exact: true });
    await expect(action).toBeVisible();
    expect(await action.evaluate(el => el.parentElement?.closest("button") === null)).toBe(true);
    await action.press(view === "agenda" ? "Space" : "Enter");
    const start = page.getByRole("button", { name: "Start service: Ken Tanaka", exact: true });
    await expect(start).toBeFocused();
    await start.press("Space");
    await expect(chip(page, "Ken Tanaka")).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await chip(page, "Ken Tanaka").press("Enter");
    await expect(page.getByRole("dialog", { name: /Ken Tanaka/ })).toBeVisible();
  }
});

// Finding 154: the villa view's hour column is pinned over the columns beside it, and no further.
for (const { width, text } of [{ width: 320, text: 100 }, { width: 390, text: 100 }, { width: 430, text: 100 }, { width: 320, text: 200 }, { width: 430, text: 200 }]) {
  test(`the villa view's hour column stays under the phone tab bar at ${width}px, text ${text}%`, async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true, timezoneId: "Asia/Bangkok" });
    try {
      const page = await context.newPage();
      const prefs = JSON.stringify({ hotel: { calendar: "hotel", view: "resource", updatedAt: 1 } });
      await openDesk(page, `?tabbar&prefs=${encodeURIComponent(prefs)}`);
      await page.locator("[data-slot=event-calendar-resource-view]").waitFor();
      if (text !== 100) {
        await page.addStyleTag({ content: `html { font-size: ${text}% !important }` });
        await page.waitForTimeout(750);
      }
      const nav = page.getByRole("navigation", { name: "Admin sections" });
      const top = (await nav.boundingBox())!.y;
      // Bring the end of the calendar to the end of the screen, where the bar is.
      const resource = page.locator("[data-slot=event-calendar-resource-view]");
      await resource.evaluate((el) => el.scrollIntoView({ block: "end", behavior: "instant" }));
      const calendar = (await resource.boundingBox())!;
      expect(calendar.y).toBeLessThan(top);
      // With large text the calendar really runs under the bar, so this is no pass by being out of reach.
      // At the usual size it now ends above it.
      if (text !== 100) expect(calendar.y + calendar.height).toBeGreaterThan(top + 40);
      const covered = await nav.getByRole("button").or(nav.getByRole("link")).evaluateAll((controls) => controls.flatMap((control) => {
        const r = control.getBoundingClientRect();
        return [0.1, 0.5, 0.9].flatMap((across) => [0.2, 0.5, 0.8].map((down) => {
          const hit = document.elementFromPoint(r.left + r.width * across, r.top + r.height * down);
          return hit && control.contains(hit) ? null : `${control.textContent}: ${hit?.className}`;
        })).filter(Boolean);
      }));
      expect(covered).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
