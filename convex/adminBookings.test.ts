import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { addTestDateBlock } from './testing/dateBlocks.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
// @vitest-environment edge-runtime

import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./bookings/payments/config', async original => ({ ...await original<typeof import('./bookings/payments/config')>(), cardOfferedTo: async () => true }));

const modules = import.meta.glob("./**/*.ts");
const adminEmail = "admin@example.com";

function isoInDays(days: number) {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

const checkIn = isoInDays(30);
const checkOut = isoInDays(33);
const stay = {
  propertySlug: "pool-villa",
  guestName: "Rugby",
  guestPhone: "66956823432",
  checkIn,
  checkOut,
  guests: 2,
};

async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("properties", {
      slug: "pool-villa",
      name: "Pool Villa",
      tagline: "Private stay",
      description: "A private villa for testing.",
      pricePerNight: 1000000,
      currency: "THB",
      maxGuests: 4,
      bedrooms: 2,
      bathrooms: 2,
      area: 180,
      images: [],
      amenities: [],
      tourRoomIds: [],
      directDiscountPercent: 1500,
      status: "active",
    });
  });
  const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
  return { t, admin };
}

it("keeps resort calendar, booking search and destination records out of other branch desks", async () => {
  const { t, admin } = await setup();
  const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
  const actors = [
    { email: "resort@example.com", tokenIdentifier: "resort", emailVerified: true },
    { email: "other@example.com", tokenIdentifier: "other", emailVerified: true },
  ] as const;
  await t.run(async (ctx) => {
    const branchIds = [await seedTestBranch(ctx), await seedTestBranch(ctx, "other")];
    for (const [index, { email, tokenIdentifier }] of actors.entries()) {
      await ctx.db.insert("staffGrants", {
        email, tokenIdentifier, role: "manager", branchIds: [branchIds[index]],
        createdAt: 0, updatedAt: 0, updatedByEmail: adminEmail,
      });
    }
  });
  const resort = t.withIdentity(actors[0]);
  const other = t.withIdentity(actors[1]);
  const args = { from: checkIn, to: checkOut, bookingsOnly: true };
  const query = { query: stay.guestName };
  expect((await resort.query(api.bookings.admin.listForAdmin, args)).bookings.map(row => row._id)).toEqual([bookingId]);
  expect((await resort.query(api.bookings.admin.findStays, query)).stays.map(row => row._id)).toEqual([bookingId]);
  // A page opened before the release draws the plain list.
  expect((await resort.query(api.bookings.admin.searchBookings, query)).map(row => row._id)).toEqual([bookingId]);
  expect(await other.query(api.bookings.admin.searchBookings, query)).toEqual([]);
  expect(await resort.query(api.bookings.admin.getForAdmin, { bookingId })).toMatchObject({ _id: bookingId });
  expect((await other.query(api.bookings.admin.listForAdmin, args)).bookings).toEqual([]);
  expect((await other.query(api.bookings.admin.findStays, query)).stays).toEqual([]);
  expect(await other.query(api.bookings.admin.getForAdmin, { bookingId })).toBeNull();
  const lookup = api.bookings.admin.searchAttachableStays;
  const onCheckout = { ...query, date: checkOut };
  // Same guest, newer rows, and a cancelled stay must not crowd the eligible row out of the results.
  await t.run(async (ctx) => {
    const original = (await ctx.db.get(bookingId))!;
    const { _id, _creationTime, ...row } = original;
    void _creationTime;
    for (let i = 0; i < 25; i++) {
      await ctx.db.insert("bookings", { ...row, checkIn: "2099-01-01", checkOut: "2099-01-02" });
    }
    await ctx.db.insert("bookings", { ...row, status: "cancelled" });
    await ctx.db.patch(_id, { stayStatus: "checked_out" });
  });
  expect(await resort.query(lookup, onCheckout)).toMatchObject({
    stays: [{ _id: bookingId, villaName: "Pool Villa", status: "checked_out" }],
    limited: false,
  });
  expect(await other.query(lookup, onCheckout)).toEqual({ stays: [], limited: false });

});

it("finds an eligible stay by exact code beyond the bounded date scan", async () => {
  const { t, admin } = await setup();
  const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
  const code = await t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get(bookingId))!;
    void _creationTime;
    for (let i = 0; i < 513; i++) {
      await ctx.db.insert("bookings", { ...row, guestName: "Other guest", confirmationCode: undefined });
    }
    await ctx.db.patch(_id, { checkOut: "2099-02-01" });
    return row.confirmationCode!;
  });
  const lookup = api.bookings.admin.searchAttachableStays;
  expect(await admin.query(lookup, { date: checkOut, query: stay.guestName })).toEqual({ stays: [], limited: true });
  expect(await admin.query(lookup, { date: checkOut, query: code.toLowerCase() })).toMatchObject({
    stays: [{ _id: bookingId }],
    limited: false,
  });
  expect(await admin.query(lookup, { date: "2099-02-02", query: code })).toEqual({ stays: [], limited: false });
});

async function bookedDates(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("availability").collect()).filter((a) => a.status === "booked").length,
  );
}

async function attachCheckout(t: ReturnType<typeof convexTest>, bookingId: Id<'bookings'>, accessToken: string, sessionId: string, expiresAt: number) {
  const { request } = await t.mutation(internal.bookings.payments.stripe.beginCheckout, { bookingId, accessToken, siteUrl: 'https://example.com' });
  if (!request) throw new Error('Expected a new checkout request');
  await t.mutation(internal.bookings.payments.stripe.saveCheckoutSession, {
    bookingId, accessToken, sessionId, url: 'https://checkout.stripe.com/example', expiresAt,
    attempt: request.attempt, total: request.total, currency: request.currency, checkIn: request.checkIn, checkOut: request.checkOut,
  });
}

