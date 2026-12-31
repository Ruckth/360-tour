// @vitest-environment edge-runtime
/**
 * How many answers in a row the desk's biggest lists wait for, with a full resort: twenty villas, twelve therapists,
 * twenty open bills, twenty paid receipts and a month of stock losses. Read one villa, person or bill at a time, each of
 * these grows with the resort; read side by side it doesn't. A limit is what was measured plus about a tenth.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { listForAdmin } from "../../convex/bookings/admin";
import { losses } from "../../convex/commerce/stockMargins";
import { resolveCommerceSettings } from "../../convex/commerce/validators";
import { listOpenOrders, listOrders } from "../../convex/pos/orders";
import schema from "../../convex/schema";
import { listSchedule } from "../../convex/services/admin";
import { openPlaces } from "../../convex/services/places";
import { addDaysIso } from "../../convex/shared/dates";
import { DAY_MS, resortDateTime, resortMidnight } from "../../convex/shared/time";
import { insertFixture } from "../../convex/testing/completeFixture.test-support";
import { asTestOwner, seedTestBranch } from "../../convex/testing/staff.test-support";
import { countDb } from "../support/count-reads";
import { countWaits } from "../support/count-waits";

const modules = import.meta.glob("/convex/**/*.ts");
const TODAY = "2027-03-10", NOW = resortDateTime(TODAY, "09:00");
const OWNER = { emailVerified: true, email: "owner@example.com", tokenIdentifier: "issuer|owner" };
const VILLAS = 20, THERAPISTS = 12, BILLS = 20;
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

type Tester = Awaited<ReturnType<typeof resort>>["t"];

async function resort() {
  const t = convexTest(schema, modules);
  await asTestOwner(t, OWNER);
  const branchId = await t.run((ctx) => seedTestBranch(ctx));
  return { t, branchId };
}

/** Each villa: a guest now, one arriving today, one who left owing, one of last month and three to come; a date block and nights of another site. */
async function villas(t: Tester) {
  await t.run(async (ctx) => {
    for (let index = 0; index < VILLAS; index++) {
      const propertyId = await ctx.db.insert("properties", {
        slug: `villa-${index}`, name: `Villa ${index}`, tagline: "", description: "", pricePerNight: 10000, currency: "THB", maxGuests: 2, bedrooms: 1, bathrooms: 1,
        area: 30, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active",
      });
      const stay = (from: number, to: number, more: { stayStatus?: "checked_in"; paid?: boolean } = {}) => insertFixture(ctx, "bookings", {
        propertyId, guestName: `Guest ${from}`, guestPhone: "0800000000", checkIn: addDaysIso(TODAY, from), checkOut: addDaysIso(TODAY, to), guests: 2, nights: to - from,
        subtotal: 10000, discountAmount: 0, total: 10000, currency: "THB", paymentStatus: more.paid ? "paid" : "pending", status: "confirmed", createdAt: 1,
        ...(more.stayStatus ? { stayStatus: more.stayStatus } : {}),
      });
      await stay(-40, -30, { paid: true });
      await stay(-15, -12);
      await stay(-2, 0, { stayStatus: "checked_in" });
      await stay(0, 3);
      for (const from of [5, 9, 13]) await stay(from, from + 2, { paid: true });
      await ctx.db.insert("dateBlocks", { propertyId, start: addDaysIso(TODAY, 16), end: addDaysIso(TODAY, 18), reason: "Repairs", createdAt: 1 });
      const sourceId = await ctx.db.insert("icalSources", { propertyId, platform: "airbnb", icalUrl: "https://example.com/feed.ics" });
      await ctx.db.insert("icalStays", { propertyId, sourceId, site: "airbnb", start: addDaysIso(TODAY, 20), end: addDaysIso(TODAY, 22), seenAt: 1 });
      for (const night of [20, 21]) await ctx.db.insert("availability", { propertyId, date: addDaysIso(TODAY, night), status: "blocked", source: "airbnb", icalSourceId: sourceId });
    }
  });
}

