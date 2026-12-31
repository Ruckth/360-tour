import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { openDesk } from "./helpers/desk-taps";

/*
 * The guests of a villa (booking-desk-fixture.tsx, ?register=2: a stay for four, two of them registered): how many are
 * registered and an empty row for each of the others, and a move to another villa that takes them along. `SHOTS_DIR=`
 * keeps pictures.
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
const axe = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
};
/** Maya's stay, as a person gets there: from the list on a phone, from the month on a wider screen. */
async function openStay(page: Page, size: string, more = "") {
  const month = `&prefs=${encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view: "month", updatedAt: 1 } }))}`;
  await openDesk(page, `?register=2${more}${size === "phone" ? "" : month}`);
  await page.locator("[data-slot=event-calendar-event]", { hasText: "Maya Lin" }).first().click();
  if (size !== "phone") await page.getByRole("dialog", { name: "Booking for Maya Lin" }).getByRole("button", { name: "Details" }).click();
  return page.getByRole("dialog", { name: "Maya Lin", exact: true });
}

for (const [size, viewport] of Object.entries(SIZES)) test.describe(size, () => {
  test.use({ viewport, hasTouch: size !== "desk" });

  test("2 of 4 registered, and one tap starts the third guest", async ({ page }) => {
    const sheet = await openStay(page, size);
    const rows = sheet.getByRole("list", { name: "Staying guests" }).getByRole("listitem");
    await expect(sheet.getByText("2 of 4 registered")).toBeVisible();
    await expect(sheet.getByTestId("register-marks").locator("svg")).toHaveCount(4);
    await expect(sheet.getByTestId("register-marks").locator("[data-on]")).toHaveCount(2);
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(2)).toHaveText(/^Guest 3\s*Register$/);
    // The rows are there already, so nothing asks for one more guest.
    await expect(sheet.getByRole("button", { name: "Add staying guest" })).toHaveCount(0);
    const third = sheet.getByRole("button", { name: "Register Guest 3" });
    await third.scrollIntoViewIfNeeded();
    if (size !== "desk") expect((await third.boundingBox())!.height).toBeGreaterThanOrEqual(size === "phone" ? 44 : 32);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await axe(page);
    await shot(page, `register-${size}`);

    await third.click();
    const form = page.getByRole("dialog", { name: "Guest registration" });
    await expect(form).toContainText("Guest 3");
    await form.getByLabel(/Legal name/).fill("Nora Sample");
    await form.getByRole("button", { name: "Confirm registration" }).click();
    await expect(form).toHaveCount(0);
    await expect(sheet.getByText("3 of 4 registered")).toBeVisible();
    // The keyboard is back on the row it came from, and the name stays out of the list.
    await expect(rows.nth(2).getByRole("button", { name: "Edit registration for Guest 3" })).toBeFocused();
    await expect(sheet.getByRole("list", { name: "Staying guests" })).not.toContainText("Nora Sample");
    expect(await calls(page, "addGuest")).toMatchObject([{ number: 3 }]);
  });

  test("another villa takes the registered guests along: villa, money and message are there before Save", async ({ page }) => {
    const sheet = await openStay(page, size);
    await sheet.getByRole("button", { name: "Edit stay" }).click();
    const edit = page.getByRole("dialog", { name: "Edit booking" });
    await expect(edit.getByRole("switch", { name: "Move the registered guests too" })).toHaveCount(0);
    await edit.getByRole("button", { name: /^Villa/ }).or(edit.getByRole("combobox", { name: /^Villa/ })).first().click();
    await page.getByRole("option", { name: /Lagoon Pool Villa/ }).or(page.getByRole("button", { name: /Lagoon Pool Villa/ })).first().click();
    const along = edit.getByRole("switch", { name: "Move the registered guests too" });
    await expect(along).toBeChecked();
    await expect(edit).toContainText("2 guests go to Lagoon Pool Villa. Their details and document numbers stay as they are.");
    await expect(edit).toContainText("Garden Villa → Lagoon Pool Villa");
    await expect(edit).toContainText(/New total ฿36,000\s*\(was ฿25,500/);
    await expect(edit.getByRole("switch", { name: "Email guest about this change" })).toBeVisible();
    await along.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await axe(page);
    await shot(page, `move-${size}`);

    // Without them the stay keeps its villa, and it says what to do first.
    await along.click();
    await expect(edit).toContainText("Then remove them from the guest register first.");
    await expect(edit.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await shot(page, `stay-behind-${size}`);
    await along.click();
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(edit).toHaveCount(0);
    expect(await calls(page, "editBooking")).toMatchObject([{ propertyId: "fxvilla000001", moveGuests: true }]);
    await expect(sheet.getByText("2 of 4 registered")).toBeVisible();
    expect(await calls(page, "openForEdit")).toEqual([]);
  });

  test("a register this person can't open: the stay keeps its villa, and it says who can move it", async ({ page }) => {
    const sheet = await openStay(page, size, "&closed");
    await sheet.getByRole("button", { name: "Edit stay" }).click();
    const edit = page.getByRole("dialog", { name: "Edit booking" });
    await edit.getByRole("button", { name: /^Villa/ }).or(edit.getByRole("combobox", { name: /^Villa/ })).first().click();
    await page.getByRole("option", { name: /Lagoon Pool Villa/ }).or(page.getByRole("button", { name: /Lagoon Pool Villa/ })).first().click();
    const why = edit.getByText("This stay’s guests are on the guest register of a villa you can’t open. Ask somebody who can to move it.");
    await expect(why).toBeVisible();
    await expect(edit.getByRole("switch", { name: "Move the registered guests too" })).toHaveCount(0);
    await expect(edit.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await why.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await axe(page);
    await shot(page, `closed-${size}`);
  });
});
