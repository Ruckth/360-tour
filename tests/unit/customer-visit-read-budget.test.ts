// @vitest-environment edge-runtime
/**
 * What the customer visit page reads, on invented data: one very big customer (five hundred visits over ten
 * merged profiles) on a day with two hundred appointments, and an ordinary busy one (five years, 200 files, 30
 * results) on a day with forty. A limit is what was measured plus about a tenth; raise one only knowing why.
 */
import rateLimiter from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as customerMoney from "../../convex/pos/customerMoney";
import * as customerCompanies from "../../convex/pos/customerCompanies";
import * as taxDocuments from "../../convex/pos/taxDocuments";
import schema from "../../convex/schema";
import { resortDayRange } from "../../convex/shared/time";
import * as activities from "../../convex/visits/activities";
import * as answers from "../../convex/visits/answers";
import * as care from "../../convex/visits/care";
import * as day from "../../convex/visits/day";
import * as files from "../../convex/visits/files";
import * as forms from "../../convex/visits/forms";
import * as health from "../../convex/visits/health";
import * as stay from "../../convex/visits/stay";
import * as visit from "../../convex/visits/visit";
import * as warnings from "../../convex/visits/warnings";
import { countDb } from "../support/count-reads";
import { countWaits } from "../support/count-waits";
import { onClock } from "../support/stock-clock";
import { bulkVisit, type BulkSizes } from "../support/visit-bulk";
import { VISIT_NOW, type VisitPerson } from "../support/visit-people";
import { giveVisitLists, seedVisit, visitIdentity } from "../support/visit-seed";

const modules = import.meta.glob("/convex/**/*.ts");
afterEach(() => { vi.unstubAllEnvs(); });

/** Documents, index ranges and kilobytes. */
type Limit = [number, number, number];
type Raw = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };

const SIZES: Record<"big" | "busy", Partial<BulkSizes>> = {
  big: {},
  busy: { profiles: 1, visitsPerProfile: 260, staysPerProfile: 20, receiptsPerProfile: 150, todayAppointments: 40, todayStays: 5 },
};

async function prepare(size: keyof typeof SIZES) {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const clock = { now: 0 };
  return onClock(clock, async () => {
    const ids = await seedVisit(t, clock, "day");
    await giveVisitLists(t);
    clock.now = VISIT_NOW;
    const customerId = ids.customers.nicha;
    await bulkVisit(t, customerId, SIZES[size]);
    for (const name of ["CUSTOMER_VISIT_ENABLED", "HEALTH_RECORDS_ENABLED", "TAX_DOCUMENTS_ENABLED"]) vi.stubEnv(name, "true");
    const { appointment, booking } = await t.run(async (ctx) => ({
      appointment: (await ctx.db.query("appointments").withIndex("by_attendeeId_and_start", (q) => q.eq("attendeeId", customerId).gte("start", VISIT_NOW - 86_400_000)).first())!,
      booking: (await ctx.db.query("bookings").collect()).find((row) => row.confirmationCode === "DAYS-0")!,
    }));
    const today = resortDayRange(VISIT_NOW).date;
    return { t, clock, customerId, today, appointment, visit: `a_${appointment._id}`, stay: `b_${booking._id}_${today}` };
  });
}
type World = Awaited<ReturnType<typeof prepare>>;

/** [name, who asks, endpoint, its arguments, limit with the big customer, limit with the busy one] */
type Read = [string, VisitPerson, unknown, (w: World) => Record<string, unknown>, Limit, Limit];

const customer = (w: World) => ({ customerId: w.customerId });
const onVisit = (w: World) => ({ visit: w.visit });
const onStay = (w: World) => ({ visit: w.stay });
const money = (w: World) => ({ customerId: w.customerId, today: w.today });

