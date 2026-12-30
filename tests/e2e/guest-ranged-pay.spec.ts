import th from "../../messages/th.json" with { type: "json" };
import { api } from "../../convex/_generated/api";
import { localBackend, localBackendAs, signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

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

test("a real ranged stay pay link shows the current deposit and terms before Stripe", async ({ page, browser }) => {
  const adminOwner = localBackendAs("OWNER");
  const ownerContext = adminOwner ? null : await browser.newContext(
    process.env.E2E_OWNER_STATE ? { storageState: process.env.E2E_OWNER_STATE } : undefined,
  );
  try {
    const owner = adminOwner ?? (await signedInBackend(await ownerContext!.newPage()));
    const slug = `guest-range-${crypto.randomUUID()}`;
    const propertyId = await owner.mutation(api.catalog.adminProperties.create, { name: "Ranged villa", slug });
    const guest = localBackend();
    const offer = { minimum: 300000, maximum: 450000, deposit: 50000, conditions: "ราคาขึ้นอยู่กับการเข้าใช้สระว่ายน้ำ" };
    try {
      await owner.mutation(api.catalog.properties.update, { propertyId, rangedPrice: offer, currency: "THB" });
      await owner.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: "active" });
      const { bookingId, accessToken } = await guest.mutation(api.bookings.bookings.create, {
        propertySlug: slug, checkIn: isoDaysFromNow(62), checkOut: isoDaysFromNow(65), guests: 2,
        guestName: "Range Guest", guestEmail: `${slug}@example.com`, guestPhone: "+66812345692",
      });
      try {
        const href = `/th/booking/pay?bookingId=${bookingId}&token=${accessToken}`;
        await page.goto(href);
        const pay = page.getByTestId("no-online-pay"); // Card is a ranged stay's one way to pay online, and it is off here.
        await expect(page.getByText(offer.conditions, { exact: true })).toBeVisible();
        await expect(page.getByText(th.Booking.stayPriceRange.replace("{range}", "฿9,000 – ฿13,500"), { exact: true })).toBeVisible();
        await expect(page.getByTestId("pay-amount-due")).toContainText("฿1,500");
        await expect(pay).toBeVisible();
        await page.locator("#payment-terms-agree").check();

        const revised = { ...offer, conditions: "ราคาขึ้นอยู่กับห้องพักและการเข้าใช้สระว่ายน้ำ" };
        await owner.mutation(api.catalog.properties.update, { propertyId, rangedPrice: revised });
        await page.reload();
        await expect(page.getByText(revised.conditions, { exact: true })).toBeVisible();
        await expect(page.getByText(offer.conditions, { exact: true })).toHaveCount(0);
        await expect(page.locator("#payment-terms-agree")).not.toBeChecked();
      } finally {
        const booking = await owner.query(api.bookings.admin.getForAdmin, { bookingId });
        if (booking) await owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: booking.revision, notifyGuest: false });
      }
    } finally {
      await owner.mutation(api.catalog.adminProperties.setStatus, { propertyId, status: "archived" });
    }
  } finally {
    await ownerContext?.close();
  }
});
