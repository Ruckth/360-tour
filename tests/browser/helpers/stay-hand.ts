import { expect, type Locator, type Page } from "@playwright/test";
import { DESK_VIEWPORTS, openDesk } from "./desk-taps";

/* What the specs of a stay in the hand do on the desk fixture's hotel calendar. */

type Desk = { desk: { calls: () => { name: string; args: Record<string, unknown> }[]; stays: () => Record<string, unknown>[] } };
export const bar = (page: Page) => page.getByTestId("stay-hand"), main = (page: Page) => page.getByTestId("stay-hand-main");
export const moveBar = (page: Page) => page.getByTestId("move-stay"), moveMain = (page: Page) => page.getByTestId("move-stay-main");
/** The one line of whichever bar is there. */
export const said = (page: Page) => page.locator("[data-in-hand]").getByRole("status").first();
export const place = (page: Page, name: string | RegExp) => page.locator("[data-empty-place]").and(page.getByRole("button", { name }));
export const held = (page: Page) => page.locator("[data-held-place]");
export const stay = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}, `) }).first();
export const toast = (page: Page) => page.getByTestId("toast");
export const undo = (page: Page) => toast(page).getByRole("button", { name: "Undo", exact: true });
export const calls = (page: Page, name: string) => page.evaluate((name) => (window as unknown as Desk).desk.calls().filter((call) => call.name === name).map((call) => call.args), name);
export const stays = (page: Page) => page.evaluate(() => (window as unknown as Desk).desk.stays());
/** What stands on the calendar for one guest, without the number that goes up with every save. */
export const booked = async (page: Page, guest: string) => (await stays(page)).filter((one) => one.guestName === guest).map((one) => ({ ...one, revision: undefined }));

export async function openHotel(page: Page, size: keyof typeof DESK_VIEWPORTS | { width: number; height: number } = "ipad", extra = "", view: "resource" | "month" | "agenda" = "resource") {
  await page.setViewportSize(typeof size === "string" ? DESK_VIEWPORTS[size] : size);
  await openDesk(page, `?nights&prefs=${encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view, updatedAt: 1 } }))}${extra}`);
}
export const pressNew = (page: Page) => page.getByRole("button", { name: "New booking", exact: true }).first().click();
/** Types somebody nobody knows yet into the open list of guests. */
export async function newGuest(page: Page, name: string) {
  await page.getByRole("searchbox", { name: "Name, phone or villa" }).fill(name);
  await page.getByRole("button", { name: `Add “${name}” as a new guest` }).click();
  await page.getByRole("dialog", { name: "Guest" }).getByRole("button", { name: "Done" }).click();
}
/** A new stay for Zoe in the hand, at the soonest place. */
export async function holdZoe(page: Page, size: Parameters<typeof openHotel>[1] = "ipad", extra = "", view: Parameters<typeof openHotel>[3] = "resource") {
  await openHotel(page, size, extra, view);
  await pressNew(page);
  await newGuest(page, "Zoe Sample");
  // With more villas (?villas=) another one is free sooner.
  await expect(main(page)).toContainText(extra.includes("villas=") ? /^Book .+ Nov/ : "Book Lagoon Pool Villa");
}
/** Opens one of the bar's choices, by its name for a screen reader. */
export const choice = (within: Locator, name: string) => within.getByRole("button", { name: new RegExp(`^${name}`) });
/** The form with every field, for what the bar doesn't do. */
export async function openBookingForm(page: Page) {
  await page.getByRole("button", { name: "More calendar tools" }).click();
  await page.getByRole("menuitem", { name: /^New booking, all fields/ }).click();
  return page.getByRole("dialog", { name: "New booking", exact: true });
}
/** The card of a stay on the calendar. */
export async function openCard(page: Page, guest: string) {
  await stay(page, guest).click();
  const card = page.getByRole("dialog", { name: `Booking for ${guest}` });
  await expect(card).toBeVisible();
  return card;
}
