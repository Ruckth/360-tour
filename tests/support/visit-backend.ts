/// <reference types="vite/client" />
import { AsyncLocalStorage } from "node:async_hooks";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { resortDayRange } from "../../convex/shared/time";
import schema from "../../convex/schema";
import { jobIsOpen, onClock, type StockClock } from "./stock-clock";
import { VISIT_PEOPLE, VISIT_SWITCHES, type VisitPerson, type VisitScenario, type VisitSwitches } from "./visit-people";
import { giveVisitLists, seedVisit, visitIdentity } from "./visit-seed";

// Parts that add a Convex domain (convex/visits) are picked up by this glob with no change here.
const CONVEX_MODULES = import.meta.glob("../../convex/**/*.ts");

export type VisitFixtureOptions = { scenario?: VisitScenario; switches?: VisitSwitches };

/*
 * The switches are environment variables of the deployment, and every fixture database lives in one server
 * process. So tests/browser/vite.config.ts makes convex code read them from globals, which answer for the
 * database whose function is running. (Unit tests read the real environment: use vi.stubEnv there.)
 */
const switched = new AsyncLocalStorage<readonly string[]>();
for (const name of VISIT_SWITCHES.all) {
  Object.defineProperty(globalThis, `__${name}`, { configurable: true, get: () => switched.getStore()?.includes(name) ? "true" : undefined });
}

/**
 * The database behind tests/browser/customer-visit.html: every query and mutation the pages call runs as the app's
 * own registered Convex function, in memory, so access rules and money are the real ones.
 */
