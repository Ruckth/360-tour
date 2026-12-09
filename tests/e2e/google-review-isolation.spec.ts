import type { BrowserContext, Page } from "@playwright/test";
import type { ConvexHttpClient } from "convex/browser";
import en from "../../messages/en.json" with { type: "json" };
import { api } from "../../convex/_generated/api";
import { resort } from "../../src/lib/data/resort-config";
import { localBackend, localBackendAs, signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

/**
 * W9: "Read our reviews on Google" is a plain link. With the owner's link switched on, no guest
 * page asks Google for anything (no script, image, frame or prefetch) until the guest taps it:
 * on a direct villa visit and after navigating from the villa to home, booking and a pay link.
 */
const READ = "https://maps.app.goo.gl/e2eW9Fixture";
const WRITE = "https://g.page/r/CE2EW9/review";
// Every Google ccTLD (google.co.th, maps.google.co.uk), plus Google's asset, API, tag, ad and video hosts.
const GOOGLE_HOST = /(^|\.)(google(\.com?)?\.[a-z]{2,3}|google\.com|goo\.gl|g\.page|g\.co|gstatic\.com|googleapis\.com|googleusercontent\.com|googletagmanager\.com|google-analytics\.com|doubleclick\.net|youtube\.com|ytimg\.com)$/;
/** An absence check needs a quiet window after the destination has rendered: mount-time requests can start late. */
const QUIET_MS = 1_500;

test.describe.configure({ mode: "serial" });

type Values = { placeId: string; readUrl: string; writeUrl: string; showLink: boolean };
let ownerContext: BrowserContext | null = null;
let ownerPage: Page | null = null;
let owner: ConvexHttpClient;
let previous: Values | undefined;

async function save(values: Values) {
  if (ownerPage) {
    // The Convex token is short-lived; take a fresh one from the signed-in owner page each time.
    owner.setAuth((await ownerPage.evaluate(() => window.Clerk.session!.getToken({ template: "convex" })))!);
  }
  const { revision, ...saved } = await owner.query(api.settings.googleReviews.get, {});
  await owner.mutation(api.settings.googleReviews.save, { expectedRevision: revision, ...values });
  return saved;
}

test.beforeAll(async ({ browser }) => {
  const adminOwner = localBackendAs("OWNER");
  if (adminOwner) {
    owner = adminOwner;
  } else {
    ownerContext = await browser.newContext();
    ownerPage = await ownerContext.newPage();
    owner = await signedInBackend(ownerPage);
  }
  previous = await save({ placeId: "", readUrl: READ, writeUrl: WRITE, showLink: true });
});

test.afterAll(async () => {
  try {
    if (previous) await save(previous);
  } finally {
    await ownerContext?.close();
  }
});

test("no guest page requests Google while the review link is on, before or after navigating from the villa", async ({ page, context }) => {
  const google: string[] = [];
  // Stub every Google host so a regression is recorded here instead of reaching Google.
  await context.route((url) => GOOGLE_HOST.test(url.hostname), async (route) => {
    google.push(new URL(route.request().url()).hostname);
    await route.fulfill({ status: 204, body: "" });
  });
  // The site header (the villa page also has a breadcrumb navigation).
  const header = page.getByRole("banner");

  await page.goto("/rooms/pool-villa");
  // The villa page's own link; the site footer carries the same link on every guest page (WIRE-1c).
  const link = page.getByRole("main").getByRole("link", { name: new RegExp(en.GoogleReviews.read) });
  const footerLink = page.getByRole("contentinfo").getByRole("link", { name: new RegExp(en.GoogleReviews.read) });
  for (const each of [link, footerLink]) {
    await expect(each).toHaveAttribute("href", READ);
    await expect(each).toHaveAttribute("target", "_blank");
    await expect(each).toHaveAttribute("rel", "noopener noreferrer");
  }
  await page.waitForLoadState("networkidle");
  expect(google, "direct villa visit").toEqual([]);

  // Client-side navigation: waitForLoadState returns at once, so wait for home's own heading, then a quiet window.
  await header.getByRole("link", { name: resort.name, exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1, name: en.Home.sanctuaryTitle })).toBeVisible();
  await page.waitForTimeout(QUIET_MS);
  expect(google, "villa → home").toEqual([]);

  await page.goto("/rooms/pool-villa");
  await expect(link).toBeVisible();
  await header.getByRole("link", { name: en.Nav.book, exact: true }).click();
  await expect(page).toHaveURL(/\/booking\?unit=pool-villa/);
  await expect(page.getByRole("heading", { level: 1, name: en.Booking.reserveTitle })).toBeVisible();
  await page.waitForTimeout(QUIET_MS);
  expect(google, "villa → booking").toEqual([]);

  const checkIn = new Date(Date.now() + 210 * 86_400_000).toISOString().slice(0, 10);
  const checkOut = new Date(Date.now() + 212 * 86_400_000).toISOString().slice(0, 10);
  const { bookingId, accessToken } = await localBackend().mutation(api.bookings.bookings.create, {
    propertySlug: "garden-suite", checkIn, checkOut, guests: 2,
    guestName: "Review Isolation Guest", guestEmail: "review-isolation@example.com", guestPhone: "+66812349210",
  });
  await page.goto("/rooms/pool-villa");
  await expect(link).toBeVisible();
  await page.goto(`/booking/pay?bookingId=${bookingId}&token=${accessToken}`);
  await expect(page.getByTestId("pay-stay-summary")).toBeVisible();
  await expect(footerLink).toHaveAttribute("href", READ);
  await page.waitForLoadState("networkidle");
  expect(google, "villa → pay link").toEqual([]);
});
