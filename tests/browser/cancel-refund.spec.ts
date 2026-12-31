import { expect, test, type Locator, type Page } from "@playwright/test";
import { openDesk } from "./helpers/desk-taps";

/*
 * Cancel, no-show and refunds on the desk fixture (?scenario=cancel): Maya paid ฿10,000 cash and ฿7,000 by card and has two
 * massages, Noah never came, Ken's massage is paid with a package session. "Today" is Thursday 12 Nov 2026.
 */
test.use({ timezoneId: "Asia/Bangkok" });

const calls = (page: Page, name: string) => page.evaluate((wanted) => window.desk.calls().filter((call) => call.name === wanted).map((call) => call.args as Record<string, unknown>), name);
const hotel = `?scenario=cancel&prefs=${encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view: "month", updatedAt: 1 } }))}`;
const shot = async (page: Page, name: string) => { if (process.env.CAPTURE_SCREENSHOTS === "1") await page.screenshot({ path: `test-results/cancel-refund/${name}-${page.viewportSize()!.width}.png`, animations: "disabled" }); };

/** Nothing sticks out sideways, and on a phone every control is a finger tall. */
async function fits(page: Page, dialog: Locator) {
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (page.viewportSize()!.width > 500) return;
  const small = await dialog.locator("button:not([role=switch]):visible, input:not([type=checkbox]):visible").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height < 43.5 && el.getAttribute("aria-hidden") !== "true" && el.textContent !== "Close").map((el) => `${el.textContent || el.id} ${el.getBoundingClientRect().height}`));
  expect(small).toEqual([]);
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test.describe(`${viewport.width}px`, () => {
    test.use({ viewport, hasTouch: viewport.width < 500 });

    test("cancelling a stay takes its massages along and gives each payment back the way it came", async ({ page }) => {
      await openDesk(page, hotel);
      await page.locator("[data-slot=event-calendar-event]", { hasText: "Maya Lin" }).first().click();
      await page.getByRole("dialog", { name: "Booking for Maya Lin" }).getByRole("button", { name: "More stay actions" }).click();
      await page.getByRole("menuitem", { name: "Cancel stay" }).click();
      const dialog = page.getByRole("dialog", { name: "Cancel this stay?" });
      await expect(dialog.getByRole("checkbox", { name: /Aroma oil massage 90.*Ploy/ })).toBeChecked();
      await expect(dialog.getByTestId("paid-bar")).toContainText("Kept ฿17,000");
      await shot(page, "cancel-stay-keep");
      await dialog.getByRole("radio", { name: "Record a refund" }).click();
      await expect(dialog.getByTestId("paid-bar")).toContainText("Goes back ฿17,000 · Cash ฿10,000 · Card ฿7,000");
      // No warning before anybody typed.
      await expect(dialog.getByRole("alert")).toHaveCount(0);
      await dialog.getByRole("textbox", { name: /Give back of Card/ }).fill("5000");
      await expect(dialog.getByTestId("paid-bar")).toContainText("Goes back ฿15,000");
      await dialog.getByRole("checkbox", { name: /Thai massage 60.*Mali/ }).uncheck();
      await dialog.getByRole("button", { name: "Changed plans" }).click();
      await fits(page, dialog);
      // It was 140 words with the money near the bottom; now the bar comes first, also with two payments and two massages.
      const size = await dialog.evaluate((el) => ({ words: (el as HTMLElement).innerText.split(/\s+/).filter((word) => /\w/.test(word)).length, bar: el.querySelector("[data-testid=paid-bar]")!.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop }));
      expect(size.words).toBeLessThanOrEqual(110);
      expect(size.bar).toBeLessThan(150);
      await shot(page, "cancel-stay-refund");
      await dialog.getByRole("button", { name: "Cancel & record refund ฿15,000" }).click();
      await expect(dialog).toHaveCount(0);
      const [args] = await calls(page, "cancelStay");
      expect(args).toMatchObject({ expectedRevision: 1, refunds: [{ paymentId: "pay-maya-cash", method: "cash", amount: 1000000 }, { paymentId: "pay-maya-card", method: "card", amount: 500000 }] });
      expect(args.visits).toHaveLength(1);
    });

    test("a guest who never came is asked about, not shown in house", async ({ page }) => {
      await openDesk(page, hotel);
      const today = page.getByRole("region", { name: "Today" });
      await today.getByRole("button", { name: /Did not arrive/ }).click();
      const list = today.getByRole("list", { name: "Did not arrive" });
      await expect(list).toContainText("Noah Weber");
      await shot(page, "today-did-not-arrive");
      await list.getByRole("button", { name: /no-show/i }).click();
      const dialog = page.getByRole("dialog", { name: "Mark as a no-show?" });
      await dialog.getByRole("radio", { name: "Charge a fee" }).click();
      await expect(dialog).toContainText("Marked now");
      await fits(page, dialog);
      await shot(page, "no-show");
      await dialog.getByRole("radio", { name: "Charge nothing" }).click();
      await dialog.getByRole("button", { name: "Mark as no-show" }).click();
      await expect(dialog).toHaveCount(0);
      expect(await calls(page, "cancelStay")).toMatchObject([{ noShow: true }]);
      expect(await calls(page, "addStayFee")).toEqual([]);
    });

    test("a guest who is here leaves early instead of being cancelled", async ({ page }) => {
      await openDesk(page, hotel);
      await page.locator("[data-slot=event-calendar-event]", { hasText: "Lena Fischer" }).first().click();
      const pop = page.getByRole("dialog", { name: "Booking for Lena Fischer" });
      await pop.getByRole("button", { name: "More stay actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Cancel stay" })).toHaveCount(0);
      await page.keyboard.press("Escape");
      if (!await pop.isVisible()) await page.locator("[data-slot=event-calendar-event]", { hasText: "Lena Fischer" }).first().click();
      await pop.getByRole("button", { name: "Details" }).click();
      await page.getByRole("button", { name: "More booking actions" }).click();
      await page.getByRole("menuitem", { name: "Leaving early" }).click();
      const dialog = page.getByRole("dialog", { name: /Leaving early/ });
      await expect(dialog).toBeVisible();
      await fits(page, dialog);
      await shot(page, "leaving-early");
    });

    test("somebody who does not approve refunds is told so before they try", async ({ page }) => {
      await openDesk(page, `${hotel}&approve=no`);
      const today = page.getByRole("region", { name: "Today" });
      await today.getByRole("button", { name: /Did not arrive/ }).click();
      await today.getByRole("list", { name: "Did not arrive" }).getByRole("button", { name: /no-show/i }).click();
      const noShow = page.getByRole("dialog", { name: "Mark as a no-show?" });
      await expect(noShow.getByRole("button", { name: "Mark as no-show" })).toBeEnabled();
      await expect(noShow.getByRole("radio", { name: "Charge a fee" })).toHaveCount(0);
      await noShow.getByRole("button", { name: "Still coming" }).click();
      const details = async () => {
        await page.locator("[data-slot=event-calendar-event]", { hasText: "Lena Fischer" }).first().click();
        await page.getByRole("dialog", { name: "Booking for Lena Fischer" }).getByRole("button", { name: "Details" }).click();
      };
      await details();
      await page.getByRole("button", { name: "More booking actions" }).click();
      const leaving = page.getByRole("menuitem", { name: /Leaving early/ });
      await expect(leaving).toContainText("Ask someone who approves refunds.");
      await expect(leaving).toBeDisabled();
      await shot(page, "leaving-early-ask");
      await page.keyboard.press("Escape");
      if (!await page.getByRole("button", { name: "Edit stay", exact: true }).isVisible()) await details();
      // The plain edit says the same of a shorter stay, and still takes other changes.
      await page.getByRole("button", { name: "Edit stay", exact: true }).click();
      const edit = page.getByRole("dialog", { name: "Edit booking" }), save = edit.getByRole("button", { name: "Save changes" });
      await expect(save).toBeEnabled();
      await edit.getByTestId("booking-check-in").click();
      await page.locator('[data-day="2026-11-11"] button').click();
      await page.locator('[data-day="2026-11-13"] button').click();
      await expect(edit.getByRole("alert")).toContainText("a lower price needs someone who approves refunds. Ask a manager.");
      await expect(save).toBeDisabled();
      await edit.getByRole("alert").scrollIntoViewIfNeeded();
      await shot(page, "shorter-stay-ask");
    });

    test("a check-in tapped on the wrong stay is taken back, and the stay can be cancelled again", async ({ page }) => {
      await openDesk(page, hotel);
      const lena = page.locator("[data-slot=event-calendar-event]", { hasText: "Lena Fischer" }).first();
      const pop = page.getByRole("dialog", { name: "Booking for Lena Fischer" });
      await lena.click();
      await pop.getByRole("button", { name: "Details" }).click();
      await page.getByRole("button", { name: "Not checked in after all" }).click();
      const dialog = page.getByRole("dialog", { name: /Not checked in/ });
      const save = dialog.getByRole("button", { name: "Take the check-in back" });
      await expect(save).toBeDisabled();
      await dialog.getByRole("button", { name: "Tapped on the wrong stay" }).click();
      await fits(page, dialog);
      await shot(page, "not-checked-in");
      await save.click();
      await expect(dialog).toHaveCount(0);
      expect(await calls(page, "recordStayStatus")).toMatchObject([{ status: "not_checked_in", reason: "Tapped on the wrong stay" }]);
      await page.getByRole("button", { name: "More booking actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Cancel stay" })).toBeVisible();
    });

    test("a massage paid with a package says so and can give the session back", async ({ page }) => {
      await openDesk(page, "?view=staff&scenario=cancel");
      await page.locator("[data-slot=event-calendar-event]", { hasText: "Ken Tanaka" }).first().click();
      await page.getByTestId("open-booking").getByRole("button", { name: "More" }).click();
      await page.getByRole("button", { name: /^Cancel/ }).last().click();
      const why = page.getByRole("dialog", { name: "Cancel this booking" });
      await expect(why).toContainText("It was paid with a session. Next: give it back.");
      await page.waitForTimeout(400);
      await why.getByRole("button", { name: "Guest changed plans" }).click();
      const dialog = page.getByRole("dialog", { name: /^Cancel Thai massage 60/ });
      await expect(dialog).toContainText("Paid with 1 session of Thai 5");
      await dialog.getByRole("radio", { name: "Give the session back" }).click();
      await expect(dialog).toContainText("3 left → 4 left");
      await expect(dialog).toContainText("One more step: Return items opens next and gives the session back.");
      await fits(page, dialog);
      await shot(page, "cancel-massage-session");
    });
  });
}
