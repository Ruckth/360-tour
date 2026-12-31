import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { DESK_NOW, openDesk } from "./helpers/desk-taps";

/*
 * Bookings that were made somewhere else (booking-desk-fixture.tsx, site-calendars-fixture.tsx): a guest for another
 * site's stay, "Booked through" with an agent's price, a pasted confirmation, and the order of the form on a phone.
 * All names, numbers and texts are made up. `SHOTS_DIR=` keeps pictures.
 */
test.use({ timezoneId: "Asia/Bangkok" });
test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "reduce" }));
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 }, desk: { width: 1440, height: 900 } };
const shots = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  for (const theme of ["light", "dark"]) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.screenshot({ path: `${shots}/${name}-${theme}.png`, animations: "disabled" });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
};
const calls = (page: Page, name: string) => page.evaluate((wanted) => window.desk.calls().filter((call) => call.name === wanted).map((call) => call.args as Record<string, unknown>), name);
const form = (page: Page) => page.getByRole("dialog", { name: "New booking", exact: true });
const month = `prefs=${encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view: "month", updatedAt: 1 } }))}`;
const entry = (page: Page, text: string) => page.locator("[data-slot=event-calendar-event]", { hasText: text }).first();
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
/** Nothing in it is wider than it is, and a finger hits every button. */
const comfortable = async (scope: Locator, touch: boolean) => {
  await fits(scope.page());
  expect(await scope.evaluate((el) => getComputedStyle(el).overflowX === "visible" ? 0 : el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (touch) expect(await scope.locator("button:visible, a:visible, input:visible").evaluateAll((all) => all.filter((one) => {
    const box = one.getBoundingClientRect();
    return box.width > 1 && box.height < 44 && !one.closest("label, [role=radiogroup], [role=group]");
  }).map((one) => `${one.textContent || one.id} ${Math.round(one.getBoundingClientRect().height)}`))).toEqual([]);
};
const axe = async (page: Page, include: string) => {
  const { violations } = await new AxeBuilder({ page }).include(include).analyze();
  expect(violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
};
async function openNew(page: Page, query = "") {
  await openDesk(page, query);
  await page.getByRole("button", { name: "New booking", exact: true }).first().click();
  await expect(form(page).locator("#nb-name")).toBeVisible();
}
async function paste(page: Page, text: string) {
  await form(page).getByRole("button", { name: "Paste booking" }).click();
  await form(page).getByLabel("Text of the confirmation or the chat").fill(text);
  await form(page).getByRole("button", { name: "Fill in", exact: true }).click();
}
const AIRBNB = `Reservation confirmed
Nora Sample arrives Nov 20.
Check-in
Fri, Nov 20
Checkout
Mon, Nov 23
Guests
2 adults, 1 child
You earn
฿21,000.00
Message Nora on Airbnb`;

for (const [size, viewport] of Object.entries(SIZES)) test.describe(size, () => {
  test.use({ viewport, hasTouch: size !== "desk" });

  test("a guest for a stay another site sold: one name is enough, the villa is paid there, Undo gives the stay back", async ({ page }) => {
    await openDesk(page, `?otherSites&${month}`);
    await entry(page, "Airbnb").click();
    const sheet = page.getByRole("dialog", { name: /Airbnb/ });
    await sheet.getByRole("button", { name: "Add guest" }).click();
    await expect(sheet.getByLabel("Guest name")).toBeFocused();
    await expect(sheet.getByText("The villa is paid on Airbnb. Nothing is sent to the guest.")).toBeVisible();
    // One range is one guest here, so its dates aren't asked about.
    await expect(sheet.getByRole("button", { name: /Two guests in a row/ })).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Add guest" })).toBeDisabled();
    await sheet.getByLabel("Guest name").fill("Nora Sample");
    await comfortable(sheet, size !== "desk");
    await shot(page, `add-guest-${size}`);
    await sheet.getByRole("button", { name: "Add guest" }).click();
    expect(await calls(page, "addGuest")).toEqual([{ stayId: "fxsite000001", idempotencyKey: expect.any(String), checkIn: "2026-11-17", checkOut: "2026-11-20", guestName: "Nora Sample", guests: 2 }]);
    const added = page.getByRole("status").filter({ hasText: "Nora Sample added." });
    await expect(added).toBeVisible();
    await expect(entry(page, "Nora Sample")).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).first().click();
    await expect(entry(page, "Airbnb")).toBeVisible();
    await expect(entry(page, "Nora Sample")).toHaveCount(0);
    expect(await calls(page, "undoGuest")).toHaveLength(1);
  });

  test("their stay says Paid on Airbnb and asks for no money", async ({ page }) => {
    await openDesk(page, `?otherSites&siteGuest&${month}`);
    await entry(page, "Nora Sample").click();
    const sheet = page.getByRole("dialog", { name: "Nora Sample", exact: true });
    // On a wide calendar the stay's short card comes first.
    await expect(page.getByText("Paid on Airbnb").first()).toBeVisible();
    if (!await sheet.isVisible()) await page.getByRole("button", { name: "Details" }).click();
    await expect(sheet.getByText("Paid on Airbnb").first()).toBeVisible();
    await expect(sheet.getByText("Booked through").locator("..")).toContainText("Airbnb");
    for (const name of [/Record external payment/, /Take payment/, /payment link/i]) await expect(sheet.getByRole("button", { name })).toHaveCount(0);
    await expect(sheet).not.toContainText(/Unpaid|Payment due|฿0/);
    await comfortable(sheet, size !== "desk");
    await shot(page, `paid-on-${size}`);
  });

  test("New booking: what every booking needs comes first, the rest is one tap away on a phone", async ({ page }) => {
    await openNew(page);
    const dialog = form(page), top = async (selector: string) => (await dialog.locator(selector).boundingBox())!.y;
    if (size === "phone") {
      expect(await top("#nb-name")).toBeLessThan(await top("#nb-phone"));
      expect(await top("#nb-phone")).toBeLessThan(await top("[data-testid=booking-check-in]"));
      expect(await top("[data-testid=booking-check-in]")).toBeLessThan(await top("#nb-villa"));
      expect(await top("#nb-villa")).toBeLessThan(await top("#nb-guests"));
      // All five in one look, before the button that saves.
      const guests = (await dialog.locator("#nb-guests").boundingBox())!;
      expect(guests.y + guests.height).toBeLessThanOrEqual((await dialog.getByRole("button", { name: "Create booking" }).boundingBox())!.y);
      await expect(dialog.getByLabel("Email (optional)")).toBeHidden();
      await expect(dialog.getByText("Heard from")).toBeHidden();
      await comfortable(dialog.locator("fieldset").first(), true);
      await shot(page, `new-booking-${size}`);
      const more = dialog.getByRole("button", { name: /^More/ });
      await more.click();
      await expect(more).toHaveAttribute("aria-expanded", "true");
      // The form scrolls inside its window; the title and the button that saves stay where they are.
      await expect(dialog.getByRole("heading", { name: "New booking" })).toBeInViewport();
      expect(await dialog.evaluate((el) => el.scrollTop)).toBe(0);
    } else await shot(page, `new-booking-${size}`);
    for (const label of ["Email (optional)", "Booked through (optional)", "Coupon code (optional)"]) await expect(dialog.getByLabel(label)).toBeVisible();
    await expect(dialog.getByRole("group", { name: "Heard from (optional)" })).toBeVisible();
    await comfortable(dialog.locator("fieldset").first(), size !== "desk");
    if (size === "phone") await shot(page, "new-booking-more-phone");
    await fits(page);
    await axe(page, "[role=dialog]");
  });

  test("an agent's booking: one box for the agreed price, the reason fills itself", async ({ page }) => {
    await openNew(page);
    const dialog = form(page);
    await dialog.locator("#nb-name").fill("Ivo Sample");
    await page.getByTestId("booking-check-in").click();
    await page.locator('[data-day="2026-11-20"] button').click();
    await page.locator('[data-day="2026-11-23"] button').click();
    if (size === "phone") await dialog.getByRole("button", { name: /^More/ }).click();
    await dialog.getByLabel("Booked through (optional)").click();
    await page.getByRole("option", { name: "Agent" }).click();
    await dialog.getByLabel("Agent’s name (optional)").fill("Sun Trips");
    expect(await dialog.locator("datalist option").evaluateAll((all) => all.map((one) => (one as HTMLOptionElement).value))).toEqual(["Able Tours", "Sun Trips"]);
    await expect(dialog.getByRole("switch", { name: "Custom price" })).toHaveCount(0);
    await dialog.getByLabel("Agreed price (THB) (optional)").fill("9000");
    await expect(dialog.getByText("3 nights = ฿27,000 · Reason: Agreed with Sun Trips")).toBeVisible();
    await expect(dialog.getByLabel("Reason (required)")).toHaveCount(0);
    await shot(page, `agent-${size}`);
    await dialog.getByRole("button", { name: "Create booking" }).click();
    await expect.poll(async () => (await calls(page, "createBooking")).length).toBe(1);
    expect((await calls(page, "createBooking"))[0]).toMatchObject({ bookedThrough: "agent", agentName: "Sun Trips", priceOverride: { total: 2_700_000, reason: "Agreed with Sun Trips" } });
  });

  test("Paste booking fills the form, marks its guesses until they are looked at, and saves nothing", async ({ page }) => {
    await openNew(page);
    const dialog = form(page);
    await paste(page, AIRBNB);
    await expect(dialog.locator("#nb-name")).toHaveValue("Nora Sample");
    await expect(dialog.getByTestId("booking-check-in")).toContainText("20");
    await expect(dialog.getByLabel("Booked through (optional)")).toContainText("Airbnb");
    await expect(dialog.locator("#nb-custom-total")).toHaveValue(/21,?000/);
    await expect(dialog.getByTestId("paste-booking").locator("[aria-live]")).toContainText("Check what is marked.");
    await expect(dialog.getByTestId("paste-booking").locator("textarea")).toHaveCount(0);
    const marked = dialog.locator("[data-guess]"), before = await marked.count();
    expect(before).toBeGreaterThan(0);
    await shot(page, `pasted-${size}`);
    await comfortable(dialog.locator("fieldset").first(), size !== "desk");
    await marked.locator("input").first().click();
    await expect(marked).toHaveCount(before - 1);
    expect(await calls(page, "createBooking")).toEqual([]);
    // The words of the text are nowhere on the page or in the browser's storage.
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]) + document.body.innerText)).not.toContain("You earn");
    await axe(page, "[role=dialog]");
  });

  test("a date that can be read two ways is asked about, never chosen", async ({ page }) => {
    await openNew(page);
    const dialog = form(page);
    await paste(page, "Booking for Ivo Sample, 03/04/2027 to 05/04/2027, 2 guests");
    const ask = dialog.getByRole("group", { name: "The dates can be read two ways. Which are they?" });
    await expect(ask.getByRole("button")).toHaveCount(2);
    await expect(dialog.getByRole("button", { name: "Create booking" })).toBeDisabled();
    await shot(page, `two-ways-${size}`);
    await ask.getByRole("button", { name: /Apr/ }).first().click();
    await expect(ask).toHaveCount(0);
    await expect(dialog.getByTestId("booking-check-in")).toContainText("3 Apr");
    await expect(dialog.getByRole("button", { name: "Create booking" })).toBeEnabled();
  });

  test("Today asks about a guest whose stay the site dropped or moved; nothing happens by itself", async ({ page }) => {
    await page.clock.setFixedTime(DESK_NOW);
    await page.goto("/tests/browser/site-calendars.html?asked");
    const section = page.getByRole("region", { name: "Waiting for you" });
    const gone = section.getByRole("button", { name: /Nora Sample: Airbnb no longer has this stay/ }), moved = section.getByRole("button", { name: /Ivo Sample: Booking.com moved the stay to/ });
    await gone.click();
    await expect(section.getByText("The booking and its nights stay until you decide.", { exact: false })).toBeVisible();
    await shot(page, `asked-${size}`);
    await comfortable(section, size !== "desk");
    await section.getByRole("button", { name: "Cancel booking" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel booking" }).click();
    await expect(gone).toHaveCount(0);
    await moved.click();
    await section.getByRole("button", { name: /^Move to/ }).click();
    await expect(moved).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { siteCalls: { name: string; args: unknown }[] }).siteCalls)).toEqual([
      { name: "answer", args: { bookingId: "g1", answer: "cancel", expectedRevision: 3 } }, { name: "answer", args: { bookingId: "g2", answer: "move", expectedRevision: 1 } },
    ]);
    await fits(page);
  });
});

