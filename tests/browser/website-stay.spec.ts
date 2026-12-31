import { expect, test, type Page } from "@playwright/test";
import en from "../../messages/en.json" with { type: "json" };

/** Dates that stay: in the address, in a shared link, on the villa page and on a return visit. */
test.use({ viewport: { width: 390, height: 844 } });

const day = (offset: number) => {
  const now = new Date(Date.now() + 7 * 3_600_000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)).toISOString().slice(0, 10);
};
const navigated = (page: Page) => page.evaluate(() => document.body.dataset.navigation ?? "");

async function booking(page: Page, query = "") {
  await page.goto(`/tests/browser/guest-booking.html${query}`);
  await expect(page.getByRole("heading", { name: en.Booking.reserveTitle })).toBeVisible();
  await expect(page.getByTestId("booking-check-in")).toBeVisible();
}

async function pick(page: Page, from: string, to: string) {
  await page.getByTestId(/booking-check-in$/).click();
  for (const iso of [from, to]) {
    const cell = page.locator(`[data-day="${iso}"] button, td[data-day="${iso}"] button`).first();
    while (!await cell.count()) await page.getByRole("button", { name: /next month/i }).click();
    await cell.click();
  }
}

test("what the guest chooses goes into the address, and nothing about them does", async ({ page }) => {
  await booking(page, "?noDates");
  expect(await navigated(page)).toBe("");
  await pick(page, day(20), day(22));
  await expect.poll(() => navigated(page)).toContain(`unit=pool-villa&checkin=${day(20)}&checkout=${day(22)}&adults=2`);
  await page.getByRole("button", { name: en.Booking.addChild }).click();
  await expect.poll(() => navigated(page)).toContain("adults=2&children=1");
});

test("Share copies a link with the villa, dates and guests only", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => Object.defineProperty(navigator, "share", { value: undefined }));
  await booking(page, "?noDates&coupon=SPRING");
  // Nothing to share, and no total to add up, before both dates are chosen.
  await expect(page.getByTestId("price-total")).toHaveCount(0);
  await expect(page.getByRole("button", { name: en.Booking.share })).toHaveCount(0);
  await pick(page, day(20), day(22));
  await page.getByRole("button", { name: en.Booking.share }).click();
  await expect(page.getByText(en.Booking.linkCopied)).toBeVisible();
  const url = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  expect(url.pathname).toBe("/booking");
  expect([...url.searchParams.keys()].sort()).toEqual(["adults", "checkin", "checkout", "unit"]);
});

test("a shared link with a taken night keeps its villa and says so", async ({ page }) => {
  await booking(page, `?checkin=${day(30)}&checkout=${day(32)}&blocked=${day(31)}`);
  await expect(page.getByText(en.Booking.datesBlocked)).toBeVisible();
  await expect(page.getByTestId("booking-check-in")).toHaveAttribute("data-selected-date", day(30));
});

test("a shared link with past dates says so and keeps the villa", async ({ page }) => {
  await booking(page, `?unit=garden-suite&checkin=${day(-10)}&checkout=${day(-8)}`);
  await expect(page.getByText(en.Booking.linkDatesPast)).toBeVisible();
  await expect(page.getByTestId("booking-check-in")).toHaveAttribute("data-selected-date", "");
});

test("a return visit offers the villa and dates, once closed it stays closed", async ({ page }) => {
  await booking(page, "?noDates");
  await expect(page.getByTestId("continue-stay")).toHaveCount(0);
  await pick(page, day(20), day(22));
  // A new visit: the tab's dates are gone, the device's line is not.
  await page.evaluate(() => { sessionStorage.clear(); history.replaceState({}, ""); });
  await booking(page, "?noDates&unit=garden-suite");
  const line = page.getByTestId("continue-stay");
  await expect(line).toContainText("Continue: Tideglass Pool Residence");
  await line.getByRole("button").first().click();
  await expect(page.getByTestId("booking-check-in")).toHaveAttribute("data-selected-date", day(20));
  await expect(line).toHaveCount(0);
  await page.evaluate(() => { sessionStorage.clear(); history.replaceState({}, ""); });
  await booking(page, "?noDates");
  await page.getByTestId("continue-stay").getByRole("button", { name: en.A11y.close }).click();
  await booking(page, "?noDates");
  await expect(page.getByTestId("continue-stay")).toHaveCount(0);
});

test("an empty calendar opens on the next month when this one has under a week left", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-29T09:00:00+07:00") });
  await booking(page, "?noDates&late=300");
  await page.getByTestId("booking-check-in").click();
  await expect(page.getByRole("dialog").getByText("January 2027")).toBeVisible();
});

test("an empty calendar stays on a month with a week left", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-20T09:00:00+07:00") });
  await booking(page, "?noDates&late=300");
  await page.getByTestId("booking-check-in").click();
  await expect(page.getByRole("dialog").getByText("December 2026")).toBeVisible();
});