/** Each therapist: a weekly pattern, a changed day, an hour off and three visits today. */
async function spa(t: Tester) {
  await t.run(async (ctx) => {
    const serviceId = await ctx.db.insert("services", {
      slug: "massage", name: "Massage", description: "", category: "Wellness", durationMin: 60, bufferMin: 0, price: 1000, currency: "THB", staffIds: [], status: "active", createdAt: 1, updatedAt: 1,
    });
    const workingHours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "09:00", end: "18:00" }));
    for (let index = 0; index < THERAPISTS; index++) {
      const staffId = await ctx.db.insert("staff", { name: `Therapist ${index}`, role: "Therapist", color: "#abc", workingHours, breaks: [], status: "active", createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("staffPatternVersions", { staffId, effectiveFrom: "2027-01-01", recordedAt: 1, actor: "test", provenance: "created", workingHours, breaks: [] });
      await ctx.db.insert("staffDays", { staffId, date: TODAY, shifts: [{ start: "10:00", end: "19:00" }], breaks: [{ start: "13:00", end: "14:00", label: "Lunch" }], updatedAt: 1 });
      await ctx.db.insert("staffTimeOff", { staffId, start: resortDateTime(TODAY, "17:00"), end: resortDateTime(TODAY, "18:00"), label: "Dentist" });
      for (const time of ["10:00", "12:00", "15:00"]) {
        const start = resortDateTime(TODAY, time);
        await insertFixture(ctx, "appointments", {
          serviceId, staffId, start, end: start + 3_600_000, blockedUntil: start + 3_600_000, guestName: "Guest", guestPhone: "0800000000", price: 1000, currency: "THB",
          status: "booked", paymentStatus: "unpaid", source: "admin", confirmationCode: `V-${index}-${time}`, accessToken: `v-${index}-${time}`, createdAt: 1,
        });
      }
    }
  });
}

/** Bills of a customer with a stay on them; the paid ones with a refund. */
async function bills(t: Tester, branchId: Id<"branches">, status: "draft" | "paid") {
  await t.run(async (ctx) => {
    const property = (await ctx.db.query("properties").first())!;
    for (let index = 0; index < BILLS; index++) {
      const customerId = await ctx.db.insert("customers", { name: `Customer ${index}`, phone: "0800000000", phoneDigits: "0800000000", createdBy: "test", createdAt: 1, updatedAt: 1 });
      const bookingId = await insertFixture(ctx, "bookings", {
        propertyId: property._id, guestName: "Guest", guestPhone: "0800000000", checkIn: "2026-01-01", checkOut: "2026-01-02", guests: 1, nights: 1, subtotal: 10000, discountAmount: 0,
        total: 10000, currency: "THB", paymentStatus: "paid", status: "confirmed", confirmationCode: `STAY-${index}`, createdAt: 1,
      });
      const orderId = await insertFixture(ctx, "orders", {
        status, currency: "THB", itemCount: 1, hasItems: true, total: 10000, revision: 1, customerId, stockBranchId: branchId, createdBy: OWNER.email, createdAt: NOW - index, updatedAt: NOW - index,
        ...(status === "paid" ? { paidAt: NOW - index, receiptNumber: index + 1, due: 0 } : {}),
      });
      const lineId = await insertFixture(ctx, "orderLines", { orderId, kind: "booking", bookingId, name: "Stay", currency: "THB", qty: 1, unitPrice: 10000, createdAt: 1 });
      if (status === "paid") await ctx.db.insert("orderRefunds", {
        orderId, lineId, amount: 100, currency: "THB", method: "cash", reason: "Test", idempotencyKey: `refund-${index}`, createdBy: "test", createdByEmail: OWNER.email, createdAt: 1, businessDate: TODAY,
      });
    }
  });
}

