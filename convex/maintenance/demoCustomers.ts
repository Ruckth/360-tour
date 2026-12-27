// invariant-only: plain Errors here are operator tooling refusals. User-facing refusals use shared/refuse.
import { v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalMutation } from '../auth/model';
import { requireLocalBackend } from './localOnly';
import { flags } from '../lib/env';
import { resolveCommerceSettings } from '../commerce/model';
import { insertOrder, markCustomerValueStale } from '../pos/model';
import { resortDateTime, resortTodayIso } from '../shared/time';
import { tagNameKey, type TagColor } from '../shared/customerTags';

/**
 * Sample customers for trying the Customers pages by hand (Customers redesign PR 5). Local backends only:
 *   bun run demo:customers            (runs this against `bun run dev`'s backend)
 * Refuses on any deployment outside loopback, and refuses to run twice (every row
 * it writes is created by `system:demo-customers`). It needs the demo resort seed (a branch and villas).
 * Value tiers and To chase rows fill in a few seconds, once the queued recomputes have run.
 *
 * Demo only: the raw inserts below skip the real write paths (revisions, audit rows, idempotency keys), so
 * this is a way to fill the screens, not a fixture for how customers, orders or merges are really written.
 * Tests of those paths go through their own endpoints.
 */
const ACTOR = 'system:demo-customers';
const DAY = 86_400_000;
const baht = (amount: number) => amount * 100;

type Demo = {
  name: string; phone?: string; email?: string; birthday?: string; notes?: string; tags?: string[];
  /** Completed stays, as nights ago they ended, and upcoming ones as nights ahead they start. */
  past?: { endedDaysAgo: number; nights: number; total: number }[];
  next?: { startsInDays: number; nights: number; total: number; deposit?: number };
  inHouse?: { nights: number; total: number };
  /** Paid POS receipts: days ago and the total in baht. */
  receipts?: { daysAgo: number; total: number; item: string }[];
  /** Open bills (unpaid) in baht. */
  openBills?: { total: number; item: string }[];
  credit?: number;
  followUp?: { title: string; dueInDays: number };
  archived?: boolean;
};

const TAGS: Record<string, TagColor> = {
  'Honeymoon': 'rose', 'Vegan': 'green', 'Corporate · Acme': 'violet', 'Repeat guest': 'blue', 'Late checkout': 'teal',
  'Sea view': 'blue', 'Allergy': 'orange', 'Birthday trip': 'amber', 'Do not upsell': 'grey',
};

