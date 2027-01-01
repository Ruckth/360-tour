import type { TestConvex } from "convex-test";
import type { Id, TableNames } from "../../convex/_generated/dataModel";
import type { MutationCtx } from "../../convex/_generated/server";
import type schema from "../../convex/schema";
import { resortDayRange } from "../../convex/shared/time";
import { VISIT_PEOPLE } from "./visit-people";

/**
 * Makes one invented customer big and today busy, on top of visit-seed, for read limits: years of visits over
 * ten merged profiles, hundreds of bills, files and results, and two hundred appointments today. Rows are
 * copies of the seed's own rows, so their shapes are the app's.
 */
const BULK = {
  profiles: 10, visitsPerProfile: 50, staysPerProfile: 8, receiptsPerProfile: 30, openBills: 22,
  files: 200, results: 30, warnings: 10, todayAppointments: 200, todayStays: 20,
} as const;

type Row = Record<string, unknown>;
const DAY = 86_400_000;

async function rowsOf(ctx: MutationCtx, table: TableNames) {
  return await ctx.db.query(table).collect() as unknown as (Row & { _id: string })[];
}
/** A copy of a row with some fields changed; an `undefined` field is left out. */
async function copy<Table extends TableNames>(ctx: MutationCtx, table: Table, row: Row, changes: Row) {
  const next: Row = { ...row, ...changes };
  delete next._id;
  delete next._creationTime;
  for (const [key, value] of Object.entries(next)) if (value === undefined) delete next[key];
  return await ctx.db.insert(table, next as never);
}

export type BulkSizes = { [Key in keyof typeof BULK]: number };