/** Sixty write-offs of this month, each with its cost row. */
async function lost(t: Tester, branchId: Id<"branches">) {
  await t.run(async (ctx) => {
    await ctx.db.insert("commerceSettings", { key: "default", ...resolveCommerceSettings(null), stockCosting: { method: "fifo", startedAt: 1 } });
    const categoryId = await ctx.db.insert("productCategories", { name: "Spa", sort: 0 });
    const productId = await ctx.db.insert("products", { categoryId, name: "Oil", status: "active", vatProfile: "standard", options: [], minPrice: 100, maxPrice: 100, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert("productVariants", {
      productId, optionValueIds: [], label: "Oil", sku: "OIL", normalizedSku: "oil", productName: "Oil", productStatus: "active", searchText: "oil", price: 100, status: "active", revision: 0,
    });
    for (let index = 0; index < 60; index++) {
      const createdAt = resortMidnight(TODAY) - index * 60_000;
      const movementId = await ctx.db.insert("stockMovements", {
        branchId, variantId, delta: -1, before: 100 - index, after: 99 - index, kind: "write_off", sourceKey: `loss-${index}`, actor: "test", createdAt, reasonCode: index % 2 ? "damaged" : "expired", fingerprint: "f",
      });
      await ctx.db.insert("stockValuationLayers", {
        scope: "branch", branchId, variantId, movementId, kind: "write_off", createdAt, quantity: -1, value: -50, remainingQty: 0, remainingValue: 0, open: false, cost: "actual", source: "original", listed: false,
      });
    }
  });
}

type Raw = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
/** What one call waits for and reads, asked as the owner. */
async function measured(t: Tester, endpoint: unknown, args: Record<string, unknown>) {
  const run = (count: typeof countDb | typeof countWaits) => t.run(async (ctx) => {
    const { db, stats } = count(ctx.db);
    const answer = await (endpoint as Raw)._handler({ ...ctx, db, auth: { ...ctx.auth, getUserIdentity: async () => ({ ...OWNER, subject: "owner", issuer: "issuer" }) } }, args);
    return { answer, stats };
  });
  const counted = await run(countWaits), read = await run(countDb);
  return { answer: counted.answer, waits: (counted.stats as { waits: number }).waits, documents: (read.stats as { documents: number }).documents };
}

const page = { paginationOpts: { numItems: 20, cursor: null } };
const day = { from: resortMidnight(TODAY), to: resortMidnight(TODAY) + DAY_MS };
/** The arguments the pages send: Today a week back to tomorrow, the calendar its six weeks. */
const today = { from: addDaysIso(TODAY, -7), to: addDaysIso(TODAY, 1), bookingsOnly: true, includeRecordedStays: true };
const month = { from: "2027-03-01", to: "2027-04-12" };

/** Answers in a row. */
const LIMITS: Record<string, number> = { "Today's stays": 18, "the month calendar": 18, "a spa day": 5, "empty places for two": 11, "open bills": 9, "paid receipts": 9, "a month of losses": 16 };

describe("the desk's biggest lists, with a full resort", () => {
  it("are not read one villa, therapist, bill or loss at a time", { timeout: 60_000 }, async () => {
    const used: Record<string, { waits: number; documents: number }> = {};
    const see = async (name: string, t: Tester, endpoint: unknown, args: Record<string, unknown>) => {
      const { answer, ...counts } = await measured(t, endpoint, args);
      used[name] = counts;
      return answer as never;
    };
    const house = await resort();
    await villas(house.t);
    const stays: { bookings: unknown[]; complete: boolean } = await see("Today's stays", house.t, listForAdmin, today);
    expect([stays.bookings.length, stays.complete]).toEqual([3 * VILLAS, true]);
    const calendar: { bookings: unknown[]; dateBlocks: unknown[]; blocks: unknown[]; complete: boolean } = await see("the month calendar", house.t, listForAdmin, month);
    expect([calendar.bookings.length, calendar.dateBlocks.length, calendar.blocks.length, calendar.complete]).toEqual([5 * VILLAS, VILLAS, 2 * VILLAS, true]);
    await spa(house.t);
    const spaDay: { appointments: unknown[]; shifts: unknown[]; blocks: unknown[] } = await see("a spa day", house.t, listSchedule, { ...day, lists: false });
    expect([spaDay.appointments.length, spaDay.shifts.length, spaDay.blocks.length]).toEqual([3 * THERAPISTS, THERAPISTS, 2 * THERAPISTS]);
    const serviceId = await house.t.run(async (ctx) => {
      const service = (await ctx.db.query("services").first())!;
      await ctx.db.patch(service._id, { staffIds: (await ctx.db.query("staff").collect()).map((person) => person._id) });
      return service._id;
    });
    const places: { problem: string | null; days: { therapists: unknown[] }[] } = await see("empty places for two", house.t, openPlaces, { people: [{ serviceId }, { serviceId }], dates: [TODAY] });
    expect([places.problem, places.days.map((open) => open.therapists.length)]).toEqual([null, [THERAPISTS]]);
    await bills(house.t, house.branchId, "draft");
    const open: { page: unknown[] } = await see("open bills", house.t, listOpenOrders, page);
    await bills(house.t, house.branchId, "paid");
    const paid: { page: unknown[] } = await see("paid receipts", house.t, listOrders, { filter: "paid", ...page });
    expect([open.page.length, paid.page.length]).toEqual([BILLS, BILLS]);
    await lost(house.t, house.branchId);
    const report: { totals: { lostUnits: number }; partial: boolean } = await see("a month of losses", house.t, losses, { branchId: house.branchId, month: "2027-03" });
    expect([report.totals.lostUnits, report.partial]).toEqual([60, false]);
    // The calendar reads each stay once: twenty villas with five stays, a date block, an outside stay and its two nights each, and the villas themselves.
    expect(used["the month calendar"].documents).toBeLessThanOrEqual(VILLAS * 10 + 5);
    if (process.env.READS) process.stdout.write(`WAITS|${JSON.stringify(used)}\n`);
    expect(Object.entries(LIMITS).filter(([name, limit]) => !(used[name].waits <= limit)).map(([name, limit]) => `${name}: ${used[name].waits} in a row, limit ${limit}`)).toEqual([]);
  });
});