describe("Stripe checkout confirmation", () => {
  it("marks the matched checkout paid + confirmed and blocks the dates", async () => {
    const { t } = await setup();
    const { bookingId, accessToken } = await t.mutation(api.bookings.bookings.create, {
      ...stay,
      guestEmail: "guest@example.com",
    });
    await attachCheckout(t, bookingId, accessToken, 'cs_test_1', Date.now() + 1000);
    const amountTotal = await t.run(async ctx => (await ctx.db.get(bookingId))!.total);
    await t.mutation(internal.bookings.payments.stripe.completeCheckout, { bookingId, sessionId: "cs_test_1", amountTotal, currency: "thb", paymentIntentId: "pi_test_1" });
    const paid = await t.run(async ctx => await ctx.db.get(bookingId));
    expect(paid).toMatchObject({ paymentStatus: "paid", status: "confirmed", paymentMethod: "stripe" });
    expect(paid?.confirmationCode).toBeTruthy();
    expect(await bookedDates(t)).toBe(3);
  });

  it("rejects a different checkout session", async () => {
    const { t } = await setup();
    const { bookingId } = await t.mutation(api.bookings.bookings.create, {
      ...stay,
      guestEmail: "guest@example.com",
    });

    await expect(
      t.mutation(internal.bookings.payments.stripe.completeCheckout, { bookingId, sessionId: "wrong", amountTotal: 850000, currency: "thb", paymentIntentId: "pi_test_wrong" }),
    ).rejects.toThrow("Checkout session mismatch");
  });
});

describe("admin bookings", () => {
  it("rejects signed-in non-admin access to guest data", async () => {
    const { t } = await setup();
    const { bookingId } = await t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: "guest@example.com" });
    const visitor = t.withIdentity({ emailVerified: true, email: "visitor@example.com", tokenIdentifier: "visitor-token" });
    await expect(visitor.query(api.bookings.bookings.getById, { id: bookingId })).rejects.toThrow("Not authorized");
    await expect(visitor.query(api.messaging.leads.list, { paginationOpts: { numItems: 10, cursor: null } })).rejects.toThrow("Not authorized");
  });

  it("requires an admin", async () => {
    const { t } = await setup();
    await expect(
      t.query(api.bookings.admin.listForAdmin, { from: checkIn, to: checkOut }),
    ).rejects.toThrow();
    await expect(t.mutation(api.bookings.commands.createBooking.createBooking, stay)).rejects.toThrow();
  });

  it("creates, lists, confirms and cancels a booking", async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);

    const inRange = await admin.query(api.bookings.admin.listForAdmin, {
      from: isoInDays(31),
      to: isoInDays(60),
    });
    expect(inRange.bookings).toHaveLength(1);
    expect(inRange.bookings[0]).toMatchObject({ source: "admin", status: "pending" });

    const outOfRange = await admin.query(api.bookings.admin.listForAdmin, {
      from: checkOut,
      to: isoInDays(60),
    });
    expect(outOfRange.bookings).toHaveLength(0);

    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: "confirm" });
    expect(await bookedDates(t)).toBe(3);
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, stay)).rejects.toThrow(
      "no longer available",
    );

    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: "cancel" });
    expect(await bookedDates(t)).toBe(0);
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, stay)).resolves.toBeTruthy();
  });
  it("replays manual booking creation after a lost response without duplicating a stay or notification", async () => {
    const { t, admin } = await setup();
    const input = { ...stay, confirmed: true, notifyGuest: false, idempotencyKey: 'manual-booking-attempt' };
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, input);
    const before = await t.run(ctx => ctx.db.get(bookingId));
    expect(await admin.mutation(api.bookings.commands.createBooking.createBooking, input)).toBe(bookingId);
    expect(await t.run(ctx => ctx.db.get(bookingId))).toEqual(before);
    expect(await t.run(ctx => ctx.db.query('bookings').collect())).toHaveLength(1);
    expect(await t.run(ctx => ctx.db.query('bookingCreateAttempts').collect())).toHaveLength(1);
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, { ...input, guestName: 'Changed' })).rejects.toThrow('already created');
  });

  it("marks a booking paid", async () => {
    const { admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: "markPaid" });

    const { bookings } = await admin.query(api.bookings.admin.listForAdmin, { from: checkIn, to: checkOut });
    expect(bookings[0]).toMatchObject({ paymentStatus: "paid", status: "confirmed", paymentMethod: "admin" });
  });

  it("cancels a paid booking keeping its recorded payment", async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestEmail: "guest@example.com" });
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: "markPaid" });
    expect(await bookedDates(t)).toBe(3);

    // Cancelling no longer implies a refund: the money is kept until a refund is recorded.
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: "cancel" });
    const kept = await t.run(ctx => ctx.db.get(bookingId));
    expect(kept).toMatchObject({ status: "cancelled", paymentStatus: "paid", amountPaid: 2550000 });
    expect(kept?.cancellationEmailQueuedAt).toEqual(expect.any(Number));
    expect(await bookedDates(t)).toBe(0);


  });

  it("rejects draft and archived properties for admin bookings", async () => {
    const { t, admin } = await setup();
    const propertyId = await t.run(async ctx => (await ctx.db.query("properties").first())!._id);
    for (const status of ["draft", "archived"] as const) {
      await t.run(ctx => ctx.db.patch(propertyId, { status }));
      await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, stay))
        .rejects.toThrow("Property is not available for booking");
    }
  });
});

async function propertyIdOf(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => (await ctx.db.query("properties").collect()).find((p) => p.slug === "pool-villa")!._id);
}

async function addVilla(t: ReturnType<typeof convexTest>, slug: string, pricePerNight: number) {
  return await t.run(async (ctx) =>
    await ctx.db.insert("properties", {
      slug, name: slug, tagline: "", description: "", pricePerNight, currency: "THB", maxGuests: 2,
      bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [],
      directDiscountPercent: 0, status: "active",
    }),
  );
}

async function heldNights(t: ReturnType<typeof convexTest>, bookingId: Id<"bookings">) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("availability").collect()).filter((a) => a.bookingId === bookingId).map((a) => a.date).sort(),
  );
}

describe("create as confirmed", () => {
  it("holds the dates immediately", async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    expect((await t.run((ctx) => ctx.db.get(bookingId)))?.status).toBe("confirmed");
    expect(await heldNights(t, bookingId)).toHaveLength(3);
  });

  it("exempts admin-created pending bookings from the 24h expiry", async () => {
    const { t, admin } = await setup();
    const adminBooking = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    const { bookingId: webBooking } = await t.mutation(api.bookings.bookings.create, {
      ...stay, checkIn: isoInDays(40), checkOut: isoInDays(42), guestEmail: "guest@example.com",
    });
    const old = Date.now() - 25 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      await ctx.db.patch(adminBooking, { createdAt: old });
      await ctx.db.patch(webBooking, { createdAt: old, unpaidHoldExpiresAt: old + 30 * 60_000 });
    });
    expect(await t.mutation(internal.bookings.maintenance.expirePending, {})).toBe(1);
    expect((await t.run((ctx) => ctx.db.get(adminBooking)))?.status).toBe("pending");
    expect((await t.run((ctx) => ctx.db.get(webBooking)))?.status).toBe("cancelled");
  });
});