const CUSTOMERS: Demo[] = [
  { name: 'Nicha Sutham', phone: '+66 81 234 4821', email: 'nicha.sutham@example.com', birthday: '01-24', tags: ['Honeymoon', 'Sea view', 'Vegan', 'Corporate · Acme'],
    past: [{ endedDaysAgo: 40, nights: 4, total: baht(38_000) }, { endedDaysAgo: 200, nights: 3, total: baht(42_000) }], next: { startsInDays: 20, nights: 3, total: baht(42_000), deposit: baht(12_600) },
    receipts: [{ daysAgo: 38, total: baht(1_850), item: 'Minibar and laundry' }, { daysAgo: 12, total: baht(2_000), item: 'Spa package top-up' }], openBills: [{ total: baht(8_500), item: 'Dinner and wine' }], credit: baht(1_500), followUp: { title: 'Confirm airport transfer', dueInDays: 0 }, notes: 'Allergic to peanuts. Likes a late check-out.' },
  { name: 'Kenji Sato', phone: '+66 89 555 3307', email: 'kenji.sato@example.com', tags: ['Repeat guest', 'Late checkout'], past: [{ endedDaysAgo: 90, nights: 3, total: baht(21_000) }, { endedDaysAgo: 300, nights: 2, total: baht(14_000) }], receipts: [{ daysAgo: 88, total: baht(3_200), item: 'Thai massage x2' }] },
  { name: 'Nadia Rahman', email: 'nadia.rahman@example.com', tags: ['Allergy'], birthday: '12-28', past: [{ endedDaysAgo: 400, nights: 2, total: baht(12_000) }] },
  { name: 'Somchai Wongsakul', phone: '+66 86 701 0148', tags: ['Corporate · Acme', 'Do not upsell'], past: [{ endedDaysAgo: 30, nights: 5, total: baht(95_000) }, { endedDaysAgo: 150, nights: 5, total: baht(88_000) }], receipts: [{ daysAgo: 28, total: baht(12_400), item: 'Team dinner' }] },
  { name: 'Lucía Fernández', phone: '+34 612 347 712', email: 'lucia.fernandez@example.com', tags: ['Honeymoon', 'Birthday trip'], birthday: '12-30', past: [{ endedDaysAgo: 60, nights: 6, total: baht(61_000) }], receipts: [{ daysAgo: 58, total: baht(9_800), item: 'Spa couple package' }], next: { startsInDays: 45, nights: 4, total: baht(48_000) } },
  { name: 'Tom Becker', phone: '+49 151 2345 5590', past: [{ endedDaysAgo: 10, nights: 2, total: baht(16_000) }], receipts: [{ daysAgo: 9, total: baht(780), item: 'Breakfast for two' }] },
  { name: 'Mali Chantarasri', phone: '+66 82 118 9042', email: 'mali.c@example.com', tags: ['Repeat guest', 'Vegan'], past: [{ endedDaysAgo: 20, nights: 3, total: baht(24_000) }, { endedDaysAgo: 120, nights: 3, total: baht(24_000) }, { endedDaysAgo: 260, nights: 2, total: baht(15_000) }], receipts: [{ daysAgo: 19, total: baht(1_200), item: 'Cooking class' }], credit: baht(3_000) },
  { name: 'Daniel Weber', email: 'daniel.weber@example.com', past: [{ endedDaysAgo: 520, nights: 2, total: baht(11_000) }] },
  { name: 'Aiko Tanaka', phone: '+81 90 1234 6611', email: 'aiko.tanaka@example.com', tags: ['Sea view'], inHouse: { nights: 4, total: baht(34_000) }, receipts: [{ daysAgo: 1, total: baht(2_400), item: 'Snorkel trip' }], birthday: '12-22' },
  { name: 'James O\'Connor', phone: '+353 87 765 4120', email: 'james.oconnor@example.com', inHouse: { nights: 7, total: baht(70_000) }, openBills: [{ total: baht(3_150), item: 'Bar tab' }], tags: ['Late checkout'] },
  { name: 'Priya Nair', phone: '+91 98765 43210', tags: ['Vegan', 'Allergy'], next: { startsInDays: 6, nights: 5, total: baht(52_000), deposit: baht(15_000) } },
  { name: 'Chen Wei', phone: '+86 138 0013 8000', email: 'chen.wei@example.com', next: { startsInDays: 2, nights: 2, total: baht(18_000) }, past: [{ endedDaysAgo: 220, nights: 3, total: baht(27_000) }] },
  { name: 'Sophie Laurent', email: 'sophie.laurent@example.com', tags: ['Honeymoon'], next: { startsInDays: 70, nights: 7, total: baht(105_000), deposit: baht(31_500) } },
  { name: 'Anan Prasert', phone: '+66 87 332 1177', past: [{ endedDaysAgo: 700, nights: 2, total: baht(9_000) }], receipts: [{ daysAgo: 698, total: baht(1_100), item: 'Dinner' }] },
  { name: 'Ploy Srisuk', phone: '+66 95 880 2216', tags: ['Repeat guest'], receipts: [{ daysAgo: 5, total: baht(2_700), item: 'Facial and massage' }, { daysAgo: 40, total: baht(2_700), item: 'Facial and massage' }, { daysAgo: 75, total: baht(1_900), item: 'Body scrub' }] },
  { name: 'Hannah Müller', phone: '+49 170 5551 2043', email: 'hannah.mueller@example.com', past: [{ endedDaysAgo: 50, nights: 4, total: baht(36_000) }], openBills: [{ total: baht(14_200), item: 'Charter boat deposit' }], followUp: { title: 'Chase boat deposit', dueInDays: -2 } },
  { name: 'Ravi Kapoor', phone: '+91 99887 76655', tags: ['Corporate · Acme'], past: [{ endedDaysAgo: 15, nights: 3, total: baht(30_000) }], receipts: [{ daysAgo: 14, total: baht(5_600), item: 'Meeting room and lunch' }] },
  { name: 'Emma Clarke', phone: '+44 7700 900821', email: 'emma.clarke@example.com', tags: ['Honeymoon', 'Sea view'], past: [{ endedDaysAgo: 100, nights: 6, total: baht(210_000) }, { endedDaysAgo: 330, nights: 5, total: baht(190_000) }], receipts: [{ daysAgo: 99, total: baht(24_000), item: 'Private dinner on the beach' }], credit: baht(10_000) },
  { name: 'Wanida Boonmee', phone: '+66 83 410 7788', tags: ['Birthday trip'], birthday: '12-26', next: { startsInDays: 12, nights: 2, total: baht(15_000) } },
  { name: 'Oliver Smith', email: 'oliver.smith@example.com', past: [{ endedDaysAgo: 5, nights: 2, total: baht(19_000) }] },
  { name: 'Fatima Al-Sayed', phone: '+971 50 123 4567', tags: ['Do not upsell', 'Vegan'], past: [{ endedDaysAgo: 75, nights: 4, total: baht(44_000) }] },
  { name: 'Lars Eriksson', phone: '+46 70 123 45 67', past: [{ endedDaysAgo: 410, nights: 3, total: baht(26_000) }], tags: ['Repeat guest'] },
  { name: 'Narin Kaewsai', phone: '+66 81 777 4040', archived: true, past: [{ endedDaysAgo: 600, nights: 2, total: baht(8_000) }], notes: 'Moved abroad; profile archived.' },
  { name: 'Nicha S.', phone: '+66 81 234 4821', notes: 'Duplicate saved at the front desk; merged into Nicha Sutham.' },
];

