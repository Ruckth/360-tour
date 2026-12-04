import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { DESK_NOW, openDesk } from "./helpers/desk-taps";

/*
 * Measures the admin calendar booking journeys (create, reschedule, edit, cancel, take payment) at
 * iPad landscape, phone and desktop, and saves screenshots plus a JSON of the counts under the
 * gitignored output/ux-booking-sheet/<phase>/. Runs only with CAPTURE_UX_BOOKING_SHEET=<phase>
 * (for example "before" or "after"); the regression assertions live in booking-desk.spec.ts.
 */
const phase = process.env.CAPTURE_UX_BOOKING_SHEET ?? "";
const dir = `output/ux-booking-sheet/${phase}`;
const VIEWPORTS = { ipad: { width: 1180, height: 820 }, phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } } as const;
type Device = keyof typeof VIEWPORTS;

test.skip(!phase, "Set CAPTURE_UX_BOOKING_SHEET=<phase> to measure");
test.use({ timezoneId: "Asia/Bangkok" });

const FIELDS = "input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select, [role=combobox]";

/** Taps, typed fields, dialogs opened and the scroll a person needs on the way through a task. */
class Meter {
  taps = 0;
  typed = 0;
  scrollPx = 0;
  primaryScrollPx = 0;
  fields = 0;
  readonly dialogs = new Set<string>();
  readonly log: string[] = [];
  constructor(private page: Page) {}

  /** How far `target` (or the point `y` inside it) sits outside the viewport or its scroller. */
  private async outside(target: Locator, y?: number) {
    return target.evaluate((el, offset) => {
      const r = el.getBoundingClientRect();
      const top = offset === null ? r.top : r.top + offset;
      const bottom = offset === null ? r.bottom : top + 1;
      let lo = 0;
      let hi = window.innerHeight;
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        if (!/(auto|scroll)/.test(getComputedStyle(node).overflowY)) continue;
        const p = node.getBoundingClientRect();
        lo = Math.max(lo, p.top);
        hi = Math.min(hi, p.bottom);
      }
      return Math.round(Math.max(0, bottom - hi, lo - top));
    }, y ?? null);
  }

  async note() {
    const names = await this.page.locator("[role=dialog]:visible, [role=alertdialog]:visible").evaluateAll((els) =>
      els.map((el) => el.getAttribute("aria-label") ?? document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent ?? "dialog"),
    );
    for (const name of names) this.dialogs.add(name.trim());
  }

  async tap(target: Locator, label: string, { primary = false } = {}) {
    await this.note();
    await expect(target).toBeVisible();
    const px = await this.outside(target);
    if (px) {
      this.scrollPx += px;
      this.log.push(`scroll ${px}px to ${label}`);
      await target.scrollIntoViewIfNeeded();
    }
    if (primary) {
      this.primaryScrollPx = px;
      const scope = target.locator("xpath=ancestor::*[@role='dialog' or @role='alertdialog'][1]");
      this.fields = (await scope.count()) ? await scope.locator(FIELDS).filter({ visible: true }).count() : 0;
    }
    await target.click();
    this.taps += 1;
    this.log.push(`tap ${label}`);
    // What opens after the final action (the new booking's sheet) is the next task, not this one.
    if (primary) return;
    await this.page.waitForTimeout(150);
    await this.note();
  }

  /** A calendar slot: the minute `minutes` from midnight inside a day column. */
  async tapSlot(column: Locator, minutes: number, label: string) {
    const y = await column.evaluate((el, at) => {
      const start = Number(el.getAttribute("data-ec-bounds-start"));
      const end = Number(el.getAttribute("data-ec-bounds-end"));
      return ((at - start) / (end - start)) * el.getBoundingClientRect().height;
    }, minutes);
    const px = await this.outside(column, y);
    if (px) {
      this.scrollPx += px;
      this.log.push(`scroll ${px}px to ${label}`);
      await column.evaluate((el, offset) => {
        for (let node = el.parentElement; node; node = node.parentElement) {
          if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) {
            node.scrollTop += el.getBoundingClientRect().top + offset - node.getBoundingClientRect().top - node.clientHeight / 2;
            return;
          }
        }
      }, y);
    }
    const box = (await column.boundingBox())!;
    const rel = await column.evaluate((el, offset) => el.getBoundingClientRect().top + offset, y);
    await this.page.mouse.click(box.x + box.width / 2, rel + 4);
    this.taps += 1;
    this.log.push(`tap ${label}`);
    await this.page.waitForTimeout(150);
    await this.note();
  }

  async type(target: Locator, text: string, label: string) {
    await expect(target).toBeVisible();
    const px = await this.outside(target);
    if (px) {
      this.scrollPx += px;
      this.log.push(`scroll ${px}px to ${label}`);
    }
    await target.fill(text);
    this.typed += 1;
    this.log.push(`type ${label}`);
  }

  summary() {
    return { dialogs: this.dialogs.size, dialogNames: [...this.dialogs], taps: this.taps, typed: this.typed, fields: this.fields, scrollPx: this.scrollPx, primaryScrollPx: this.primaryScrollPx, log: this.log };
  }
}