describe("editBooking", () => {
  const edit = (bookingId: Id<"bookings">, propertyId: Id<"properties">, overrides: Partial<typeof stay & { guestEmail: string }> = {}) => {
    const { checkIn, checkOut, guests, guestName, guestPhone, guestEmail } = { ...stay, guestEmail: "guest@example.com", ...overrides };
    return { bookingId, propertyId, checkIn, checkOut, guests, guestName, guestPhone, guestEmail };
  };

  it('rejects moving a paid booking into a different currency', async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'markPaid' });
    const usdVilla = await addVilla(t, 'usd-villa', 50000);
    await t.run(ctx => ctx.db.patch(usdVilla, { currency: 'USD' }));
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, usdVilla))).rejects.toThrow('different currency');
    expect((await t.run(ctx => ctx.db.get(bookingId)))?.currency).toBe('THB');
  });

  it("moves the held dates and recomputes the price", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    await admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, propertyId, { checkIn: isoInDays(50), checkOut: isoInDays(54), guestName: "Rugby B" }));
    // 4 nights x 10,000 with the 15% direct discount.
    expect(await t.run((ctx) => ctx.db.get(bookingId))).toMatchObject({
      checkIn: isoInDays(50), checkOut: isoInDays(54), nights: 4, subtotal: 4000000, discountAmount: 600000, total: 3400000, guestName: "Rugby B",
    });
    expect(await heldNights(t, bookingId)).toEqual([isoInDays(50), isoInDays(51), isoInDays(52), isoInDays(53)]);
    const scheduled = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((job) => job.name));
    expect(scheduled.some((name) => name.includes("sendBookingUpdated"))).toBe(true);
    // The old dates are free again.
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true })).resolves.toBeTruthy();
  });

  it("does not reprice guest-detail-only edits", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await t.run((ctx) => ctx.db.patch(propertyId, { pricePerNight: 9999900 }));
    await admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, propertyId, { guestPhone: "+66 1" }));
    expect(await t.run((ctx) => ctx.db.get(bookingId))).toMatchObject({ total: 2550000, guestPhone: "+66 1" });
  });

  it("moves a booking to another villa", async () => {
    const { t, admin } = await setup();
    const other = await addVilla(t, "garden-villa", 500000);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    await admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, other));
    expect(await t.run((ctx) => ctx.db.get(bookingId))).toMatchObject({ propertyId: other, total: 1500000 });
    const rows = await t.run(async (ctx) => (await ctx.db.query("availability").collect()).filter((a) => a.bookingId === bookingId));
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.propertyId === other)).toBe(true);
  });

  it("refuses overlaps with other bookings and blocks but not with itself", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const first = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    const second = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, checkIn: checkOut, checkOut: isoInDays(36), confirmed: true });
    // Shifting by one night only overlaps its own nights.
    await admin.mutation(api.bookings.commands.editBooking.editBooking, edit(second, propertyId, { checkIn: isoInDays(34), checkOut: isoInDays(37) }));
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, edit(second, propertyId, { checkIn: isoInDays(32), checkOut: isoInDays(35) })))
      .rejects.toThrow("no longer available");
    await addTestDateBlock(admin, { propertyId, start: isoInDays(40), end: isoInDays(42), reason: "Owner stay" });
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, edit(first, propertyId, { checkIn: isoInDays(39), checkOut: isoInDays(41) })))
      .rejects.toThrow("blocked");
    // Failed edits keep the original nights held.
    expect(await heldNights(t, first)).toEqual([isoInDays(30), isoInDays(31), isoInDays(32)]);
  });

  it("enforces capacity and active villas", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, propertyId, { guests: 9 }))).rejects.toThrow("max capacity");
    const draft = await addVilla(t, "draft-villa", 10000);
    await t.run((ctx) => ctx.db.patch(draft, { status: "draft" }));
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, draft))).rejects.toThrow("not available");
  });

  it("keeps the amount paid on paid bookings so the balance shows", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: "markPaid" });
    await admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, propertyId, { checkOut: isoInDays(34) }));
    const detail = await admin.query(api.bookings.admin.getForAdmin, { bookingId });
    expect(detail).toMatchObject({ paymentStatus: "paid", total: 3400000, amountPaid: 2550000 });
    expect(detail?.accessToken).toBeUndefined();
    expect(await heldNights(t, bookingId)).toHaveLength(4);
  });

  it("refuses edits while a Stripe checkout is live and clears a stale one", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const { bookingId, accessToken } = await t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: "guest@example.com" });
    await attachCheckout(t, bookingId, accessToken, 'cs_live', Date.now() + 60_000);
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, propertyId, { checkOut: isoInDays(34) })))
      .rejects.toThrow("Stripe checkout open");
    await t.run((ctx) => ctx.db.patch(bookingId, { stripeCheckoutExpiresAt: Date.now() - 1 }));
    await admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, propertyId, { checkOut: isoInDays(34) }));
    const edited = await t.run((ctx) => ctx.db.get(bookingId));
    expect(edited?.stripeCheckoutSessionId).toBeUndefined();
    expect(edited?.stripeCheckoutUrl).toBeUndefined();
    expect(edited?.total).toBe(3400000);
    // The guest's base hold remains active even after the checkout expires.
    expect(await heldNights(t, bookingId)).toHaveLength(4);
  });

  it("is read-only once cancelled", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: "cancel" });
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, edit(bookingId, propertyId))).rejects.toThrow("read-only");
  });
});