export async function bulkVisit(t: TestConvex<typeof schema>, nicha: Id<"customers">, sizes: Partial<BulkSizes> = {}) {
  const size: BulkSizes = { ...BULK, ...sizes };
  return t.run(async (ctx) => {
    const now = Date.now(), day = resortDayRange(now);
    const owner = VISIT_PEOPLE.owner.email;
    const base = (await ctx.db.get(nicha))! as unknown as Row;
    const profiles: Id<"customers">[] = [nicha];
    for (let n = 1; n < size.profiles; n++) {
      profiles.push(await copy(ctx, "customers", base, {
        name: `Nicha Sutham ${n}`, phone: undefined, phoneDigits: undefined, phoneLast4: undefined, email: undefined, emailNormalized: undefined,
        mergedInto: nicha, mergedAt: now - DAY,
      }));
    }
    const appointments = await rowsOf(ctx, "appointments");
    const theirs = appointments.find((row) => row.attendeeId === nicha && row.status === "completed")!;
    const booked = appointments.find((row) => row.attendeeId === nicha && row.status === "arrived")!;
    const orders = await rowsOf(ctx, "orders");
    const paid = orders.find((row) => row.customerId === nicha && row.appointmentId === theirs._id)!;
    const lines = (await rowsOf(ctx, "orderLines")).filter((row) => row.orderId === paid._id);
    const tenders = (await rowsOf(ctx, "orderPayments")).filter((row) => row.orderId === paid._id);
    const stay = (await rowsOf(ctx, "bookings")).find((row) => row.customerId === nicha)!;
    const serviceId = theirs.serviceId as Id<"services">;

    let n = 0;
    for (const customerId of profiles) {
      for (let v = 0; v < size.visitsPerProfile; v++) {
        // Five years back, one visit a slot, so no two share a time.
        const start = day.start - (5 + ++n * 3.6) * DAY + 3 * 3_600_000;
        const appointmentId = await copy(ctx, "appointments", theirs, {
          attendeeId: customerId, start, end: start + 3_600_000, accessToken: `bulk-${n}`, confirmationCode: `BULK-${n}`, createdAt: start, notes: "Invented note from that day.",
        });
        const date = new Date(start + 7 * 3_600_000).toISOString().slice(0, 10);
        const visitId = await ctx.db.insert("visits", {
          appointmentId, serviceId, date, customerId, activityKey: "massage", activityRevision: 0, forms: [], steps: [], revision: 1,
          createdAt: start, createdBy: owner, updatedAt: start,
        });
        const written = { customerId, visitId, date, operationKey: `bulk:${n}`, revision: 1, by: owner, at: start };
        await ctx.db.insert("bodyMaps", { ...written, spots: [{ side: "back", zone: "low", mark: "focus" }], pressure: "medium" });
        await ctx.db.insert("careNotes", { ...written, text: "Invented note: shoulders tight.", quick: ["Keep talk low"] });
        await ctx.db.insert("visitFormAnswers", {
          customerId, visitId, formKey: "massageq", version: 1, date, complete: true, answers: { pressure: "Medium", scent: "Coconut" },
          language: "en", operationKey: `bulk:answer:${n}`, by: owner, at: start,
        });
      }
      for (let s = 0; s < size.staysPerProfile; s++) {
        const checkIn = new Date(day.start - (20 + s * 60) * DAY).toISOString().slice(0, 10);
        const checkOut = new Date(day.start - (17 + s * 60) * DAY).toISOString().slice(0, 10);
        await copy(ctx, "bookings", stay, {
          customerId, checkIn, checkOut, confirmationCode: `BULKS-${++n}`, idempotencyKey: undefined, stayStatus: "checked_out",
          status: "completed", accessToken: `bulk-stay-${n}`,
        });
      }
      for (let r = 0; r < size.receiptsPerProfile; r++) {
        const at = day.start - (6 + ++n * 0.7) * DAY;
        const orderId = await copy(ctx, "orders", paid, {
          customerId, appointmentId: undefined, orderNumber: 10_000 + n, receiptNumber: 10_000 + n, settleKey: `bulk-settle-${n}`,
          createdAt: at, paidAt: at, paymentEffectiveAt: at, updatedAt: at,
        });
        for (const line of lines) await copy(ctx, "orderLines", line, { orderId, appointmentId: undefined, createdAt: at });
        for (const tender of tenders) await copy(ctx, "orderPayments", tender, { orderId, createdAt: at });
      }
    }
    for (let b = 0; b < size.openBills; b++) {
      const at = day.start - (1 + b) * DAY;
      const orderId = await copy(ctx, "orders", paid, {
        customerId: profiles[b % profiles.length], appointmentId: undefined, orderNumber: 20_000 + b, receiptNumber: undefined, settleKey: undefined,
        status: "draft", due: paid.total, paidAt: undefined, paidBy: undefined, paymentEffectiveAt: undefined, settledRevision: undefined,
        affiliateSnapshot: undefined, createdAt: at, updatedAt: at,
      });
      for (const line of lines) await copy(ctx, "orderLines", line, { orderId, appointmentId: undefined, createdAt: at });
    }

    const storageId = await ctx.storage.store(new Blob(["x"], { type: "image/jpeg" }));
    const consentId = await ctx.db.insert("healthConsents", {
      customerId: nicha, state: "agreed", wordingVersion: "1", language: "en", how: "signed", operationKey: "bulk:consent", by: owner, at: now - 400 * DAY,
    });
    for (let f = 0; f < size.files; f++) {
      const customerId = profiles[f % profiles.length];
      await ctx.db.insert("customerFiles", {
        customerId, area: "massage", kind: "photo", sensitivity: "plain", storageId, thumbStorageId: storageId, contentType: "image/jpeg", size: 1,
        angle: "front", takenAt: now - f * 9 * DAY, takenBy: owner, uploadedAt: now - f * 9 * DAY, revision: 1,
      });
    }
    for (let r = 0; r < size.results; r++) {
      await ctx.db.insert("healthResults", {
        customerId: profiles[r % profiles.length], kind: "vitals", date: new Date(day.start - (r + 1) * 30 * DAY).toISOString().slice(0, 10),
        values: [{ key: "systolic", label: "Systolic", value: 130, unit: "mmHg" }, { key: "diastolic", label: "Diastolic", value: 84, unit: "mmHg" }, { key: "weight", label: "Weight", value: 82, unit: "kg" }],
        source: "typed", consentId, operationKey: `bulk:result:${r}`, by: owner, at: now - (r + 1) * 30 * DAY,
      });
    }
    for (let w = 0; w < size.warnings; w++) {
      await ctx.db.insert("customerWarnings", {
        customerId: profiles[w % profiles.length], text: `Invented warning ${w}`, sensitivity: "care", source: { kind: "manual" },
        from: "2026-01-01", open: true, operationKey: `bulk:warning:${w}`, by: owner, at: now - w * DAY, revision: 1,
      });
    }
    for (const what of ["health", "photos"] as const) {
      for (const person of Object.values(VISIT_PEOPLE)) {
        await ctx.db.insert("careReads", { customerId: nicha, viewer: person.email, day: day.date, what, times: 1, firstAt: now, lastAt: now });
      }
    }

    // Today: other customers, each with their own profile, and stays that cover today.
    const todayCustomers: Id<"customers">[] = [];
    for (let i = 0; i < size.todayAppointments; i++) {
      const customerId = await copy(ctx, "customers", base, {
        name: `Guest ${i}`, phone: undefined, phoneDigits: undefined, phoneLast4: undefined, email: undefined, emailNormalized: undefined, notes: undefined,
      });
      todayCustomers.push(customerId);
      const start = day.start + 8 * 3_600_000 + i * 120_000;
      await copy(ctx, "appointments", booked, {
        attendeeId: customerId, guestName: `Guest ${i}`, status: ["booked", "arrived", "completed"][i % 3], start, end: start + 3_600_000,
        // Only an arrived one still has its tap to undo.
        statusStep: i % 3 === 1 ? booked.statusStep : undefined,
        accessToken: `day-${i}`, confirmationCode: `DAY-${i}`,
      });
    }
    for (let i = 0; i < size.todayStays; i++) {
      await copy(ctx, "bookings", stay, {
        customerId: todayCustomers[i], checkIn: day.date, checkOut: new Date(day.start + 3 * DAY + 12 * 3_600_000).toISOString().slice(0, 10),
        confirmationCode: `DAYS-${i}`, idempotencyKey: undefined, stayStatus: undefined, status: "confirmed", accessToken: `day-stay-${i}`,
      });
    }
    return { profiles };
  });
}