export async function createFixtureBackend(options: VisitFixtureOptions = {}) {
  const clock: StockClock = { now: 0 };
  const switches = options.switches ?? "off";
  if (!(switches in VISIT_SWITCHES)) throw new Error(`Unknown fixture switches ${switches}`);
  const run = <T>(work: () => T) => onClock(clock, () => switched.run(VISIT_SWITCHES[switches], work));
  // Seeded with everything off, so every database holds the same history.
  return onClock(clock, async () => {
    const t = convexTest(schema, CONVEX_MODULES);
    rateLimiter.register(t);
    const ids = await seedVisit(t, clock, options.scenario ?? "day");
    if (switches !== "off") await giveVisitLists(t);
    /*
     * To chase is worked out 5 s after a change, further ahead than this fixture's clock ever runs, so its
     * rows would say "Updating…" for ever. This fixture works them out at once; the others don't.
     */
    async function workOutChase() {
      const rows = await t.run((ctx) => ctx.db.query("customerChase").collect());
      for (const { customerId, stale } of rows) if (stale) await t.mutation(internal.pos.customerFollowUps.refreshChaseOne, { customerId });
    }
    await workOutChase();
    const as = (person: VisitPerson) => {
      if (!(person in VISIT_PEOPLE)) throw new Error(`Unknown fixture person ${person}`);
      return t.withIdentity(visitIdentity(person));
    };

    async function hasOpenJobs() {
      const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      const failed = jobs.find((job) => job.state.kind === "failed");
      if (failed) throw new Error(`Scheduled function ${failed.name} failed`);
      return jobs.some(jobIsOpen);
    }

    // Storing a file's bytes in the in-memory database breaks when anything else runs beside it, so calls take turns.
    let turn: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
      const done = turn.then(work, work);
      turn = done.catch(() => undefined);
      return done;
    };

    return {
      branches: () => ids,
      /** Today's visits with a linked customer, for the FormFill example page. */
      visitsToday: () => run(() => t.run(async (ctx) => {
        const day = resortDayRange();
        const rows = await ctx.db.query("appointments").withIndex("by_start", (q) => q.gte("start", day.start).lt("start", day.end)).collect();
        return (await Promise.all(rows.filter((row) => row.attendeeId && row.status !== "cancelled" && row.status !== "no_show").map(async (row) => {
          const visit = await ctx.db.query("visits").withIndex("by_appointmentId_and_supersededAt", (q) => q.eq("appointmentId", row._id).eq("supersededAt", undefined)).first();
          return {
            visit: `a_${row._id}`, revision: visit?.revision ?? 0, customerId: row.attendeeId!,
            name: (await ctx.db.get(row.attendeeId!))!.name, service: (await ctx.db.get(row.serviceId))?.name ?? "",
          };
        })));
      })),
      /** What was stored and which visit steps are done, for checks the page has no screen for yet. */
      stored: () => run(() => t.run(async (ctx) => ({
        files: (await ctx.db.query("customerFiles").collect()).map(({ kind }) => kind),
        uploaded: (await ctx.db.system.query("_storage").collect()).length,
        signed: (await ctx.db.query("visitFormAnswers").collect()).filter((row) => row.signatureFileId).map((row) => row.formKey),
        steps: (await ctx.db.query("visits").collect()).flatMap((row) => row.steps.map((step) => step.id)),
        answers: (await ctx.db.query("visitFormAnswers").collect()).map(({ formKey, complete }) => ({ formKey, complete })),
        chosen: {
          form: (await ctx.db.query("visitFormAnswers").collect()).flatMap((row) => row.answers?.pressure === undefined ? [] : [row.answers.pressure]),
          booking: (await ctx.db.query("appointmentIntakeAnswers").collect()).flatMap((row) => row.beforeServiceAnswers?.pressure === undefined ? [] : [row.beforeServiceAnswers.pressure]),
        },
      }))),
      /** The branch's tax ID and branch code, as Settings, Receipts would hold them, so tax papers can be made. */
      fillSellerTaxId: () => run(() => t.run(async (ctx) => {
        for (const branch of await ctx.db.query("branches").collect()) await ctx.db.patch(branch._id, { issuer: { ...branch.issuer, taxId: "0105561000003", branchCode: "00000" } });
      })),
      /** An earlier day's "Before massage" (Firm, surgery Yes), its open warning, and a doctor's "gentle only". */
      addHistory: (customerId: Id<"customers">) => run(() => t.run(async (ctx) => {
        const at = Date.now() - 30 * 86_400_000, by = "earlier@example.com";
        const answerId = await ctx.db.insert("visitFormAnswers", {
          customerId, formKey: "massageq", version: 1, date: resortDayRange(at).date, complete: true,
          answers: { pressure: "Firm", scent: "Coconut", new: false }, language: "en", operationKey: "earlier", by, at,
        });
        const warning = { customerId, sensitivity: "care" as const, from: resortDayRange(at).date, open: true, by, at, revision: 1 };
        await ctx.db.insert("customerWarnings", { ...warning, text: "Surgery or pregnancy", source: { kind: "form", answerId, questionKey: "care" }, operationKey: "earlier:care" });
        await ctx.db.insert("customerWarnings", { ...warning, text: "Gentle only", source: { kind: "manual" }, rule: "gentle", operationKey: "earlier:gentle" });
      })),
      /** A returning guest: last month's "Before massage", stored as with health records off (all clear), and a consent in date. */
      addReturning: (customerId: Id<"customers">) => run(() => t.run(async (ctx) => {
        const at = Date.now() - 30 * 86_400_000, row = { customerId, version: 1, date: resortDayRange(at).date, complete: true, language: "en" as const, by: "earlier@example.com", at };
        await ctx.db.insert("visitFormAnswers", { ...row, formKey: "massageq", answers: { pressure: "Medium", scent: "Coconut" }, outcome: "clear", operationKey: "returning:questions" });
        await ctx.db.insert("visitFormAnswers", { ...row, formKey: "massagec", answers: {}, operationKey: "returning:consent" });
      })),
      /** A web chat staff linked to this customer, with one message from them. */
      addChat: (customerId: Id<"customers">) => run(() => t.run(async (ctx) => {
        const at = Date.now();
        const sessionId = await ctx.db.insert("conversations", {
          channel: "web", visitorId: "fixture-chat", visitorName: "Chat Guest", customerId, customerLink: { source: "staff", at, by: "earlier@example.com" },
          createdAt: at, lastSeenAt: at, latestMessageAt: at, lastActivityAt: at, adminSortAt: at, messageCount: 1,
        });
        await ctx.db.insert("messages", { sessionId, role: "user", content: "Is there parking?", timestamp: at });
        return sessionId;
      })),
      /**
       * Somebody with nothing open, for erasing: beside their own stay, an unlinked chat and a lead with their number or
       * address, a friend's stay on their number, another stay on it still to come, a logged reply that names them and has no
       * page, and a staff note. `lines` adds more notes.
       */
      addErasable: (lines = 0) => run(() => t.run(async (ctx) => {
        const at = Date.now(), who = { name: "Pim Testcase", phone: "081 000 9090", digits: "0810009090", email: "pim@testcase.example" };
        const customerId = await ctx.db.insert("customers", { name: who.name, phone: who.phone, phoneDigits: who.digits, phoneLast4: "9090", email: who.email, emailNormalized: who.email, notes: "Likes the sea view", createdBy: "fixture", createdAt: 1, updatedAt: 1 });
        const stay = { ...(await ctx.db.query("bookings").first())!, _id: undefined, _creationTime: undefined, checkIn: "2026-05-02", checkOut: "2026-05-05", status: "confirmed" as const, stayStatus: "checked_out" as const, guestPhone: who.phone, guestPhoneDigits: who.digits, guestEmail: undefined, guestEmailNormalized: undefined, customerLink: undefined };
        await ctx.db.insert("bookings", { ...stay, customerId, guestName: who.name, confirmationCode: "ERASE-1", accessToken: "erase-1" });
        await ctx.db.insert("bookings", { ...stay, customerId: undefined, guestName: "Wilhelmina Featherstonehaugh-Lindqvist", confirmationCode: "ERASE-2", accessToken: "erase-2" });
        const later = (days: number) => resortDayRange(at + days * 86_400_000).date;
        await ctx.db.insert("bookings", { ...stay, customerId: undefined, guestName: "Nils Later", checkIn: later(20), checkOut: later(22), stayStatus: undefined, confirmationCode: "ERASE-3", accessToken: "erase-3" });
        await ctx.db.insert("channelEvents", { channel: "facebook", eventKey: "erase-echo", recipient: "fixture-guest", eventType: "echo", messageText: "Dear Pim Testcase, see you soon", status: "ignored", processingStartedAt: at, createdAt: at, updatedAt: at });
        const sessionId = await ctx.db.insert("conversations", { channel: "whatsapp", visitorId: "whatsapp:66810009090", visitorName: "Pim", visitorPhone: "+66810009090", createdAt: at, lastSeenAt: at, latestMessageAt: at, lastActivityAt: at, adminSortAt: at, messageCount: 1 });
        await ctx.db.insert("messages", { sessionId, role: "user", content: "Do you have a late boat?", timestamp: at });
        await ctx.db.insert("leads", { email: who.email, source: "chat", createdAt: at });
        const [staff] = await ctx.db.query("staff").take(1);
        for (let day = 0; day <= lines; day++) await ctx.db.insert("staffTimeOff", { staffId: staff._id, start: at + day * 86_400_000, end: at + day * 86_400_000 + 3_600_000, label: day ? `Swap ${day} for Pim Testcase` : "Call Pim Testcase back on 081-000-9090 about the ferry" });
        return customerId;
      })),
      /** More of today than one page of the list holds, all typed names without a customer. */
      addManyVisits: (count: number) => run(() => t.run(async (ctx) => {
        const day = resortDayRange();
        const first = (await ctx.db.query("appointments").withIndex("by_start", (q) => q.gte("start", day.start).lt("start", day.end)).first())!;
        const row = { ...first, _id: undefined, _creationTime: undefined, attendeeId: undefined };
        for (let n = 0; n < count; n++) await ctx.db.insert("appointments", { ...row, status: "booked", guestName: `Guest ${n}`, accessToken: `many-${n}`, confirmationCode: `MANY-${n}` });
      })),
      /** An online stay for today that nobody paid, linked by its typed contact to a customer who isn't otherwise here. */
      addUnpaidStay: () => run(() => t.run(async (ctx) => {
        const day = resortDayRange();
        const customerId = await ctx.db.insert("customers", { name: "Malee Real", phone: "081 000 7777", phoneDigits: "0810007777", createdBy: "fixture", createdAt: 1, updatedAt: 1 });
        const row = { ...(await ctx.db.query("bookings").first())!, _id: undefined, _creationTime: undefined, stayStatus: undefined };
        await ctx.db.insert("bookings", {
          ...row, customerId, customerLink: { source: "auto", at: 1, by: "system:web" }, source: "web", status: "pending", paymentStatus: "pending",
          guestName: "Online Guest", checkIn: day.date, checkOut: resortDayRange(day.end + 3_600_000).date, confirmationCode: "ONLINE-1",
        });
      })),
      /** The walk-in of today, already being treated and still without a customer. */
      beginWalkIn: () => run(() => t.run(async (ctx) => {
        const day = resortDayRange();
        const rows = await ctx.db.query("appointments").withIndex("by_start", (q) => q.gte("start", day.start).lt("start", day.end)).collect();
        const row = rows.find((item) => !item.attendeeId && item.status !== "cancelled" && item.status !== "no_show")!;
        await ctx.db.patch(row._id, { status: "in_service" });
        return row.guestName;
      })),
      /** /api/customer-file: the app's own HTTP actions, as this person. Bytes cross as base64. */
      customerFile: (person: VisitPerson, request: { method: string; query: string; headers: Record<string, string>; body: string | null }) => inTurn(() => run(async () => {
        const headers = { ...request.headers };
        delete headers.authorization;
        const response = await as(person).fetch(`/customer-file${request.query}`, { method: request.method, headers, ...(request.body === null ? {} : { body: Buffer.from(request.body, "base64") }) });
        return { status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()).toString("base64") };
      })),
      readFixtureQuery: (person: VisitPerson, name: string, args: Record<string, unknown>) =>
        inTurn(() => run(() => as(person).query(makeFunctionReference<"query">(name), args))),
      runFixtureMutation: (person: VisitPerson, name: string, args: Record<string, unknown>) => inTurn(() => run(async () => {
        const value: unknown = await as(person).mutation(makeFunctionReference<"mutation">(name), args);
        await workOutChase();
        return { value, scheduled: await hasOpenJobs() };
      })),
      /** Every past sale added up once for Marketing's reports, as the job after an update does. */
      fillReports: () => run(() => t.mutation(internal.marketing.reportRows.fill, {}).then(() => null)),
      settle: () => run(async () => {
        while (await hasOpenJobs()) {
          await new Promise((resolve) => { setTimeout(resolve, 0); });
          await t.finishInProgressScheduledFunctions();
        }
        await workOutChase();
      }),
    };
  });
}