describe("deleteBooking", () => {
  it("deletes unpaid test bookings and clears the chat references", async () => {
    const { t, admin } = await setup();
    const sessionId = await t.run((ctx) => ctx.db.insert("conversations", { channel: "web", createdAt: Date.now() }));
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await t.run(async (ctx) => {
      await ctx.db.patch(bookingId, { chatSessionId: sessionId });
      await ctx.db.patch(sessionId, {
        pendingBookingQuote: { ...stay, nights: 3, total: 2550000, currency: "THB", createdAt: Date.now(), bookingId },
        pendingCancellation: { bookingId, createdAt: Date.now() },
      });
    });
    await admin.mutation(api.bookings.commands.deleteBooking.deleteBooking, { bookingId });
    expect(await t.run((ctx) => ctx.db.get(bookingId))).toBeNull();
    const session = await t.run((ctx) => ctx.db.get(sessionId));
    expect(session?.pendingBookingQuote).toBeUndefined();
    expect(session?.pendingCancellation).toBeUndefined();
  });

  it("refuses confirmed, paid and Stripe bookings", async () => {
    const { t, admin } = await setup();
    const confirmed = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    await expect(admin.mutation(api.bookings.commands.deleteBooking.deleteBooking, { bookingId: confirmed })).rejects.toThrow("Only unpaid");
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: confirmed, action: "markPaid" });
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: confirmed, action: "cancel" });
    await expect(admin.mutation(api.bookings.commands.deleteBooking.deleteBooking, { bookingId: confirmed })).rejects.toThrow("Only unpaid");
    const stripe = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await t.run((ctx) => ctx.db.patch(stripe, { status: "cancelled", stripePaymentIntentId: "pi_1" }));
    await expect(admin.mutation(api.bookings.commands.deleteBooking.deleteBooking, { bookingId: stripe })).rejects.toThrow("Only unpaid");
    const cancelled = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: cancelled, action: "cancel" });
    await admin.mutation(api.bookings.commands.deleteBooking.deleteBooking, { bookingId: cancelled });
    expect(await t.run((ctx) => ctx.db.get(cancelled))).toBeNull();
    await expect(t.mutation(api.bookings.commands.deleteBooking.deleteBooking, { bookingId: stripe })).rejects.toThrow();
  });

  it('keeps bookings with more than 50 service appointments intact', async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await t.run(async ctx => {
      const staffId = await ctx.db.insert('staff', { name: 'Staff', role: 'Spa', color: '#fff', status: 'active', workingHours: [], breaks: [], createdAt: 0, updatedAt: 0 });
      const serviceId = await ctx.db.insert('services', { slug: 'spa', name: 'Spa', description: '', category: 'spa', durationMin: 60, bufferMin: 0, price: 10000, currency: 'THB', staffIds: [staffId], status: 'active', createdAt: 0, updatedAt: 0 });
      for (let i = 0; i < 51; i++) await insertFixture(ctx, 'appointments', { serviceId, staffId, start: i, end: i + 1, blockedUntil: i + 1, guestName: 'Guest', guestPhone: '123', bookingId, source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 10000, currency: 'THB', confirmationCode: `SPA${i}`, accessToken: 'test', createdAt: 0 });
    });
    await expect(admin.mutation(api.bookings.commands.deleteBooking.deleteBooking, { bookingId })).rejects.toThrow('more than 50 service appointments');
    expect(await t.run(ctx => ctx.db.get(bookingId))).not.toBeNull();
  });
});

describe("date blocks", () => {

  it('rejects a batch over 1,500 villa nights before writing blocks', async () => {
    const { t, admin } = await setup();
    const villas = [await propertyIdOf(t)];
    for (let i = 0; i < 4; i++) villas.push(await addVilla(t, `villa-${i}`, 500000));
    await expect(admin.mutation(api.bookings.calendar.addDateBlocks.addDateBlocks, { propertyIds: villas, start: isoInDays(30), end: isoInDays(331), reason: 'Maintenance' })).rejects.toThrow('fewer villas or a shorter range');
    expect(await t.run(ctx => ctx.db.query('dateBlocks').collect())).toEqual([]);
  });
  it("adds, edits and removes a block that stops bookings", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const blockId = await addTestDateBlock(admin, { propertyId, start: checkIn, end: checkOut, reason: "  Maintenance " });
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, stay)).rejects.toThrow("blocked");
    let listed = await admin.query(api.bookings.admin.listForAdmin, { from: checkIn, to: checkOut });
    expect(listed.dateBlocks).toEqual([{ _id: blockId, propertyId, start: checkIn, end: checkOut, reason: "Maintenance" }]);
    expect(listed.blocks).toHaveLength(0);

    const expected = { propertyId, start: checkIn, end: checkOut, reason: "Maintenance" };
    await admin.mutation(api.bookings.calendar.updateDateBlock.updateDateBlock, { blockId, propertyId, start: checkOut, end: isoInDays(35), reason: "Owner stay", expected });
    await expect(admin.mutation(api.bookings.calendar.updateDateBlock.updateDateBlock, { blockId, ...expected, expected })).rejects.toThrow("This block changed");
    await expect(admin.mutation(api.bookings.calendar.removeDateBlock.removeDateBlock, { blockId, expected })).rejects.toThrow("This block changed");
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, stay)).resolves.toBeTruthy();
    const rows = await t.run(async (ctx) => (await ctx.db.query("availability").collect()).filter((a) => a.dateBlockId === blockId));
    expect(rows.map((r) => r.date).sort()).toEqual([isoInDays(33), isoInDays(34)]);
    expect(rows.every((r) => r.status === "blocked" && r.source === "manual")).toBe(true);

    await admin.mutation(api.bookings.calendar.removeDateBlock.removeDateBlock, { blockId });
    listed = await admin.query(api.bookings.admin.listForAdmin, { from: checkIn, to: isoInDays(40) });
    expect(listed.dateBlocks).toHaveLength(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("availability").collect()).filter((a) => a.status === "blocked"))).toHaveLength(0);
    const history = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'dateBlock').eq('entityId', blockId)).collect());
    expect(history.map(row => row.kind)).toEqual(['created', 'updated', 'removed']);
    expect(history[1]).toMatchObject({ before: expected, after: { propertyId, start: checkOut, end: isoInDays(35), reason: 'Owner stay' } });
    expect(history[2].before).toEqual(history[1].after);
    expect(history.every(row => row.actor && Number.isFinite(row.recordedAt) && Number.isFinite(row.effectiveAt))).toBe(true);
  });

  it("refuses blocks over confirmed bookings, without a reason or for non-admins", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    await expect(addTestDateBlock(admin, { propertyId, start: isoInDays(32), end: isoInDays(34), reason: "Owner" }))
      .rejects.toThrow("no longer available");
    await expect(addTestDateBlock(admin, { propertyId, start: isoInDays(40), end: isoInDays(41), reason: " " }))
      .rejects.toThrow("reason");
    await expect(addTestDateBlock(admin, { propertyId, start: isoInDays(41), end: isoInDays(40), reason: "x" }))
      .rejects.toThrow();
    await expect(addTestDateBlock(t, { propertyId, start: isoInDays(40), end: isoInDays(41), reason: "x" }))
      .rejects.toThrow();
  });
});

