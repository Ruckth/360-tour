// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { asTestOwner } from "./testing/staff.test-support";
import { assertCapacity, createBookingRecord, quoteBookableStay } from "./bookings/model";
import { capacityFor, capacityRefusal, staffCapacityLabel } from "./shared/guestCapacity";

const modules = import.meta.glob("./**/*.ts");

const isoInDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const stay = { propertySlug: "pool-villa", guestName: "Guest", guestPhone: "+66812345678", checkIn: isoInDays(30), checkOut: isoInDays(33) };

async function setup(deskExtraGuests?: number) {
  const t = convexTest(schema, modules);
  const propertyId = await t.run((ctx) => ctx.db.insert("properties", {
    slug: "pool-villa", name: "Pool Villa", tagline: "", description: "", pricePerNight: 1_000_000, currency: "THB",
    maxGuests: 4, ...(deskExtraGuests === undefined ? {} : { deskExtraGuests }),
    bedrooms: 2, bathrooms: 2, area: 180, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active",
  }));
  const admin = await asTestOwner(t, { emailVerified: true, email: "owner@example.com", tokenIdentifier: "owner-token" });
  return { t, admin, propertyId };
}

const property = (t: ReturnType<typeof convexTest>, id: Id<"properties">) => t.run(async (ctx) => (await ctx.db.get(id))!);

describe("guest capacity rule", () => {
  it("adds the desk allowance for staff only, and treats unset or invalid values as none", () => {
    expect(capacityFor({ maxGuests: 4, deskExtraGuests: 1 }, { staff: true })).toBe(5);
    expect(capacityFor({ maxGuests: 4, deskExtraGuests: 1 }, { staff: false })).toBe(4);
    expect(capacityFor({ maxGuests: 4 }, { staff: true })).toBe(4);
    expect(capacityFor({ maxGuests: 4, deskExtraGuests: -2 }, { staff: true })).toBe(4);
    expect(capacityFor({ maxGuests: 4, deskExtraGuests: 1.5 }, { staff: true })).toBe(4);
    expect(capacityFor({ maxGuests: 4, deskExtraGuests: 21 }, { staff: true })).toBe(4);
    expect(staffCapacityLabel({ maxGuests: 4, deskExtraGuests: 500 })).toBe("4");
    expect(staffCapacityLabel({ maxGuests: 4, deskExtraGuests: 1 })).toBe("4 + 1 extra");
    expect(staffCapacityLabel({ maxGuests: 4 })).toBe("4");
    expect(capacityRefusal({ maxGuests: 4, deskExtraGuests: 1 }, { staff: true })).toBe("Guest count exceeds max capacity (4 + 1 extra staff can add = 5)");
    expect(capacityRefusal({ maxGuests: 4, deskExtraGuests: 1 }, { staff: false })).toBe("Guest count exceeds max capacity (4)");
  });
});

describe("extra guests staff can add", () => {
  it("lets staff book and edit up to max + extra, and no further", async () => {
    const { t, admin, propertyId } = await setup(1);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guests: 5 });
    expect(await t.run(async (ctx) => (await ctx.db.get(bookingId))?.guests)).toBe(5);
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, checkIn: isoInDays(40), checkOut: isoInDays(42), guests: 6 }))
      .rejects.toThrow("4 + 1 extra staff can add = 5");

    const quoteArgs = { bookingId, propertySlug: stay.propertySlug, checkIn: stay.checkIn, checkOut: stay.checkOut };
    await expect(admin.query(api.bookings.admin.quoteBookingEdit, { ...quoteArgs, guests: 5 })).resolves.toMatchObject({ currency: "THB" });
    await expect(admin.query(api.bookings.admin.quoteBookingEdit, { ...quoteArgs, guests: 6 })).rejects.toThrow("max capacity");
    const edit = { bookingId, propertyId, checkIn: stay.checkIn, checkOut: stay.checkOut, guestName: stay.guestName, guestPhone: stay.guestPhone };
    await admin.mutation(api.bookings.commands.editBooking.editBooking, { ...edit, guests: 3 });
    await admin.mutation(api.bookings.commands.editBooking.editBooking, { ...edit, guests: 5 });
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, { ...edit, guests: 6 })).rejects.toThrow("max capacity");
  });

  it("guest count does not change the price", async () => {
    const { t, admin } = await setup(2);
    const four = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guests: 4 });
    const six = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, checkIn: isoInDays(40), checkOut: isoInDays(43), guests: 6 });
    const totals = await t.run(async (ctx) => [(await ctx.db.get(four))!.total, (await ctx.db.get(six))!.total]);
    expect(totals[1]).toBe(totals[0]);
  });

  it("keeps the website and chat at the maximum", async () => {
    const { t, propertyId } = await setup(2);
    await expect(t.mutation(api.bookings.bookings.create, { ...stay, guests: 5, guestEmail: "web@example.com" })).rejects.toThrow("max capacity (4)");
    const villa = await property(t, propertyId);
    // The concierge's price tool and chat bookings use these without the staff option.
    expect(() => assertCapacity(villa, 5)).toThrow("max capacity (4)");
    await expect(t.run((ctx) => quoteBookableStay(ctx, { ...stay, guests: 5 }))).rejects.toThrow("max capacity (4)");
    await expect(t.run((ctx) => createBookingRecord(ctx, { ...stay, guests: 5, source: "line" }))).rejects.toThrow("max capacity (4)");
    // Staff-owned chat channels (email, SMS) record source 'admin'; only the staff command grants the allowance.
    await expect(t.run((ctx) => createBookingRecord(ctx, { ...stay, guests: 5, source: "admin" }))).rejects.toThrow("max capacity (4)");
    await t.mutation(api.bookings.bookings.create, { ...stay, guests: 4, guestEmail: "web@example.com" });
  });

  it("an unset allowance keeps staff at the maximum", async () => {
    const { admin } = await setup();
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guests: 5 })).rejects.toThrow("Guest count exceeds max capacity (4)");
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guests: 4 });
  });

  it("validates the villa setting, stores 0 as unset, copies it on duplicate and keeps it off public pages", async () => {
    const { t, admin, propertyId } = await setup();
    for (const bad of [-1, 21, 1.5]) {
      await expect(admin.mutation(api.catalog.properties.update, { propertyId, deskExtraGuests: bad }))
        .rejects.toThrow("Extra guests staff can add must be a whole number between 0 and 20");
    }
    await admin.mutation(api.catalog.properties.update, { propertyId, deskExtraGuests: 2 });
    expect((await property(t, propertyId)).deskExtraGuests).toBe(2);

    const copyId = await admin.mutation(api.catalog.adminProperties.duplicate, { propertyId });
    expect((await property(t, copyId)).deskExtraGuests).toBe(2);

    const listed = await t.query(api.catalog.publicProperties.getBySlug, { slug: "pool-villa" });
    expect(listed?.villa).not.toHaveProperty("deskExtraGuests");
    const calendar = await admin.query(api.bookings.admin.listCalendarProperties, {});
    expect(calendar.find((row) => row._id === propertyId)).toMatchObject({ maxGuests: 4, deskExtraGuests: 2 });

    await admin.mutation(api.catalog.properties.update, { propertyId, deskExtraGuests: 0 });
    expect(await property(t, propertyId)).not.toHaveProperty("deskExtraGuests");
  });
});