for (const [size, viewport] of Object.entries(SIZES)) test(`the marketing report has one plain table by "Booked through" (${size})`, async ({ page }) => {
  await page.setViewportSize(viewport);
  await page.goto("/tests/browser/marketing-dashboard.html?case=booked-through");
  const section = page.getByRole("region", { name: "Booked through" });
  await expect(section.getByRole("row")).toHaveText([/^Booked through/, "Direct1238฿456,000", "Airbnb413—", "LINE37฿61,500.50", "Agent · Sun Trips26฿54,000", "Agent12฿18,000", "Not noted941฿123,000", "All31107฿712,500.50"]);
  await fits(page);
  await section.scrollIntoViewIfNeeded();
  await shot(page, `report-${size}`);
  await axe(page, "[aria-labelledby=booked-through]");
});

test("what is typed is never written over by a pasted text", async ({ page }) => {
  await openNew(page);
  const dialog = form(page);
  await dialog.locator("#nb-name").fill("Typed Name");
  await paste(page, AIRBNB);
  await expect(dialog.locator("#nb-name")).toHaveValue("Typed Name");
  await expect(dialog.getByTestId("paste-booking").locator("[aria-live]")).toContainText("Not filled in: name “Nora Sample”.");
});

test("two guests in a row at a site that joins them: each gets their own nights", async ({ page }) => {
  await openDesk(page, `?otherSites&siteJoins&${month}`);
  await entry(page, "Airbnb").click();
  const sheet = page.getByRole("dialog", { name: /Airbnb/ });
  await sheet.getByRole("button", { name: "Add guest" }).click();
  await sheet.getByLabel("Guest name").fill("Nora Sample");
  await sheet.getByRole("button", { name: /Two guests in a row/ }).click();
  await sheet.getByTestId("booking-check-in").click();
  await page.locator('[data-day="2026-11-17"] button').click();
  await page.locator('[data-day="2026-11-18"] button').click();
  await sheet.getByRole("button", { name: "Add guest" }).click();
  await expect(entry(page, "Nora Sample")).toBeVisible();
  // The other nights are still the site's, and the next guest is asked for there.
  await entry(page, "Airbnb").click();
  await expect(sheet.getByText(/Guest: Nora Sample/)).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Add the next guest" })).toBeVisible();
  expect((await calls(page, "addGuest"))[0]).toMatchObject({ checkIn: "2026-11-17", checkOut: "2026-11-18" });
});

test("a guest that can't be added stays typed, and is saved once with the same key", async ({ page }) => {
  await openDesk(page, `?otherSites&addGuestFails&${month}`);
  await entry(page, "Airbnb").click();
  const sheet = page.getByRole("dialog", { name: /Airbnb/ });
  await sheet.getByRole("button", { name: "Add guest" }).click();
  await sheet.getByLabel("Guest name").fill("Nora Sample");
  await sheet.getByRole("button", { name: "Add guest" }).click();
  await expect(sheet.getByRole("alert")).toContainText("These nights were booked meanwhile.");
  await expect(sheet.getByLabel("Guest name")).toHaveValue("Nora Sample");
  await sheet.getByRole("button", { name: "Add guest" }).click();
  await expect(entry(page, "Nora Sample")).toBeVisible();
  const [first, second] = await calls(page, "addGuest");
  expect(second.idempotencyKey).toBe(first.idempotencyKey);
});