describe("search, notes and pay link", () => {
  it("finds bookings by name, phone or confirmation code", async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestName: "Somchai Jaidee", guestPhone: "+66 81 234 5678" });
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestName: "Other Guest", guestPhone: "+44 20 0000 0000" });
    // Test ids share a suffix, so give this booking a distinct code.
    await t.run((ctx) => ctx.db.patch(bookingId, { confirmationCode: "CONF-2026-ABC123" }));
    for (const query of ["somchai", "81 234", "2345678", "conf-2026-abc1"]) {
      const { stays: results } = await admin.query(api.bookings.admin.findStays, { query });
      expect(results.map((r) => r._id)).toEqual([bookingId]);
    }
    expect((await admin.query(api.bookings.admin.findStays, { query: "s" })).stays).toEqual([]);
    await expect(t.query(api.bookings.admin.findStays, { query: "somchai" })).rejects.toThrow();
  });

  it("saves notes and exposes the pay token only while unpaid", async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await admin.mutation(api.bookings.commands.updateNotes.updateNotes, { bookingId, notes: "  Late arrival " });
    const token = (await t.run((ctx) => ctx.db.get(bookingId)))!.accessToken;
    expect(await admin.query(api.bookings.admin.getForAdmin, { bookingId })).toMatchObject({
      adminNotes: "Late arrival", accessToken: token, propertyName: "Pool Villa",
    });
    await admin.mutation(api.bookings.commands.updateNotes.updateNotes, { bookingId, notes: "" });
    expect((await admin.query(api.bookings.admin.getForAdmin, { bookingId }))?.adminNotes).toBeUndefined();
    await expect(t.query(api.bookings.admin.getForAdmin, { bookingId })).rejects.toThrow();
  });
});

describe("returning guests", () => {
  it("suggests previous guests by phone or email, one entry per guest", async () => {
    const { t, admin } = await setup();
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestName: "Somchai", guestPhone: "+66 81 234 5678", guestEmail: "som@example.com" });
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, checkIn: isoInDays(40), checkOut: isoInDays(42), guestName: "Somchai", guestPhone: "+66 81 234 5678" });
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestName: "Other", guestPhone: "+44 20 0000 0000" });

    expect(await admin.query(api.bookings.admin.findGuests, { phone: "812345678" })).toEqual([
      { guestName: "Somchai", guestPhone: "+66 81 234 5678", guestEmail: "som@example.com", stays: 2, lastCheckIn: isoInDays(40) },
    ]);
    expect(await admin.query(api.bookings.admin.findGuests, { phone: "+66 81 234 5678" })).toHaveLength(1);
    expect((await admin.query(api.bookings.admin.findGuests, { email: "SOM@exa" }))[0]?.guestName).toBe("Somchai");
    expect(await admin.query(api.bookings.admin.findGuests, { phone: "12", email: "so" })).toEqual([]);
    await expect(t.query(api.bookings.admin.findGuests, { phone: "81234" })).rejects.toThrow();
  });
});

describe("clean up test bookings", () => {
  it("skips changed and newly ineligible bookings from a reviewed cleanup batch", async () => {
    const { t, admin } = await setup();
    const manual = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    const { bookingId: online } = await t.mutation(api.bookings.bookings.create, {
      ...stay, guestEmail: "cleanup@example.com", checkIn: isoInDays(60), checkOut: isoInDays(62),
    });
    await t.run((ctx) => ctx.db.patch(online, { createdAt: Date.now() - 40 * 86_400_000 }));
    const candidates = await admin.query(api.bookings.admin.listCleanupCandidates, { olderThanDays: 30 });
    expect(candidates.map((booking) => booking._id)).toEqual(expect.arrayContaining([manual, online]));
    await t.run(async (ctx) => {
      await ctx.db.patch(manual, { revision: (candidates.find((booking) => booking._id === manual)?.revision ?? 0) + 1 });
      await ctx.db.patch(online, { createdAt: Date.now() });
    });
    const result = await admin.mutation(api.bookings.commands.deleteBookings.deleteBookings, {
      bookingIds: [manual, online],
      review: { olderThanDays: 30, revisions: candidates.map((booking) => ({ bookingId: booking._id, revision: booking.revision })) },
    });
    expect(result.deleted).toBe(0);
    expect(result.skipped.map((item) => item.bookingId)).toEqual([manual, online]);
    await expect(admin.query(api.bookings.admin.listCleanupCandidates, { olderThanDays: 1.5 })).rejects.toThrow();
  });

  it("lists unpaid admin or old bookings and batch deletes them with the delete rules", async () => {
    const { t, admin } = await setup();
    const manual = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    const confirmed = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, checkIn: isoInDays(50), checkOut: isoInDays(52), confirmed: true });
    const { bookingId: fresh } = await t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: "g@example.com", checkIn: isoInDays(60), checkOut: isoInDays(62) });
    const { bookingId: old } = await t.mutation(api.bookings.bookings.create, { ...stay, guestEmail: "g@example.com", checkIn: isoInDays(70), checkOut: isoInDays(72) });
    await t.run((ctx) => ctx.db.patch(old, { status: "cancelled", createdAt: Date.now() - 40 * 86_400_000 }));

    const candidates = await admin.query(api.bookings.admin.listCleanupCandidates, { olderThanDays: 30 });
    expect(candidates.map((b) => b._id).sort()).toEqual([manual, old].sort());
    expect((await admin.query(api.bookings.admin.listCleanupCandidates, { olderThanDays: 0 })).map((b) => b._id)).toContain(fresh);

    const result = await admin.mutation(api.bookings.commands.deleteBookings.deleteBookings, { bookingIds: [manual, old, confirmed] });
    expect(result.deleted).toBe(2);
    expect(result.skipped).toEqual([{ bookingId: confirmed, reason: "Only unpaid pending or cancelled bookings can be deleted." }]);
    expect(await t.run((ctx) => Promise.all([ctx.db.get(manual), ctx.db.get(old), ctx.db.get(confirmed)]))).toEqual([
      null,
      null,
      expect.objectContaining({ _id: confirmed }),
    ]);
    await expect(t.mutation(api.bookings.commands.deleteBookings.deleteBookings, { bookingIds: [fresh] })).rejects.toThrow();
    await expect(t.query(api.bookings.admin.listCleanupCandidates, { olderThanDays: 30 })).rejects.toThrow();
  });
});