/** The reads both roles make, each with its own limits. A stay costs one range for its airport ride, as on its page, and three for the bills with something of it: its own, those naming it, those charging its villa. */
const LIMITS: Record<"owner" | "therapist", Record<string, { big: Limit; busy: Limit }>> = {
  owner: {
    "day.list appointments": { big: [470, 695, 240], busy: [120, 160, 60] },
    "day.list stays": { big: [175, 261, 165], busy: [48, 93, 39] },
    "day.next": { big: [625, 822, 405], busy: [160, 221, 96] },
    "visit.open by customer": { big: [690, 130, 675], busy: [115, 47, 105] },
  },
  therapist: {
    "day.list appointments": { big: [475, 695, 245], busy: [125, 165, 62] },
    "day.list stays": { big: [180, 264, 165], busy: [51, 96, 41] },
    "day.next": { big: [625, 822, 405], busy: [160, 226, 97] },
    "visit.open by customer": { big: [690, 130, 675], busy: [120, 50, 110] },
  },
};
const READS: Read[] = [
  ...(["owner", "therapist"] as const).flatMap((who): Read[] => [
    ["day.list appointments", who, day.list, () => ({ source: "appointments", limit: 200 }), LIMITS[who]["day.list appointments"].big, LIMITS[who]["day.list appointments"].busy],
    ["day.list stays", who, day.list, () => ({ source: "stays", limit: 200 }), LIMITS[who]["day.list stays"].big, LIMITS[who]["day.list stays"].busy],
    ["day.next", who, day.next, () => ({}), LIMITS[who]["day.next"].big, LIMITS[who]["day.next"].busy],
    ["visit.open by customer", who, visit.open, customer, LIMITS[who]["visit.open by customer"].big, LIMITS[who]["visit.open by customer"].busy],
  ]),
  ["visit.open by visit", "owner", visit.open, onVisit, [690, 130, 675], [115, 49, 110]],
  ["visit.open by stay", "owner", visit.open, onStay, [13, 29, 10], [13, 29, 10]],
  ["visit.pastForms", "owner", visit.pastForms, customer, [69, 33, 26], [49, 14, 19]],
  // Each profile's newest twenty bookings, of which few asked anything.
  ["visit.pastBookings", "owner", visit.pastBookings, customer, [242, 58, 223], [34, 29, 30]],
  ["care.current", "owner", care.current, onVisit, [16, 51, 8], [7, 21, 5]],
  ["care.history, 20", "owner", care.history, (w) => ({ ...customer(w), limit: 20 }), [170, 98, 95], [130, 59, 75]],
  ["care.history, 3", "owner", care.history, (w) => ({ ...customer(w), limit: 3 }), [72, 60, 38], [32, 20, 19]],
  ["care.packages", "owner", care.packages, customer, [13, 25, 6], [4, 6, 3]],
  ["files.list", "owner", files.list, (w) => ({ ...customer(w), bin: false, order: "newest", paginationOpts: { numItems: 30, cursor: null } }), [60, 39, 24], [40, 10, 17]],
  // Also the message language the agreement is shown in: its preferences, over a customer's merged profiles.
  ["health.status", "owner", health.status, customer, [26, 49, 8], [7, 8, 4]],
  ["health.standing", "owner", health.standing, customer, [13, 47, 6], [4, 8, 3]],
  ["health.results", "owner", health.results, (w) => ({ ...customer(w), limit: 20 }), [50, 240, 22], [40, 49, 19]],
  ["warnings.list", "owner", warnings.list, (w) => ({ ...customer(w), today: true }), [27, 38, 10], [17, 9, 7]],
  ["warnings.rules", "owner", warnings.rules, customer, [13, 36, 6], [4, 7, 3]],
  ["answers.prepare", "owner", answers.prepare, (w) => ({ ...onVisit(w), formKey: "massageq" }), [50, 85, 19], [20, 26, 9]],
  ["answers.last", "owner", answers.last, (w) => ({ ...customer(w), formKey: "massageq" }), [39, 58, 14], [10, 28, 5]],
  ["answers.compare", "owner", answers.compare, (w) => ({ ...customer(w), formKey: "massageq", limit: 20 }), [250, 58, 92], [30, 28, 12]],
  ["forms.list", "owner", forms.list, () => ({}), [3, 11, 3], [3, 11, 3]],
  ["activities.list", "owner", activities.list, () => ({}), [3, 4, 3], [3, 4, 3]],
  ["day.contact", "owner", day.contact, customer, [13, 25, 6], [4, 6, 3]],
  ["day.bookOptions", "owner", day.bookOptions, customer, [245, 63, 225], [35, 14, 27]],
  ["day.freeTimes", "owner", day.freeTimes, (w) => ({ serviceId: w.appointment.serviceId, date: "2026-12-24" }), [230, 10, 195], [52, 10, 42]],
  ["stay.details", "owner", stay.details, onStay, [6, 11, 5], [6, 11, 5]],
  ["stay.registrationState", "owner", stay.registrationState, onStay, [7, 10, 5], [7, 10, 5]],
  ["stay.balance", "owner", stay.balance, onStay, [5, 10, 4], [5, 10, 4]],
  // "To pay" reads each open bill of the shop by its rows, and a transaction row what it covers and how it was
  // paid: both capped, and neither grows with the years a customer has been coming.
  ["money.unpaid", "owner", customerMoney.unpaid, money, [170, 110, 180], [130, 88, 110]],
  ["money.transactions", "owner", customerMoney.transactions, (w) => ({ ...money(w), cursor: null, kind: null }), [585, 320, 530], [160, 137, 138]],
  ["money.balances", "owner", customerMoney.balances, money, [24, 115, 9], [5, 15, 4]],
  ["money.payments", "owner", customerMoney.payments, (w) => ({ ...customer(w), kind: "visit", id: w.appointment._id }), [24, 28, 10], [5, 9, 4]],
  ["money.refundTargets", "owner", customerMoney.refundTargets, (w) => ({ ...customer(w), source: { appointmentId: w.appointment._id } }), [16, 17, 8], [7, 8, 5]],
  ["papers.list", "owner", taxDocuments.list, (w) => ({ ...customer(w), limit: 20 }), [22, 69, 12], [13, 39, 10]],
  ["companies.list", "owner", customerCompanies.list, customer, [13, 25, 6], [4, 6, 3]],
];