const chip = (page: Page, guest: string) => page.locator("[data-slot=event-calendar-event]", { hasText: guest }).first();
const monthPrefs = `?prefs=${encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view: "month", updatedAt: 1 } }))}`;
const calls = (page: Page) => page.evaluate(() => window.desk.calls());

async function shot(page: Page, name: string) {
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png` });
}

/** Opens a stay: the popover's Details on iPad and desktop, the sheet directly on a phone. */
async function openStay(page: Page, m: Meter, device: Device, guest: string) {
  await m.tap(chip(page, guest), `${guest}'s stay`);
  if (device !== "phone") await m.tap(page.getByRole("dialog", { name: `Booking for ${guest}` }).getByRole("button", { name: "Details" }), "Details");
  return page.getByRole("dialog", { name: guest, exact: true });
}

for (const device of Object.keys(VIEWPORTS) as Device[]) {
  test.describe(device, () => {
    test.use({ viewport: VIEWPORTS[device] });
    const record = (task: string, m: Meter) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${dir}/${task}-${device}.json`, JSON.stringify({ task, device, ...m.summary() }, null, 2));
    };

    test("a. spa appointment for a staying guest at 15:00 from the staff calendar", async ({ page }) => {
      await openDesk(page, "?view=staff");
      const m = new Meter(page);
      if (device === "phone") await m.tap(page.getByRole("button", { name: "New appointment" }).first(), "New appointment");
      else await m.tapSlot(page.locator("[data-slot=event-calendar-day-column][data-ec-resource=fxstaff000001]"), 15 * 60, "Nok 15:00");
      const dialog = page.getByRole("dialog", { name: "New appointment" });
      await m.tap(dialog.getByRole("button", { name: /^Foot spa 45/ }), "Foot spa 45");
      const at15 = dialog.getByRole("button", { name: "15:00", exact: true });
      if ((await at15.getAttribute("aria-pressed")) !== "true") await m.tap(at15, "15:00");
      await guestStep(page, m, dialog);
      await shot(page, `a-new-appointment-${device}`);
      await m.tap(dialog.getByRole("button", { name: /^Book Foot spa 45 · 15:00/ }), "Book", { primary: true });
      await expect.poll(async () => (await calls(page)).find((call) => call.name === "createAppointment")?.args).toMatchObject({ bookingId: "fxbkg000005", guestName: "Lena Fischer" });
      record("a", m);
    });

    test("b. villa booking from the hotel calendar", async ({ page }) => {
      await openDesk(page, device === "phone" ? "" : monthPrefs);
      const m = new Meter(page);
      const dialog = page.getByRole("dialog", { name: "New booking" });
      if (device === "phone") {
        await m.tap(page.getByRole("button", { name: "New booking" }).first(), "New booking");
        await m.tap(page.getByTestId("booking-check-in"), "Check-in");
        await m.tap(page.locator(`[data-day="2026-11-20"] button`), "20 Nov");
        await m.tap(page.locator(`[data-day="2026-11-21"] button`), "21 Nov");
      } else {
        const day = page.getByRole("gridcell", { name: /Friday.*20 November|Friday.*November 20/ });
        await m.tap(day, "Fri 20 Nov");
      }
      await expect(page.getByTestId("booking-check-in")).toHaveAttribute("data-selected-date", "2026-11-20");
      await m.type(dialog.getByLabel("Guest name", { exact: true }), "Walk-in Guest", "Guest name");
      await m.type(dialog.getByLabel("Phone", { exact: true }), "0812345678", "Phone");
      await shot(page, `b-new-booking-${device}`);
      await m.tap(dialog.getByRole("button", { name: "Create booking" }), "Create booking", { primary: true });
      await expect(dialog).toHaveCount(0);
      record("b", m);
    });

    if (device !== "phone") {
      test("c1. reschedule an appointment by dragging it 30 minutes later", async ({ page }) => {
        await openDesk(page, "?view=staff");
        const m = new Meter(page);
        const anna = chip(page, "Anna Schmidt");
        await anna.scrollIntoViewIfNeeded();
        const box = (await anna.boundingBox())!;
        const perMinute = await page.locator("[data-slot=event-calendar-day-column]").first().evaluate((el) =>
          el.getBoundingClientRect().height / (Number(el.getAttribute("data-ec-bounds-end")) - Number(el.getAttribute("data-ec-bounds-start"))));
        await page.mouse.move(box.x + box.width / 2, box.y + 8);
        await page.mouse.down();
        for (let step = 1; step <= 6; step++) await page.mouse.move(box.x + box.width / 2, box.y + 8 + (step * 30 * perMinute) / 6);
        await page.mouse.up();
        m.taps += 1;
        m.log.push("drag Anna 16:00 → 16:30");
        await page.waitForTimeout(200);
        const dialog = page.getByRole("dialog", { name: /^Reschedule Anna Schmidt/ });
        await expect(dialog).toBeVisible();
        await shot(page, `c1-reschedule-drag-${device}`);
        await m.tap(dialog.getByRole("button", { name: /reschedule|^Move/i }).last(), "Confirm", { primary: true });
        await expect.poll(async () => (await calls(page)).find((call) => call.name === "rescheduleAppointment")).toBeTruthy();
        record("c1", m);
      });
    }

    test("c2. reschedule an appointment through its sheet", async ({ page }) => {
      await openDesk(page, "?view=staff");
      const m = new Meter(page);
      await m.tap(chip(page, "Anna Schmidt"), "Anna's appointment");
      const sheet = page.getByRole("dialog", { name: /Appointment · Anna Schmidt/ });
      await expect(sheet).toBeVisible();
      await shot(page, `c2-appointment-sheet-${device}`);
      await rescheduleSteps(page, m, sheet);
      const dialog = page.getByRole("dialog", { name: /^Reschedule Anna Schmidt/ });
      await shot(page, `c2-reschedule-dialog-${device}`);
      await m.tap(dialog.getByRole("button", { name: /reschedule|^Move/i }).last(), "Confirm", { primary: true });
      await expect.poll(async () => (await calls(page)).find((call) => call.name === "rescheduleAppointment")?.args).toMatchObject({ start: DESK_NOW.getTime() + 6.5 * 3_600_000 });
      record("c2", m);
    });

    test("d1. add a staff note to a stay", async ({ page }) => {
      await openDesk(page, device === "phone" ? "" : monthPrefs);
      const m = new Meter(page);
      const sheet = await openStay(page, m, device, "Maya Lin");
      await m.type(sheet.getByLabel("Notes (staff only)"), "Late arrival, around 22:00", "Notes");
      await shot(page, `d1-notes-${device}`);
      await m.tap(sheet.getByRole("button", { name: "Save notes" }), "Save notes", { primary: true });
      await expect(page.locator("body")).toHaveAttribute("data-submission", /Late arrival/);
      record("d1", m);
    });

    test("d2. change a stay's guest count", async ({ page }) => {
      await openDesk(page, device === "phone" ? "" : monthPrefs);
      const m = new Meter(page);
      const sheet = await openStay(page, m, device, "Maya Lin");
      await m.tap(sheet.getByRole("button", { name: "Edit stay" }), "Edit stay");
      const dialog = page.getByRole("dialog", { name: "Edit booking" });
      await guestCountStep(m, dialog);
      await shot(page, `d2-edit-booking-${device}`);
      await m.tap(dialog.getByRole("button", { name: "Save changes" }), "Save changes", { primary: true });
      record("d2", m);
    });

    test("e. cancel an unpaid stay", async ({ page }) => {
      await openDesk(page, device === "phone" ? "" : monthPrefs);
      const m = new Meter(page);
      if (device === "phone") {
        const sheet = await openStay(page, m, device, "Somchai Prasert");
        await m.tap(sheet.getByRole("button", { name: "More booking actions" }), "⋯");
      } else {
        await m.tap(chip(page, "Somchai Prasert"), "Somchai's stay");
        await m.tap(page.getByRole("dialog", { name: "Booking for Somchai Prasert" }).getByRole("button", { name: "More stay actions" }), "⋯");
      }
      await m.tap(page.getByRole("menuitem", { name: "Cancel stay" }), "Cancel stay…");
      const confirm = page.locator("[role=alertdialog]:visible, [role=dialog]:visible").last();
      await shot(page, `e-cancel-${device}`);
      await m.tap(confirm.getByRole("button", { name: "Cancel stay", exact: true }), "Cancel stay", { primary: true });
      await expect.poll(async () => (await calls(page)).some((call) => call.name === "updateBooking" || call.name === "cancelStay")).toBe(true);
      record("e", m);
    });

    test("f. open a stay and take payment (to the checkout hand-off)", async ({ page }) => {
      await openDesk(page, device === "phone" ? "" : monthPrefs);
      const m = new Meter(page);
      if (device === "phone") {
        const sheet = await openStay(page, m, device, "Anna Schmidt");
        await shot(page, `f-stay-sheet-${device}`);
        await m.tap(sheet.getByRole("region", { name: "Balance due" }).getByRole("button", { name: "Take payment", exact: true }), "Take payment", { primary: true });
      } else {
        await m.tap(chip(page, "Anna Schmidt"), "Anna's stay");
        await shot(page, `f-stay-popover-${device}`);
        await m.tap(page.getByRole("dialog", { name: "Booking for Anna Schmidt" }).getByRole("button", { name: /^Take payment/ }), "Take payment", { primary: true });
      }
      await expect(page.locator("[data-route=order]")).toBeVisible();
      record("f", m);
    });
  });
}

/** The guest: the stay attachment, then the name typed again (before). */
async function guestStep(page: Page, m: Meter, dialog: Locator) {
  const suggestion = dialog.getByRole("button", { name: /^Lena Fischer · Tideglass/ });
  const name = dialog.getByLabel(/^Guest name/);
  if (phase !== "before") {
    await m.type(name, "Lena", "Guest name");
    await m.tap(suggestion, "Lena Fischer (in house)");
    return;
  }
  await m.tap(dialog.getByText("Attach to a hotel stay (optional)", { exact: true }), "Attach to a hotel stay");
  await m.type(dialog.getByLabel("Find the stay by guest name, phone, email or code"), "Lena", "Find the stay");
  await m.tap(dialog.getByRole("button", { name: /Lena Fischer/ }), "Lena's stay");
  await m.type(name, "Lena Fischer", "Guest name");
  void page;
}

async function rescheduleSteps(page: Page, m: Meter, sheet: Locator) {
  if (phase === "before") {
    await m.tap(sheet.getByRole("button", { name: "More appointment actions" }), "⋯");
    await m.tap(page.getByRole("menuitem", { name: "Fix time, turnaround or status…" }), "Fix time…");
    await m.tap(page.getByRole("dialog", { name: "Correct" }).getByRole("button", { name: "Date or time" }), "Date or time");
    const dialog = page.getByRole("dialog", { name: /^Reschedule Anna Schmidt/ });
    await m.tap(dialog.getByRole("combobox", { name: "Time" }), "Time");
    await m.tap(page.getByRole("option", { name: /^16:30/ }), "16:30");
    return;
  }
  await m.tap(sheet.getByRole("button", { name: "Reschedule", exact: true }), "Reschedule");
  await m.tap(page.getByRole("dialog", { name: /^Reschedule Anna Schmidt/ }).getByRole("button", { name: "16:30", exact: true }), "16:30");
}

async function guestCountStep(m: Meter, dialog: Locator) {
  if (phase === "before") {
    await m.type(dialog.getByLabel("Guests", { exact: true }), "3", "Guests");
    return;
  }
  await m.tap(dialog.getByRole("button", { name: "Add a guest" }), "+ guest");
}