describe("block dates across villas", () => {
  it("blocks every free villa and reports conflicts per villa", async () => {
    const { t, admin } = await setup();
    const pool = await propertyIdOf(t);
    const garden = await addVilla(t, "garden-villa", 500000);
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });

    // F04: the preview names the conflicting villa before any write, and is staff-only.
    expect(await admin.query(api.bookings.calendar.addDateBlocks.previewDateBlocks, { propertyIds: [pool, garden, garden], start: checkIn, end: checkOut })).toEqual([
      { propertyId: pool, error: "These dates are no longer available. Please choose different dates." },
      { propertyId: garden, error: null },
    ]);
    expect(await t.run((ctx) => ctx.db.query("dateBlocks").collect())).toEqual([]);
    await expect(t.query(api.bookings.calendar.addDateBlocks.previewDateBlocks, { propertyIds: [garden], start: checkIn, end: checkOut })).rejects.toThrow();
    const results = await admin.mutation(api.bookings.calendar.addDateBlocks.addDateBlocks, { propertyIds: [pool, garden], start: checkIn, end: checkOut, reason: " Festival " });
    expect(results).toEqual([
      { propertyId: pool, blockId: null, error: "These dates are no longer available. Please choose different dates." },
      { propertyId: garden, blockId: expect.anything(), error: null },
    ]);
    const blocks = await t.run((ctx) => ctx.db.query("dateBlocks").collect());
    expect(blocks).toEqual([expect.objectContaining({ propertyId: garden, reason: "Festival", start: checkIn, end: checkOut })]);

    await expect(admin.mutation(api.bookings.calendar.addDateBlocks.addDateBlocks, { propertyIds: [garden], start: isoInDays(40), end: isoInDays(41), reason: " " })).rejects.toThrow("reason");
    await expect(admin.mutation(api.bookings.calendar.addDateBlocks.addDateBlocks, { propertyIds: [], start: isoInDays(40), end: isoInDays(41), reason: "x" })).rejects.toThrow("villa");
    await expect(t.mutation(api.bookings.calendar.addDateBlocks.addDateBlocks, { propertyIds: [garden], start: isoInDays(40), end: isoInDays(41), reason: "x" })).rejects.toThrow();
  });
});

describe("villa picker photos", () => {
  it("returns the cover photo without sending the full gallery", async () => {
    const { t, admin } = await setup();
    await t.run(async (ctx) => {
      const property = (await ctx.db.query("properties").first())!;
      await ctx.db.patch(property._id, { images: ["/garden-image.webp", "https://example.com/cover.jpg", "https://example.com/bedroom.jpg"] });
    });
    const result = await admin.query(api.bookings.admin.listForAdmin, { from: checkIn, to: checkOut });
    expect(result.properties[0].imageUrl).toBe("https://example.com/cover.jpg");
    expect(result.properties[0]).not.toHaveProperty("images");
  });
});