async function measure(w: World, who: VisitPerson, endpoint: unknown, args: Record<string, unknown>): Promise<Limit> {
  return onClock(w.clock, () => w.t.run(async (ctx) => {
    const { db, stats } = countDb(ctx.db);
    const identity = visitIdentity(who);
    await (endpoint as Raw)._handler({ ...ctx, db, auth: { ...ctx.auth, getUserIdentity: async () => identity } }, args);
    return [stats.documents, stats.ranges, Math.ceil(stats.bytes / 1024)];
  }));
}

/**
 * How many reads may wait on one another, with the busy customer: measured plus about a tenth. Each is felt by whoever
 * tapped, so what doesn't need the answer before it is asked beside it (Promise.all, or inGroups for many).
 */
const WAITS: Record<string, number> = {
  "day.list appointments": 12, "day.list stays": 14, "day.next": 11, "visit.open by customer": 15, "visit.open by visit": 13, "visit.open by stay": 11,
  "visit.pastForms": 6, "visit.pastBookings": 7, "care.current": 9, "care.history, 20": 19, "care.history, 3": 14, "files.list": 7, "health.results": 8,
  "answers.prepare": 18, "money.unpaid": 18, "money.transactions": 17, "money.balances": 7,
};
async function waits(w: World, who: VisitPerson, endpoint: unknown, args: Record<string, unknown>): Promise<number> {
  return onClock(w.clock, () => w.t.run(async (ctx) => {
    const { db, stats } = countWaits(ctx.db);
    const identity = visitIdentity(who);
    await (endpoint as Raw)._handler({ ...ctx, db, auth: { ...ctx.auth, getUserIdentity: async () => identity } }, args);
    return stats.waits;
  }));
}

describe("customer visit page read limits", () => {
  it.each(["big", "busy"] as const)("stays within its limits with the %s customer", { timeout: 180_000 }, async (size) => {
    const w = await prepare(size);
    const over: string[] = [];
    for (const [name, who, endpoint, args, big, busy] of READS) {
      const limit = size === "big" ? big : busy;
      const used = await measure(w, who, endpoint, args(w));
      if (process.env.READS) process.stdout.write(`ROW|${size}|${name}|${who}|${used.join("|")}\n`);
      if (used.some((value, index) => value > limit[index])) over.push(`${name} (${who}): read ${used.join("/")}, limit ${limit.join("/")}`);
    }
    expect(over).toEqual([]);
  });

  it("doesn't read one after another what can be read side by side", { timeout: 180_000 }, async () => {
    const w = await prepare("busy");
    const over: string[] = [];
    for (const [name, who, endpoint, args] of READS) {
      const limit = WAITS[name];
      if (limit === undefined) continue;
      const used = await waits(w, who, endpoint, args(w));
      if (process.env.READS) process.stdout.write(`WAITS|${name}|${who}|${used}\n`);
      if (used > limit) over.push(`${name} (${who}): ${used} in a row, limit ${limit}`);
    }
    expect(over).toEqual([]);
    expect(Object.keys(WAITS).filter((name) => !READS.some(([read]) => read === name))).toEqual([]);
  });
});