const digits = (phone: string) => phone.replace(/\D/g, '');
const ymd = (at: number) => resortTodayIso(at);

async function tagIds(ctx: MutationCtx, now: number) {
  const ids = new Map<string, Id<'customerTags'>>();
  for (const [name, color] of Object.entries(TAGS)) {
    ids.set(name, await ctx.db.insert('customerTags', { name, nameKey: tagNameKey(name), color, customers: 0, createdBy: ACTOR, createdAt: now }));
  }
  return ids;
}

/** Today's treatments for the first three customers, and two things staff should see. All invented. */
async function addVisitDay(ctx: MutationCtx, now: number, made: Id<'customers'>[]) {
  const today = resortTodayIso(now);
  const service = await ctx.db.query('services').first();
  const staff = await ctx.db.query('staff').first();
  if (service && staff) {
    for (const [index, time] of ['11:00', '14:00', '16:30'].entries()) {
      const customer = (await ctx.db.get(made[index]))!;
      const start = resortDateTime(today, time);
      const end = start + service.durationMin * 60_000;
      await ctx.db.insert('appointments', {
        serviceId: service._id, staffId: staff._id, serviceNameSnapshot: service.name, staffNameSnapshot: staff.name, attendeeId: customer._id,
        guestName: customer.name, guestPhone: customer.phone ?? '', guestPhoneDigits: digits(customer.phone ?? ''), source: 'admin', status: 'booked', paymentStatus: 'unpaid',
        start, end, blockedUntil: end, price: service.price, currency: service.currency, amountPaid: 0, amountRefunded: 0,
        confirmationCode: `DEMO-${index + 1}`, accessToken: `demo-${customer._id}`, createdBy: ACTOR, createdAt: now,
      });
    }
  }
  const warnings = [['Allergic to peanuts', made[0]], ['Sore lower back: gentle pressure', made[1]]] as const;
  for (const [text, customerId] of warnings) {
    await ctx.db.insert('customerWarnings', {
      customerId, text, sensitivity: 'care', source: { kind: 'manual' }, from: today, open: true, revision: 1, operationKey: `demo:${customerId}`, by: ACTOR, at: now,
    });
  }
}