describe("historical admin bookings", () => {
  it.each([
    { label: "historical pending", from: -40, to: -37, confirmed: false },
    { label: "historical confirmed", from: -40, to: -37, confirmed: true },
    { label: "ongoing confirmed", from: -2, to: 2, confirmed: true },
  ])("creates $label with the usual quote and payment behavior", async ({ from, to, confirmed }) => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, {
      ...stay, checkIn: isoInDays(from), checkOut: isoInDays(to), confirmed, guestEmail: "guest@example.com",
    });
    const booking = await t.run(ctx => ctx.db.get(bookingId));
    expect(booking).toMatchObject({
      source: "admin", checkIn: isoInDays(from), checkOut: isoInDays(to), nights: to - from,
      subtotal: (to - from) * 1000000, total: (to - from) * 850000,
      status: confirmed ? "confirmed" : "pending", paymentStatus: "pending",
    });
    // Entering a stay that already started is a correction: the guest is not emailed unless asked
    // (see booking-corrections.test.ts for notifyGuest: true).
    expect(Boolean(booking?.confirmationEmailsQueuedAt)).toBe(false);
    expect(booking?.guestEmailsOff).toBe(true);
    const order = await t.run(ctx => ctx.db.query("orders")
      .withIndex("by_bookingId_and_status", q => q.eq("bookingId", bookingId).eq("status", "draft"))
      .unique());
    expect(order).toMatchObject({ bookingId, createdBy: adminEmail, hasItems: false, itemCount: 0 });
    expect(await bookedDates(t)).toBe(confirmed ? to - from : 0);
    await t.mutation(internal.bookings.maintenance.expirePending, {});
    expect((await t.run(ctx => ctx.db.get(bookingId)))?.status).toBe(confirmed ? "confirmed" : "pending");
  });

  it("corrects completed paid stays and ongoing check-in, preserving money and holding only the new nights", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, {
      ...stay, checkIn: isoInDays(-10), checkOut: isoInDays(-7), confirmed: true,
    });
    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: "markPaid" });
    await t.run(ctx => ctx.db.patch(bookingId, { status: "completed" }));
    const edit = { bookingId, propertyId, guestName: stay.guestName, guestPhone: stay.guestPhone, guests: 2 };
    await admin.mutation(api.bookings.commands.editBooking.editBooking, { ...edit, checkIn: isoInDays(-11), checkOut: isoInDays(-7) });
    expect(await t.run(ctx => ctx.db.get(bookingId))).toMatchObject({
      status: "completed", paymentStatus: "paid", amountPaid: 2550000, nights: 4, total: 3400000,
    });
    expect(await bookedDates(t)).toBe(4);
    await admin.mutation(api.bookings.commands.editBooking.editBooking, { ...edit, checkIn: isoInDays(-2), checkOut: isoInDays(2) });
    const rows = await t.run(ctx => ctx.db.query("availability").collect());
    expect(rows.map(row => row.date).sort()).toEqual([-2, -1, 0, 1].map(isoInDays));
  });

  it.each([
    { checkIn: isoInDays(-3), checkOut: isoInDays(-3), error: "after check-in" },
    { checkIn: isoInDays(-3), checkOut: isoInDays(-4), error: "after check-in" },
    { checkIn: isoInDays(-400), checkOut: isoInDays(-34), error: "365 nights" },
    { checkIn: "2025-02-30", checkOut: "2025-03-02", error: "YYYY-MM-DD" },
    { checkIn: isoInDays(-3), checkOut: isoInDays(-1), guests: 9, error: "max capacity" },
  ])("keeps date/capacity validation for create and edit: $error", async ({ error, ...dates }) => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, ...dates })).rejects.toThrow(error);
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, {
      bookingId, propertyId, guestName: stay.guestName, guestPhone: stay.guestPhone, guests: 2, ...dates,
    })).rejects.toThrow(error);
  });

  it("refuses historical booking and external-block conflicts atomically, including legacy holds", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const past = { checkIn: "2025-01-30", checkOut: "2025-02-03" };
    const occupied = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, ...past, confirmed: true });
    // A legacy completed booking without its availability mirror must still conflict.
    await t.run(async ctx => {
      await ctx.db.patch(occupied, { status: "completed" });
      for (const row of await ctx.db.query("availability").collect()) await ctx.db.delete(row._id);
    });
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    const before = await t.run(ctx => ctx.db.get(bookingId));
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, ...past })).rejects.toThrow("no longer available");
    const edit = { bookingId, propertyId, guestName: stay.guestName, guestPhone: stay.guestPhone, guests: 2 };
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, { ...edit, ...past })).rejects.toThrow("no longer available");
    expect(await t.run(ctx => ctx.db.get(bookingId))).toEqual(before);
    expect(await bookedDates(t)).toBe(3);
    await t.run(ctx => ctx.db.insert("availability", { propertyId, date: "2025-03-01", status: "blocked", source: "airbnb" }));
    const blockedStay = { checkIn: "2025-02-28", checkOut: "2025-03-03" };
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, ...blockedStay })).rejects.toThrow("blocked");
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, { ...edit, ...blockedStay })).rejects.toThrow("blocked");
    expect(await bookedDates(t)).toBe(3);
  });

  it("requires admin authentication and keeps public create rejecting past dates even for an admin caller", async () => {
    const { t, admin } = await setup();
    const past = { ...stay, checkIn: isoInDays(-3), checkOut: isoInDays(-1) };
    const visitor = t.withIdentity({ emailVerified: true, email: "guest@example.com", tokenIdentifier: "guest-token" });
    await expect(t.mutation(api.bookings.commands.createBooking.createBooking, past)).rejects.toThrow();
    await expect(visitor.mutation(api.bookings.commands.createBooking.createBooking, past)).rejects.toThrow("Not authorized");
    for (const client of [t, visitor, admin]) {
      await expect(client.mutation(api.bookings.bookings.create, { ...past, guestEmail: "guest@example.com" })).rejects.toThrow("in the past");
    }
    const propertyId = await propertyIdOf(t);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, past);
    await expect(visitor.mutation(api.bookings.commands.editBooking.editBooking, {
      bookingId, propertyId, checkIn: isoInDays(-4), checkOut: isoInDays(-1), guests: 2,
      guestName: stay.guestName, guestPhone: stay.guestPhone,
    })).rejects.toThrow("Not authorized");
    const injected = { ...past, guestEmail: "guest@example.com", allowPastCheckIn: true };
    await expect(t.mutation(api.bookings.bookings.create, injected)).rejects.toThrow();
  });

  it("reads bounded historical availability with exact booking exclusion and coexisting blocks", async () => {
    const { t, admin } = await setup();
    const propertyId = await propertyIdOf(t);
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, {
      ...stay, checkIn: "2025-01-30", checkOut: "2025-02-03", confirmed: true,
    });
    const window = { propertyId, startDate: "2025-02-01", endDate: "2025-02-28" };
    expect(await admin.query(api.bookings.calendar.availability.getAdminBlockedDates, window)).toEqual(["2025-02-01", "2025-02-02"]);
    expect(await admin.query(api.bookings.calendar.availability.getAdminBlockedDates, { ...window, excludeBookingId: bookingId })).toEqual([]);
    await t.run(ctx => ctx.db.insert("availability", { propertyId, date: "2025-02-01", status: "blocked", source: "airbnb" }));
    expect(await admin.query(api.bookings.calendar.availability.getAdminBlockedDates, { ...window, excludeBookingId: bookingId })).toEqual(["2025-02-01"]);
    // Legacy booking remains visible even after all its own availability rows are missing.
    await t.run(async ctx => {
      for (const row of await ctx.db.query("availability").collect()) if (row.bookingId) await ctx.db.delete(row._id);
    });
    expect(await admin.query(api.bookings.calendar.availability.getAdminBlockedDates, window)).toEqual(["2025-02-01", "2025-02-02"]);
    await expect(t.query(api.bookings.calendar.availability.getAdminBlockedDates, window)).rejects.toThrow();
    await expect(admin.query(api.bookings.calendar.availability.getAdminBlockedDates, { ...window, endDate: "2027-02-01" })).rejects.toThrow("366 days");
  });
});