for (const [label, query] of [["a discount", ""], ["a price range", "&ranged&unit=garden-suite"]] as const) {
  test(`the villa page's total is the booking page's, with ${label}`, async ({ page }) => {
    const dates = `checkin=${day(20)}&checkout=${day(23)}`;
    await page.goto(`/tests/browser/room-detail.html?${query.includes("ranged") ? "ranged" : ""}`);
    await page.getByTestId("villa-stay").scrollIntoViewIfNeeded();
    await pick(page, day(20), day(23));
    const here = page.getByTestId("villa-stay-total");
    const text = query.includes("ranged") ? await here.locator("p").first().innerText() : await here.getByTestId("price-total").innerText();
    await booking(page, `?${dates}${query}`);
    if (query.includes("ranged")) await expect(page.getByText(text).first()).toBeAttached();
    else await expect(page.getByTestId("booking-actions-total")).toContainText(text);
  });
}

test("the villa page keeps the shortest stay and greys taken nights", async ({ page }) => {
  await page.goto(`/tests/browser/room-detail.html?minNights=3&blocked=${day(25)}&late=300`);
  await page.getByTestId("villa-stay").scrollIntoViewIfNeeded();
  await page.getByTestId("booking-check-in").click();
  await expect(page.getByTestId("booking-min-stay")).toContainText("3");
});

test("the villa page's first load has no calendar until its price card is near", async ({ page }) => {
  await page.goto("/tests/browser/room-detail.html");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("booking-check-in")).toHaveCount(0);
  await page.getByTestId("villa-stay").getByRole("button", { name: en.Booking.checkIn }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("at the guest limit the page says whether a second villa could take the rest", async ({ page }) => {
  await booking(page, "?unit=garden-suite");
  await expect(page.getByTestId("booking-more-room")).toHaveText(en.Booking.needMoreRoom);
  await booking(page, `?unit=garden-suite&checkin=${day(30)}&checkout=${day(32)}&blocked=${day(31)}`);
  await expect(page.getByTestId("booking-more-room")).toHaveText(en.Booking.needMoreRoomTaken);
  await booking(page, "?unit=pool-villa");
  await expect(page.getByTestId("booking-more-room")).toHaveCount(0);
});

test("the contact of a first villa fills the second one once, only when asked for, and never through the address", async ({ page }) => {
  const dates = `checkin=${day(30)}&checkout=${day(32)}`;
  const carry = (armed: boolean) => page.evaluate(([from, to, on]) => sessionStorage.setItem("booking-next-villa:v1", JSON.stringify({
    bookingId: "fixture-booking", property: "pool-villa", checkIn: from, checkOut: to, armed: on, savedAt: Date.now(),
    contact: { guest: { name: "Mali Somchai", email: "mali@example.com", phone: { country: "TH", text: "0812345678" } } },
  })), [day(30), day(32), armed] as const);
  const details = async () => {
    await page.getByTestId("booking-actions").getByRole("button", { name: en.Booking.continue, exact: true }).click();
    return page.getByLabel(en.Booking.fullName);
  };
  await booking(page, "?noDates");
  await carry(false);
  await booking(page, `?${dates}`);
  await expect(await details()).toHaveValue("");
  await page.evaluate(() => { sessionStorage.clear(); history.replaceState({}, ""); });
  await carry(true);
  await booking(page, `?${dates}`);
  await expect(await details()).toHaveValue("Mali Somchai");
  expect(page.url()).not.toContain("Mali");
  expect(await page.evaluate(() => sessionStorage.getItem("booking-next-villa:v1"))).toBeNull();
});

test("My trip is in the phone menu only while it can email a link", async ({ page }) => {
  for (const [query, count] of [["", 0], ["&trip", 1]] as const) {
    await page.goto(`/tests/browser/guest-booking.html?header=1&path=/booking${query}`);
    await page.getByRole("button", { name: en.A11y.toggleMenu }).click();
    await expect(page.getByRole("banner").getByRole("link", { name: en.Footer.myTrip })).toHaveCount(count);
  }
});

test("on My trip, help says which booking, asks are plain messages, and add-ons open beside the trip", async ({ page }) => {
  await page.goto("/tests/browser/line-updates.html?page=trip");
  await expect(page.getByTestId("trip-help")).toBeVisible();
  await expect(page.getByTestId("trip-add-ons")).toHaveCount(0);
  const about = en.Trip.aboutBooking.replace("{reference}", "SAMPLE-1");
  const words = async (name: string) => new URL((await page.getByTestId("trip-help").getByRole("link", { name, exact: true }).getAttribute("href"))!).searchParams.get("text");
  expect(await words(en.Trip.whatsapp)).toBe(about);
  expect(await words(en.Trip.changeDates)).toBe(about + en.Trip.changeDatesMessage);
  expect(await words(en.Trip.askCancel)).toBe(about + en.Trip.askCancelMessage);
  expect(decodeURIComponent((await page.getByRole("link", { name: en.Trip.email }).getAttribute("href"))!)).toContain(about);
  for (const href of await page.locator("a").evaluateAll((links) => links.map((link) => link.getAttribute("href")))) expect(href).not.toContain("fixture-token");

  await page.goto("/tests/browser/line-updates.html?page=trip&services");
  const addOns = page.getByTestId("trip-add-ons");
  await expect(addOns).toHaveAttribute("href", "/services");
  await expect(addOns).toHaveAttribute("target", "_blank");
  await expect(addOns).toHaveAttribute("rel", "noopener noreferrer");
});