export const addDemoCustomers = internalMutation({
  args: { confirm: v.literal('DEMO-CUSTOMERS') },
  handler: async (ctx) => {
    requireLocalBackend('Demo customers');
    const customerRows = await ctx.db.query('customers').take(200);
    if (customerRows.some(row => row.createdBy === ACTOR)) throw new Error('Demo customers already exist here. Nothing was added.');
    if (customerRows.length >= 150) throw new Error('This database already holds many customers; demo customers are for a fresh local backend.');
    const branch = await ctx.db.query('branches').first();
    const properties = await ctx.db.query('properties').take(3);
    if (!branch || !properties.length) throw new Error('Seed the demo resort first (bun run dev seeds it on an empty database).');

    const now = Date.now();
    const today = resortTodayIso(now);
    const tags = await tagIds(ctx, now);
    const settings = resolveCommerceSettings(null);
    const { saleSwitches, revision, ...terms } = settings;
    void saleSwitches;
    const made: Id<'customers'>[] = [];
    let keeper: Id<'customers'> | null = null;
    let stayCount = 0;

    const stay = async (customerId: Id<'customers'>, demo: Demo, checkInDay: number, nights: number, total: number, paid: number, fields: { status: 'confirmed' | 'completed'; stayStatus?: 'checked_in' | 'checked_out' }) => {
      const propertyId = properties[stayCount++ % properties.length]._id;
      const checkIn = ymd(now + checkInDay * DAY);
      const checkOut = ymd(now + (checkInDay + nights) * DAY);
      const bookingId = await ctx.db.insert('bookings', {
        propertyId, guestName: demo.name, guestPhone: demo.phone ?? '+66 80 000 0000', guestPhoneDigits: digits(demo.phone ?? '+66 80 000 0000'),
        ...(demo.email ? { guestEmail: demo.email, guestEmailNormalized: demo.email.toLowerCase() } : {}),
        source: 'admin', customerId, customerLink: { source: 'staff', at: now, by: ACTOR }, checkIn, checkOut, guests: 2, nights,
        subtotal: total, discountAmount: 0, total, currency: 'THB', amountPaid: paid, amountRefunded: 0,
        paymentStatus: paid >= total ? 'paid' : 'pending', status: fields.status, ...(fields.stayStatus ? { stayStatus: fields.stayStatus } : {}),
        createdAt: now - 30 * DAY, createdBy: ACTOR, guestEmailsOff: true,
      });
      // As every recorded payment: money on a stay always has its row.
      if (paid > 0) await ctx.db.insert('bookingPayments', {
        bookingId, origin: 'manual', amount: paid, currency: 'THB', method: 'cash', effectiveAt: now - 30 * DAY, recordedAt: now, recordedBy: ACTOR, refunded: 0, status: 'recorded',
      });
    };
    const order = async (customerId: Id<'customers'>, demo: Demo, total: number, item: string, paidAt: number | null) => {
      const created = await insertOrder(ctx, ACTOR);
      await ctx.db.insert('orderLines', { orderId: created._id, kind: 'extra', name: item, unitPrice: total, catalogUnitPrice: total, currency: 'THB', qty: 1, createdAt: paidAt ?? now });
      await ctx.db.patch(created._id, {
        customerId, total, itemCount: 1, hasItems: true, currency: 'THB', ...(paidAt === null ? { due: total } : {
          status: 'paid' as const, due: 0, paidAt, createdAt: paidAt, updatedAt: paidAt,
          customerSnapshot: { name: demo.name, ...(demo.phone ? { phone: demo.phone } : {}), ...(demo.email ? { email: demo.email } : {}) },
        }),
      });
      if (paidAt !== null) await ctx.db.insert('orderPayments', { orderId: created._id, method: 'cash', amount: total, idempotencyKey: `demo:${created._id}`, createdBy: ACTOR, createdAt: paidAt });
    };

    for (const demo of CUSTOMERS) {
      const mergedDuplicate = demo.name === 'Nicha S.';
      const customerId: Id<'customers'> = await ctx.db.insert('customers', {
        name: demo.name, revision: 1, createdBy: ACTOR, createdAt: now - 400 * DAY, updatedAt: now,
        ...(demo.phone ? { phone: demo.phone, phoneDigits: digits(demo.phone), phoneLast4: digits(demo.phone).slice(-4) } : {}),
        ...(demo.email ? { email: demo.email, emailNormalized: demo.email.toLowerCase() } : {}),
        ...(demo.notes ? { notes: demo.notes } : {}), ...(demo.birthday ? { birthday: demo.birthday, occasionsRevision: 1 } : {}),
        ...(demo.archived ? { archivedAt: now - 30 * DAY } : {}),
        ...(mergedDuplicate && keeper ? { mergedInto: keeper, mergedAt: now - 3 * DAY, archivedAt: now - 3 * DAY, mergeReason: 'Same person saved twice' } : {}),
      });
      if (demo.name === 'Nicha Sutham') keeper = customerId;
      // The merge job a real merge leaves, finished, so the merged profile reads as a completed merge.
      if (mergedDuplicate && keeper) {
        await ctx.db.insert('customerMergeJobs', {
          sourceId: customerId, destinationId: keeper, reason: 'Same person saved twice', actor: ACTOR, status: 'completed', movedOrders: 0, movedBookings: 0,
          before: { sourceId: customerId, destinationId: keeper, source: { name: demo.name, ...(demo.phone ? { phone: demo.phone } : {}) }, destination: { name: 'Nicha Sutham' } },
          createdAt: now - 3 * DAY, updatedAt: now - 3 * DAY, completedAt: now - 3 * DAY,
        });
      }
      made.push(customerId);
      for (const name of demo.tags ?? []) {
        const tagId = tags.get(name);
        if (!tagId) continue;
        await ctx.db.insert('customerTagLinks', { customerId, tagId, addedBy: ACTOR, addedAt: now });
        const tag = (await ctx.db.get(tagId))!;
        await ctx.db.patch(tagId, { customers: tag.customers + 1 });
      }
      for (const past of demo.past ?? []) await stay(customerId, demo, -(past.endedDaysAgo + past.nights), past.nights, past.total, past.total, { status: 'completed', stayStatus: 'checked_out' });
      if (demo.inHouse) await stay(customerId, demo, -1, demo.inHouse.nights, demo.inHouse.total, demo.inHouse.total, { status: 'confirmed', stayStatus: 'checked_in' });
      if (demo.next) await stay(customerId, demo, demo.next.startsInDays, demo.next.nights, demo.next.total, demo.next.deposit ?? 0, { status: 'confirmed' });
      for (const receipt of demo.receipts ?? []) await order(customerId, demo, receipt.total, receipt.item, now - receipt.daysAgo * DAY);
      for (const bill of demo.openBills ?? []) await order(customerId, demo, bill.total, bill.item, null);
      if (demo.credit) {
        const voucherId = await ctx.db.insert('vouchers', {
          faceValue: demo.credit, paidBalance: demo.credit, goodwillBalance: 0, status: 'active', branchId: branch._id, customerId, source: { kind: 'credit' },
          issuedExpiresAt: null, effectiveExpiresAt: null, revision: 1, settingsRevision: revision, terms,
        });
        await ctx.db.insert('voucherEntries', { voucherId, kind: 'issue', sourceKey: `demo:${voucherId}`, createdAt: now - 5 * DAY, actor: ACTOR, guestFact: 'x', before: { paid: 0, goodwill: 0 }, after: { paid: demo.credit, goodwill: 0 } });
      }
      if (demo.followUp) {
        const due = ymd(now + demo.followUp.dueInDays * DAY);
        await ctx.db.insert('followUps', { customerId, kind: 'manual', title: demo.followUp.title, status: 'open', due, openDue: due, revision: 0, createdAt: now, createdBy: ACTOR, ownerEmail: ACTOR, ownerName: 'Demo' });
      }
    }
    // The visit page: today's visits and two warnings, only where the page is on.
    if (flags.customerVisit()) await addVisitDay(ctx, now, made);
    // Tiers and To chase rows: queue each customer's recompute (they run a few seconds after this returns).
    await markCustomerValueStale(ctx, made);
    return { customers: made.length, stays: stayCount, today };
  },
});
