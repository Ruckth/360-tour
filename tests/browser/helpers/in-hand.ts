import { expect, type Page } from "@playwright/test";
import { DESK_NOW, DESK_VIEWPORTS, openDesk } from "./desk-taps";

/* What the specs of a booking in the hand do on the desk fixture. */

const HOUR = 3_600_000;
/** This hour today, or `day` days on. */
export const at = (hours: number, day = 0) => DESK_NOW.getTime() + (hours - 10 + day * 24) * HOUR;
export const [NOK, PLOY, MALI, DAO] = ["fxstaff000001", "fxstaff000002", "fxstaff000003", "fxstaff000004"], THAI = "fxsvc000001";
export const bar = (page: Page) => page.getByTestId("in-hand"), main = (page: Page) => page.getByTestId("in-hand-main");
export const said = (page: Page) => bar(page).getByRole("status");
export const place = (page: Page, name: string) => page.locator("[data-empty-place]").and(page.getByRole("button", { name }));
export const held = (page: Page) => page.locator("[data-held-place]");
export const saves = (page: Page, name = "bookTogether") => page.evaluate((name) => window.desk.calls().filter((call) => call.name === name).map((call) => call.args as { key: string; start: number; people: { staffId: string; guestName: string; serviceId: string }[]; makeRoom?: { appointmentId: string; staffId: string } }), name);
export const booked = (page: Page) => page.evaluate(() => window.desk.appointments().filter((one) => one.status === "booked").length);
const viewed = (view: "resource" | "week" | "agenda") => `view=staff&addOns&prefs=${encodeURIComponent(JSON.stringify({ staff: { calendar: "staff", view, updatedAt: 1 } }))}`;

export async function open(page: Page, size: keyof typeof DESK_VIEWPORTS, query = "", view: "resource" | "week" | "agenda" = "resource") {
  await page.setViewportSize(DESK_VIEWPORTS[size]);
  await openDesk(page, `?${viewed(view)}${query}`);
}
export async function hold(page: Page, size: keyof typeof DESK_VIEWPORTS = "ipad", query = "") {
  await open(page, size, query);
  await page.getByRole("button", { name: "New appointment" }).first().click();
  await expect(main(page)).toContainText("10:00 with Ploy");
}
/** From New to the form with every field, for what the bar doesn't do. */
export async function openForm(page: Page) {
  await page.getByRole("button", { name: "New appointment" }).first().click();
  await bar(page).getByRole("button", { name: "How it’s paid, pressure and note" }).click();
  await page.getByRole("button", { name: "Another start time, or work already done…" }).click();
  return page.getByRole("dialog", { name: "New appointment" });
}
export const search = (page: Page) => page.getByRole("searchbox", { name: "Name, phone or villa" });
export const guests = (page: Page) => page.getByRole("dialog", { name: "Guest" });
export async function choose(page: Page, words: string, name: RegExp) {
  await search(page).fill(words);
  await guests(page).getByRole("button", { name }).click();
}
/** Presses a therapist's column at this time, after bringing it into sight. */
export async function tap(page: Page, staffId: string, hour: number) {
  const column = page.locator(`[data-slot=event-calendar-day-column][data-ec-resource=${staffId}]`);
  const y = await column.evaluate((el, hour) => {
    const [from, to] = [Number(el.dataset.ecBoundsStart), Number(el.dataset.ecBoundsEnd)], offset = ((hour * 60 - from) / (to - from)) * el.getBoundingClientRect().height;
    const scroller = el.closest("[data-slot=scroll-area-viewport]")!;
    scroller.scrollTop += el.getBoundingClientRect().top + offset - scroller.getBoundingClientRect().top - scroller.clientHeight / 2;
    return el.getBoundingClientRect().top + offset;
  }, hour);
  const box = (await column.boundingBox())!;
  // For 0.3 s after a booking was pressed the calendar takes no press beside it (event-calendar-dnd.tsx). A robot is that fast.
  await page.waitForTimeout(300);
  await page.mouse.click(box.x + box.width / 2, y + 4);
}
/** Somebody at another desk books this. */
export const somebodyBooks = (page: Page, staffId: string, start: number) =>
  page.evaluate(({ staffId, start, serviceId }) => window.desk.spa((spa) => { spa.add({ staffId: staffId as never, serviceId: serviceId as never, start, guestName: "Other Desk", guestPhone: "" }); }), { staffId, start, serviceId: THAI });
