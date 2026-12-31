import { expect, test, type Page } from "@playwright/test";
import { DESK_NOW, openDesk } from "./helpers/desk-taps";

/* Other booking sites, as staff see them: Today's rows and the Calendar links dialog (site-calendars-fixture.tsx). */
test.use({ timezoneId: "Asia/Bangkok" });
const SIZES = { phone: { width: 390, height: 844 }, computer: { width: 1280, height: 900 } };
const shots = process.env.SITE_CALENDAR_SHOTS;
const shot = async (page: Page, name: string, fullPage = true) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage }); };
const calls = (page: Page) => page.evaluate(() => (window as unknown as { siteCalls: { name: string; args: unknown }[] }).siteCalls);
const open = async (page: Page, query = "") => {
  await page.clock.setFixedTime(DESK_NOW);
  await page.goto(`/tests/browser/site-calendars.html${query}`);
};
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
/** Every button and link a finger must hit. */
const targets = async (page: Page, scope: string) => expect(await page.locator(scope).locator("button:visible, a:visible").evaluateAll((all) =>
  all.filter((one) => one.getBoundingClientRect().height < 44).map((one) => `${one.textContent} ${Math.round(one.getBoundingClientRect().height)}`))).toEqual([]);

for (const [size, viewport] of Object.entries(SIZES)) test.describe(size, () => {
  // Buttons grow to 44 px under a finger.
  test.use({ viewport, hasTouch: size === "phone" });

  test("Today: each thing from another site is a line, and opens where it stands", async ({ page }) => {
    await open(page);
    const section = page.getByRole("region", { name: "Waiting for you" });
    const clash = section.getByRole("button", { name: /Sea Fern Villa: two stays on the same nights/ });
    await expect(clash).toBeVisible();
    await noSidewaysScroll(page);
    if (size === "phone") await targets(page, 'section[aria-label="Waiting for you"]');
    await shot(page, `today-${size}`);

    await clash.click();
    await expect(section.getByRole("link", { name: "Mina Solberg" })).toHaveAttribute("href", /booking=b1/);
    await section.getByRole("button", { name: "Not a problem" }).click();
    await page.getByRole("button", { name: "Hide warning" }).click();
    await expect(clash).toHaveCount(0);

    await section.getByRole("button", { name: "Sea Fern Villa: Booking.com dropped a stay" }).click();
    await section.getByRole("button", { name: "Guest is there" }).click();
    await expect(section.getByText("Is the guest there?", { exact: false })).toHaveCount(0);

    await section.getByRole("button", { name: /on other booking sites/ }).click();
    await section.getByRole("button", { name: "Add name" }).first().click();
    await expect(section.getByLabel("Guest name")).toBeFocused();
    await section.getByLabel("Guest name").fill("Ada Quist");
    await shot(page, `today-name-${size}`);
    await section.getByRole("button", { name: "Save" }).click();
    await expect(section.getByText("Ada Quist")).toBeVisible();
    await section.getByRole("button", { name: /^Done with Airbnb/ }).first().click();
    await expect(section.getByText("Ada Quist")).toHaveCount(0);
    expect((await calls(page)).map((call) => call.name)).toEqual(["allowOverlap", "guestStays", "setName", "seen"]);
  });

  test("Calendar links: each site has its state, its own link and what to look at", async ({ page }) => {
    await open(page, "?view=links");
    const dialog = page.getByRole("dialog", { name: "Calendar links" });
    await expect(dialog.getByText(/Look on Airbnb: “Reserved”/)).toBeVisible();
    await expect(dialog.getByText("6 nights are still closed", { exact: false })).toBeVisible();
    await noSidewaysScroll(page);
    if (size === "phone") await targets(page, '[role="dialog"]');
    await shot(page, `links-${size}`, false);
    await dialog.getByText("Change all links", { exact: true }).first().scrollIntoViewIfNeeded();
    await shot(page, `links-end-${size}`, false);
    await dialog.getByRole("button", { name: "Open the nights" }).click();
    await page.getByRole("button", { name: "Open the nights" }).last().click();
    await expect(dialog.getByText("is removed", { exact: false })).toHaveCount(0);
  });

  test("Add a site: our link there, its link here, and the first read at once", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page, "?view=links&empty");
    const dialog = page.getByRole("dialog", { name: "Calendar links" });
    await dialog.getByRole("button", { name: "Add a site" }).click();
    await dialog.getByRole("button", { name: "Copy our link for Airbnb" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/ical\/export\?token=sample-token&for=airbnb$/);
    await dialog.getByLabel("2. Paste Airbnb’s calendar link here").fill("https://calendar.example.test/new.ics");
    await shot(page, `add-${size}`, false);
    await dialog.getByRole("button", { name: "Connect" }).click();
    await expect(dialog.getByText("Airbnb is connected. 12 nights closed here.")).toBeVisible();
    await shot(page, `added-${size}`, false);
    expect((await calls(page)).map((call) => call.name)).toEqual(["addSource", "syncSource"]);
  });

  const openSiteStay = async (page: Page) => {
    await openDesk(page, `?otherSites&prefs=${encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view: "month", updatedAt: 1 } }))}`);
    await page.locator("[data-slot=event-calendar-event]", { hasText: "Airbnb" }).first().click();
    return page.getByRole("dialog", { name: /Airbnb/ });
  };

  test("the hotel calendar shows a stay from another site, with a link to it and a guest staff add", async ({ page }) => {
    const dialog = await openSiteStay(page);
    await expect(dialog.getByRole("link", { name: "Open on Airbnb" })).toHaveAttribute("target", "_blank");
    await dialog.getByRole("button", { name: "Add guest" }).click();
    await dialog.getByLabel("Guest name").fill("Ada Quist");
    await shot(page, `stay-${size}`, false);
    await dialog.getByRole("button", { name: "Add guest" }).click();
    await expect(page.locator("[data-slot=event-calendar-event]", { hasText: "Ada Quist" }).first()).toBeVisible();
    await shot(page, `calendar-${size}`, false);
  });

  test("the nights of a stay from another site can be opened by hand, though the site still lists them", async ({ page }) => {
    const dialog = await openSiteStay(page);
    await dialog.getByRole("button", { name: "Open the nights" }).click();
    await shot(page, `open-by-hand-${size}`, false);
    await page.getByRole("alertdialog").getByRole("button", { name: "Open the nights" }).click();
    await expect(dialog.getByText("Opened by hand", { exact: false })).toBeVisible();
  });

  test("the New booking picker: passed days grey, today ringed, no phone needed", async ({ page }) => {
    await openDesk(page);
    await page.getByRole("button", { name: "New booking", exact: true }).first().click();
    await page.getByTestId("booking-check-in").click();
    await expect(page.locator('[data-day="2026-11-11"]')).toHaveAttribute("data-disabled", "true");
    await shot(page, `picker-${size}`, false);
    await page.locator('[data-day="2026-11-20"] button').click();
    await page.locator('[data-day="2026-11-23"] button').click();
    const dialog = page.getByRole("dialog", { name: "New booking", exact: true });
    await dialog.getByLabel("Guest name", { exact: true }).fill("Walk In");
    await expect(dialog.getByRole("button", { name: "Create booking", exact: true })).toBeEnabled();
    await shot(page, `new-booking-${size}`, false);
  });
});