describe("international booking phone compatibility", () => {
  it("finds admin stays from a verified WhatsApp number with either international representation only", async () => {
    const { t, admin } = await setup();
    const ids = [];
    for (const guestPhone of ["+66812345678", "66812345678"]) {
      ids.push(await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestPhone }));
    }
    // Never infer a country or use partial matches when authorizing chat access.
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestPhone: "0812345678" });
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestPhone: "+44812345678" });
    const sessionId = await t.run(ctx => ctx.db.insert("conversations", {
      channel: "whatsapp", visitorId: "whatsapp:66812345678", visitorPhone: "66812345678", createdAt: Date.now(),
    }));
    const found = await t.query(internal.bookings.bookings.listChatGuestBookings, { sessionId });
    expect(found.map(booking => booking.bookingId).sort()).toEqual(ids.sort());
    await t.run(ctx => ctx.db.patch(sessionId, { channel: "web" }));
    expect(await t.query(internal.bookings.bookings.listChatGuestBookings, { sessionId })).toEqual([]);
  });

  it("groups national and international representations in returning guest suggestions", async () => {
    const { admin } = await setup();
    for (const guestPhone of ["0812345678", "66812345678", "+66812345678"]) {
      await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestPhone });
    }
    const suggestions = await admin.query(api.bookings.admin.findGuests, { phone: "+66812345678" });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].stays).toBe(3);
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("Desk attendance", () => {
  it("returns early and overdue recorded stays and marks a bounded outside-window read incomplete", async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    await t.run(async (ctx) => {
      const booking = (await ctx.db.get(bookingId))!;
      const { _id, _creationTime, ...fields } = booking;
      void _creationTime;
      await ctx.db.patch(_id, { stayStatus: "checked_in" });
      for (let i = 0; i < 21; i++) {
        await ctx.db.insert("bookings", { ...fields, checkIn: isoInDays(-5), checkOut: isoInDays(-3), guestName: `Overdue ${i}`, stayStatus: "checked_in" });
      }
    });
    const result = await admin.query(api.bookings.admin.listForAdmin, { from: isoInDays(-1), to: isoInDays(1), bookingsOnly: true, includeRecordedStays: true });
    expect(result.complete).toBe(false);
    expect(result.bookings).toHaveLength(21);
    expect(result.bookings).toEqual(expect.arrayContaining([expect.objectContaining({ _id: bookingId })]));
  });

  it("records attendance once and rejects stale transitions without changing booking finances", async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    const record = api.bookings.commands.updateBooking.recordStayStatus;
    const detail = () => admin.query(api.bookings.admin.getForAdmin, { bookingId });
    const before = (await detail())!;
    expect(before.stayStatus).toBeUndefined();
    const checkIn = { bookingId, expectedRevision: before.revision, status: "checked_in" as const };
    await expect(t.mutation(record, checkIn)).rejects.toThrow();
    await expect(admin.mutation(record, checkIn)).rejects.toThrow(/reason/i);
    await Promise.all([
      admin.mutation(record, { ...checkIn, reason: "Guest arrived early" }),
      admin.mutation(record, { ...checkIn, reason: "Guest arrived early" }),
    ]);
    await expect(admin.mutation(record, { ...checkIn, reason: "Different report" })).rejects.toThrow(/changed/i);
    const other = await asTestOwner(t, { emailVerified: true, email: "other@example.com", tokenIdentifier: "other-token" });
    await expect(other.mutation(record, { ...checkIn, reason: "Guest arrived early" })).rejects.toThrow(/changed/i);
    const checkedIn = (await detail())!;
    expect(checkedIn).toMatchObject({
      stayStatus: "checked_in", revision: before.revision + 1,
      paymentStatus: before.paymentStatus, owed: before.owed, checkIn: before.checkIn, checkOut: before.checkOut,
    });
    await expect(admin.mutation(record, { ...checkIn, status: "checked_out", reason: "Guest departed early" })).rejects.toThrow(/changed/i);
    await admin.mutation(record, { bookingId, expectedRevision: checkedIn.revision, status: "checked_out", reason: "Guest departed early" });
    expect((await detail())?.stayStatus).toBe("checked_out");
    const history = await t.run(async (ctx) => (await ctx.db.query("recordChanges").collect())
      .filter((row) => row.entityId === bookingId && row.kind === "stay_status_changed"));
    expect(history).toHaveLength(2);
    expect(history.map((row) => row.reason)).toEqual(["Guest arrived early", "Guest departed early"]);
  });
  it("refuses check-in for an unconfirmed, unknown or already recorded stay, in order", async () => {
    const { t, admin } = await setup();
    const record = api.bookings.commands.updateBooking.recordStayStatus;
    const pending = await admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
    await expect(admin.mutation(record, { bookingId: pending, expectedRevision: 99, status: "checked_in" })).rejects.toThrow("Only confirmed bookings can record a stay status.");
    await t.run(ctx => ctx.db.patch(pending, { status: "confirmed", stayStatus: "checked_in" }));
    const revision = (await admin.query(api.bookings.admin.getForAdmin, { bookingId: pending }))!.revision;
    await expect(admin.mutation(record, { bookingId: pending, expectedRevision: revision, status: "checked_in" })).rejects.toThrow("This stay status is already recorded.");
    await expect(admin.mutation(record, { bookingId: pending, expectedRevision: revision, status: "checked_out", reason: "x".repeat(501) })).rejects.toThrow("Use at most 500 characters for the reason.");
  });
});

describe("Desk review", () => {
  it("prices the retained target at the reviewed revision and refuses a stale quote", async () => {
    const { admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    const revision = (await admin.query(api.bookings.admin.getForAdmin, { bookingId }))!.revision;
    const target = {
      bookingId, propertySlug: stay.propertySlug, checkIn: isoInDays(35), checkOut: isoInDays(37), guests: stay.guests,
    };
    const quote = api.bookings.admin.quoteBookingEdit;
    await expect(admin.query(quote, { ...target, revision })).resolves.toMatchObject({ currency: "THB" });
    await admin.mutation(api.bookings.commands.updateBooking.recordStayStatus, {
      bookingId, expectedRevision: revision, status: "checked_in", reason: "Guest arrived early",
    });
    await expect(admin.query(quote, { ...target, revision })).rejects.toThrow(/changed/i);
    await expect(admin.query(quote, { ...target, revision: revision + 1 })).resolves.toMatchObject({ currency: "THB" });
    await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, checkIn: target.checkIn, checkOut: target.checkOut, confirmed: true });
    await expect(admin.query(quote, { ...target, revision: revision + 1 })).rejects.toThrow();
  });

  it("requires operations access before projecting a stay's linked appointments", async () => {
    const { t, admin } = await setup();
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    await expect(t.query(api.bookings.admin.stayAppointments, { bookingId })).rejects.toThrow();
    await expect(admin.query(api.bookings.admin.stayAppointments, { bookingId })).resolves.toEqual({ appointments: [], spaDue: 0, complete: true });
    const otherStay = await admin.mutation(api.bookings.commands.createBooking.createBooking, {
      ...stay, checkIn: isoInDays(40), checkOut: isoInDays(42),
    });
    const linked = await t.run(async (ctx) => {
      const staffId = await ctx.db.insert("staff", { name: "Staff", role: "Spa", color: "#fff", status: "active", workingHours: [], breaks: [], createdAt: 0, updatedAt: 0 });
      const serviceId = await ctx.db.insert("services", { slug: "spa", name: "Massage", description: "", category: "spa", durationMin: 60, bufferMin: 0, price: 10000, currency: "THB", staffIds: [staffId], status: "active", createdAt: 0, updatedAt: 0 });
      const appointment = { serviceId, staffId, start: 1000, end: 2000, blockedUntil: 2000, guestName: "Guest", guestPhone: "123", source: "admin", status: "booked", paymentStatus: "unpaid", price: 10000, currency: "THB", accessToken: "test", createdAt: 0 } as const;
      await insertFixture(ctx, "appointments", { ...appointment, bookingId: otherStay, confirmationCode: "SPA-OTHER" });
      return insertFixture(ctx, "appointments", { ...appointment, bookingId, confirmationCode: "SPA-LINKED" });
    });
    const result = await admin.query(api.bookings.admin.stayAppointments, { bookingId });
    expect(result.complete).toBe(true);
    expect(result.appointments).toHaveLength(1);
    expect(result.appointments[0]).toMatchObject({ _id: linked, serviceName: "Massage", start: 1000, status: "booked" });
    await t.run(async (ctx) => ctx.db.delete(bookingId));
    await expect(admin.query(api.bookings.admin.stayAppointments, { bookingId })).rejects.toThrow(/not found/i);
  });
});
