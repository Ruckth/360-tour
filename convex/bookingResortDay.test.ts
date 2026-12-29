// @vitest-environment edge-runtime
import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { resortTodayIso } from './shared/time';
import { demoCode } from './shared/codes';
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
afterEach(() => {
  vi.useRealTimers();
});

async function setup(now: string) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("properties", {
      slug: "villa", name: "Villa", tagline: "", description: "", pricePerNight: 10000, currency: "THB", maxGuests: 4,
      bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active",
    });
  });
  const book = (checkIn: string, checkOut: string) => t.mutation(api.bookings.bookings.create, {
    propertySlug: "villa", guestName: "Guest", guestEmail: "guest@example.com", guestPhone: "+66911111111", checkIn, checkOut, guests: 2,
  });
  return { t, book, admin: await asTestOwner(t, { emailVerified: true, email: "admin@example.com", tokenIdentifier: "admin" }) };
}

describe("public booking uses the resort day (Asia/Bangkok)", () => {
  it("derives today from UTC+7", () => {
    expect(resortTodayIso(Date.parse("2030-01-10T16:59:59Z"))).toBe("2030-01-10");
    expect(resortTodayIso(Date.parse("2030-01-10T17:00:00Z"))).toBe("2030-01-11");
  });

  it("still accepts today one second before Bangkok midnight", async () => {
    const { book } = await setup("2030-01-10T16:59:59Z");
    await expect(book("2030-01-10", "2030-01-11")).resolves.toMatchObject({ bookingId: expect.any(String) });
  });

  it("rejects the previous Bangkok day after midnight, even while the UTC date is unchanged", async () => {
    const { book } = await setup("2030-01-10T18:00:00Z");
    await expect(book("2030-01-10", "2030-01-11")).rejects.toThrow("Check-in date cannot be in the past");
    await expect(book("2030-01-11", "2030-01-12")).resolves.toMatchObject({ bookingId: expect.any(String) });
  });

  it("keeps historical admin entry", async () => {
    const { admin } = await setup("2030-01-10T18:00:00Z");
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, {
      propertySlug: "villa", guestName: "Past", guestPhone: "66911111111", checkIn: "2030-01-01", checkOut: "2030-01-03", guests: 2,
    })).resolves.toBeTruthy();
  });
});

describe("booking codes carry the Bangkok year", () => {
  it("is the new year from 00:00 in Bangkok, while UTC is still in the old one", () => {
    expect(demoCode("CONF", "abc123", Date.parse("2026-12-31T16:59:59Z"))).toBe("CONF-2026-ABC123");
    expect(demoCode("CONF", "abc123", Date.parse("2026-12-31T17:00:00Z"))).toBe("CONF-2027-ABC123");
    expect(demoCode("CONF", "abc123", Date.parse("2027-02-28T18:00:00Z"))).toBe("CONF-2027-ABC123");
  });

  it("never changes a stay’s code when it is worked out again after New Year", async () => {
    const { t, book, admin } = await setup("2026-12-31T05:00:00Z");
    // A web booking holds no code yet: the chat is shown one worked out from the booking.
    const { bookingId } = await book("2026-12-31", "2027-01-03");
    vi.setSystemTime(new Date("2027-01-02T05:00:00Z"));
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: "confirm", notifyGuest: false });
    expect((await t.run((ctx) => ctx.db.get(bookingId)))!.confirmationCode).toBe(`CONF-2026-${bookingId.slice(-6).toUpperCase()}`);
  });
});
