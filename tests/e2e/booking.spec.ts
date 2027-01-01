import { existsSync } from "node:fs";
import { expect, test } from "./fixtures";
import { localBackend, localBackendAs, signedInBackend } from "./backend";
import { api } from "../../convex/_generated/api";
import { satangToBaht } from "../../convex/shared/money";

test.use({ storageState: { cookies: [], origins: [] } });


function isoDaysFromNow(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

test("@smoke booking flow validates steps and persists the booking and reaches payment", async ({ page, browser }, testInfo) => {
  // Each retry books its own stay, disjoint from guest-completion (47-48, 62-65, 126-128) and secret-link (75+).
  const offset = 92 + 3 * testInfo.retry;
  const checkIn = isoDaysFromNow(offset);
  const checkOut = isoDaysFromNow(offset + 2);
  await page.goto(`/booking?checkin=${checkIn}&nights=2&adults=2&children=0&unit=garden-suite`);

  await expect(page.getByRole("heading", { name: "Reserve your villa" })).toBeVisible();
  // Party size sits with the villa and dates on the first step.
  await expect(page.getByRole("heading", { name: "Guests", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Details & pay", exact: true })).toBeEnabled();

  const addAdult = page.getByRole("button", { name: "Add adult", exact: true });
  const removeAdult = page.getByRole("button", { name: "Remove adult", exact: true });
  const addChild = page.getByRole("button", { name: "Add child", exact: true });
  const removeChild = page.getByRole("button", { name: "Remove child", exact: true });
  const guestTotal = page.getByRole("status").filter({ hasText: "Total guests" });
  await expect(guestTotal).toHaveText("Total guests: 2.");
  await expect(addAdult).toBeDisabled();
  await expect(addChild).toBeDisabled();
  await expect(removeChild).toBeDisabled();
  await removeAdult.click();
  await expect(removeAdult).toBeDisabled();
  await expect(guestTotal).toHaveText("Total guests: 1.");
  await addChild.click();
  await expect(guestTotal).toHaveText("Total guests: 2.");
  await expect(addAdult).toBeDisabled();
  await expect(addChild).toBeDisabled();
  await removeChild.click();
  await expect(removeChild).toBeDisabled();
  await addAdult.click();
  await expect(guestTotal).toHaveText("Total guests: 2.");
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  // One step holds the contact fields, the stay summary and Continue to Pay.
  await expect(page.getByRole("button", { name: "Details & pay", exact: true })).toBeFocused();
  await expect(page.getByRole("heading", { name: "Guest details" })).toBeInViewport();
  const pay = page.getByRole("button", { name: "Continue to Pay" });
  // Nothing filled in yet: Pay goes to the first missing field.
  await pay.click();
  await expect(page.getByLabel("Full name")).toBeFocused();
  await page.getByLabel("Full name").fill("Test Guest");
  await page.getByLabel("Email").fill("guest@example.com");
  await page.getByLabel("Phone / WhatsApp").fill("+66 77 111 222");
  await expect(page.getByTestId("booking-review-property")).toContainText("Mossbell Garden Suite");
  await expect(page.getByTestId("booking-review-dates")).toContainText("2 nights");
  await expect(page.getByTestId("booking-review-guests")).toHaveText("2 guests");
  await expect(page.getByText(/Mossbell Garden Suite, 2 guests, 2 nights/i)).toHaveCount(0);
  await expect(pay).toBeInViewport();
  // The whole amount as shown, never a prefix of it (฿7,650 must not accept ฿7,650.01).
  const shownTotal = (await page.getByTestId("booking-actions-total").textContent())!.match(/Total (฿[\d,]+(?:\.\d+)?)$/)![1];
  await page.locator("#booking-terms-agree").check();
  await pay.click();

  // The pay page verified the new booking's token: its stay and amount due render, not just the heading.
  await expect(page).toHaveURL(/\/booking\/pay\?bookingId=[a-z0-9]+&token=/);
  await expect(page.getByRole("heading", { name: "Confirm payment" })).toBeVisible();
  await expect(page.getByTestId("pay-stay-villa")).toHaveText("Mossbell Garden Suite");
  await expect(page.getByTestId("pay-stay-dates")).toContainText("2 nights");
  await expect(page.getByTestId("pay-stay-guests")).toHaveText("2 guests");
  await expect(page.getByTestId("pay-amount-due")).toHaveText(`Amount due now: ${shownTotal}`);
  // Every guest-payment switch is off by default, card too: the guest is asked to get in touch, and nothing starts a payment.
  await expect(page.getByTestId("no-online-pay")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Choose how to pay" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Bank transfer|Thai QR/ })).toHaveCount(0);

  // The stored booking carries exactly the stay, contact and amount shown, and no coupon.
  const bookingId = new URL(page.url()).searchParams.get("bookingId")!;
  const adminOwner = localBackendAs("OWNER");
  const ownerStatePath = process.env.E2E_OWNER_STATE;
  const ownerContext = adminOwner
    ? null
    : await browser.newContext(
        ownerStatePath && existsSync(ownerStatePath)
          ? { storageState: ownerStatePath }
          : undefined,
      );
  try {
    const owner = adminOwner ?? (await signedInBackend(await ownerContext!.newPage()));
    const stored = await owner.query(api.bookings.admin.getForAdmin, { bookingId });
    expect(stored).toMatchObject({
      guestName: "Test Guest", guestEmail: "guest@example.com", guestPhone: "+6677111222",
      guests: 2, checkIn, checkOut, nights: 2, status: "pending",
    });
    expect(stored?.promotion).toBeUndefined();
    expect(stored!.owed).toBe(stored!.total);
    expect(`฿${satangToBaht(stored!.total).toLocaleString("en-US")}`).toBe(shownTotal);
  } finally {
    await ownerContext?.close();
  }
});

test("booking dates open as a unified start/end range picker", async ({ page }) => {
  const checkIn = isoDaysFromNow(45);
  await page.goto(`/booking?checkin=${checkIn}&nights=2&adults=2&children=0&unit=garden-suite`);

  await page.getByLabel("Check in").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByTestId("booking-range-checkIn")).toBeVisible();
  await expect(page.getByTestId("booking-range-checkOut")).toBeVisible();
  await expect(page.getByTestId("booking-range-checkIn")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("gridcell", { selected: true })).toHaveCount(3);
  await page.keyboard.press("Escape");

  await page.getByLabel("Check out").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByTestId("booking-range-checkIn")).toBeVisible();
  await expect(page.getByTestId("booking-range-checkOut")).toBeVisible();
  await expect(page.getByTestId("booking-range-checkOut")).toHaveAttribute("aria-pressed", "true");
});

test("a retired villa URL selects actual backend inventory", async ({ page }) => {
  // A retired URL slug selects actual available inventory, with no bundled/default villa.
  const inventory = await localBackend().query(api.catalog.properties.list, {});
  expect(inventory.length).toBeGreaterThan(0);
  await page.goto('/booking?unit=retired-villa');
  await expect(page.getByRole('button', { pressed: true }).filter({ hasText: inventory[0].name })).toBeVisible();
});

test("thai booking calendar localizes the month header", async ({ page }) => {
  const checkIn = isoDaysFromNow(35);
  const date = new Date(`${checkIn}T12:00:00`);
  const monthFormat = { month: "long", year: "numeric" } as const;
  await page.goto(`/th/booking?checkin=${checkIn}&nights=2&unit=garden-suite`);

  await page.getByLabel("เช็กอิน").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText(new Intl.DateTimeFormat("th-TH-u-ca-buddhist", monthFormat).format(date), { exact: true })).toBeVisible();
  await expect(page.getByText(new Intl.DateTimeFormat("en-US", monthFormat).format(date), { exact: true })).toHaveCount(0);
});

test("payment and success pages refuse missing access credentials", async ({ page }) => {
  await page.goto("/booking/pay?bookingId=invalid-without-token");
  await expect(page.getByRole("button", { name: "Pay", exact: true })).toBeDisabled();
  await expect(page.getByText(/access token|secure link/i)).toBeVisible();
  await page.goto("/booking/success?bookingId=invalid-without-token");
  await expect(page.getByRole("heading", { name: "Booking not confirmed" })).toBeVisible();
});
