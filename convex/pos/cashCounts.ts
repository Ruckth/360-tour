import { v } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { staffMutation, staffQuery, worksAtResort, type StaffActor } from '../auth/model';
import { resortDay } from '../marketing/model';
import { changedSince, COUNT_LATE_MS, COUNT_NOTE_MAX, COUNTS_A_DAY } from '../shared/cashCount';
import { storedPaymentMethod } from '../shared/financeValidators';
import { assertMoney } from '../shared/money';
import { refuse } from '../shared/refuse';
import { resortTodayIso } from '../shared/time';
import { assertValidIsoDate } from '../shared/validation';

/**
 * The end-of-day count: one drawer, one resort day. Whoever may use Checkout at the resort counts today and, until 06:00,
 * the evening before; other days are for those who may see earlier days' amounts, as with receipts
 * (checkoutAccess.canReadCheckoutOrder). The page says which day it counts; the time only says whether that is still
 * allowed. A cashier sees what was expected only after counting, so the count is what is in the drawer and not what should
 * be. It posts nothing.
 */

const methodSum = v.object({ method: storedPaymentMethod, in: v.number(), out: v.number() });
type Actor = Pick<StaffActor, 'role' | 'companyScope' | 'branchIds'>;

async function requireDrawer(ctx: QueryCtx, actor: Actor, day: string, now: number) {
  assertValidIsoDate(day, 'Day');
  if (!await worksAtResort(ctx, actor)) refuse('not_authorized', 'Not authorized');
  if (day > resortTodayIso(now)) refuse('COUNT_LATER', 'That day has not come yet.');
  if (actor.role === 'cashier' && day < resortTodayIso(now - COUNT_LATE_MS)) refuse('COUNT_DAY_OVER', 'That day is over. A manager can still count it.');
}

/** The day's counts, the newest first. */
const countsOf = (ctx: QueryCtx, day: string) => ctx.db.query('cashCounts').withIndex('by_day_and_sequence', q => q.eq('day', day)).order('desc').take(COUNTS_A_DAY);
/** The change the day began with: as counted earlier that day, else what the last count before it left. */
async function startOf(ctx: QueryCtx, day: string, [latest]: Doc<'cashCounts'>[]) {
  if (latest) return { amount: latest.float, day };
  const before = await ctx.db.query('cashCounts').withIndex('by_day_and_sequence', q => q.lt('day', day)).order('desc').first();
  return before && { amount: before.left ?? before.counted, day: before.day };
}

/**
 * One day's counts and what was expected. `expected` is null, and a colleague's count says only who and when, for a
 * cashier who hasn't counted that day yet. Null altogether while the reports the sums come from are being made.
 */
export const day = staffQuery({
  capability: 'checkout',
  args: { day: v.string() },
  returns: v.union(v.null(), v.object({
    otherDays: v.boolean(),
    start: v.union(v.null(), v.object({ amount: v.number(), day: v.string() })),
    expected: v.union(v.null(), v.object({
      methods: v.array(methodSum),
      /** Why the sums may not be all: said beside them. */
      stillAdding: v.boolean(), partial: v.boolean(), otherCurrency: v.boolean(), otherBranches: v.boolean(),
    })),
    counts: v.array(v.object({
      _id: v.id('cashCounts'), at: v.number(), by: v.string(), mine: v.boolean(),
      figures: v.optional(v.object({ counted: v.number(), float: v.number(), methods: v.array(methodSum), changed: v.array(methodSum), left: v.optional(v.number()), note: v.optional(v.string()),
        /** A sale was missing from what was expected when it was counted. */
        salesMissing: v.optional(v.literal(true)) })),
    })),
  })),
  handler: async (ctx, args) => {
    // eslint-disable-next-line convex-queries/no-clock -- access: a cashier sees today and, until 06:00, the evening before, so the server's own time decides
    await requireDrawer(ctx, ctx.staff, args.day, Date.now());
    const [now, counts] = await Promise.all([resortDay(ctx, args.day), countsOf(ctx, args.day)]);
    if (!now) return null;
    const mine = (row: Doc<'cashCounts'>) => row.countedBy === ctx.staff.tokenIdentifier;
    const otherDays = ctx.staff.role !== 'cashier', open = otherDays || counts.some(mine);
    return {
      otherDays, start: await startOf(ctx, args.day, counts), expected: open ? { methods: now.methods, stillAdding: now.stillAdding, partial: now.partial, otherCurrency: now.otherCurrency, otherBranches: now.otherBranches } : null,
      counts: counts.map(row => ({
        _id: row._id, at: row.at, by: row.countedByEmail, mine: mine(row),
        ...(open ? { figures: {
          counted: row.counted, float: row.float, methods: row.methods, changed: changedSince(row.methods, now.methods),
          ...(row.left === undefined ? {} : { left: row.left }), ...(row.note ? { note: row.note } : {}), ...(row.salesMissing ? { salesMissing: true as const } : {}),
        } } : {}),
      })),
    };
  },
});

/**
 * Saves a count with what was expected at that moment. Sent again after a lost answer (`clientKey`), it is the same count.
 * It waits for sales that are being added now, which takes seconds: their money is in the drawer already. One that could
 * not be added holds nobody up, and the count says so.
 */
export const count = staffMutation({
  capability: 'checkout',
  args: { day: v.string(), counted: v.number(), float: v.number(), clientKey: v.string() },
  returns: v.id('cashCounts'),
  handler: async (ctx, args) => {
    await requireDrawer(ctx, ctx.staff, args.day, Date.now());
    assertMoney(args.counted, 'Cash in the drawer', { allowZero: true });
    assertMoney(args.float, 'Cash at the start', { allowZero: true });
    const counts = await countsOf(ctx, args.day), again = counts.find(row => row.clientKey === args.clientKey);
    if (again) return again._id;
    if (counts.length >= COUNTS_A_DAY) refuse('COUNT_LIMIT', 'This day was counted too many times. Ask the owner.');
    const now = await resortDay(ctx, args.day);
    if (!now) refuse('COUNT_NOT_READY', 'The day’s money is still being added up. Try again in a few minutes.');
    if (now.updating) refuse('COUNT_SALES_COMING', 'The last sales are still being added. Save again in a minute.');
    // What stays for the next day is still what was said before, unless less than that was counted now.
    const left = counts[0]?.left;
    return await ctx.db.insert('cashCounts', {
      day: args.day, sequence: (counts[0]?.sequence ?? 0) + 1, counted: args.counted, float: args.float, methods: now.methods,
      countedBy: ctx.staff.tokenIdentifier, countedByEmail: ctx.staff.email, at: Date.now(), clientKey: args.clientKey,
      ...(left !== undefined && left <= args.counted ? { left } : {}), ...(now.stillAdding ? { salesMissing: true as const } : {}),
    });
  },
});

/** What whoever counted adds afterwards: a note, and what stayed in the drawer when some was taken out. Null takes it off. */
export const describe = staffMutation({
  capability: 'checkout',
  args: { countId: v.id('cashCounts'), note: v.union(v.string(), v.null()), left: v.union(v.number(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.countId);
    if (!row || row.countedBy !== ctx.staff.tokenIdentifier) refuse('COUNT_NOT_YOURS', 'Only the person who counted adds to it.');
    await requireDrawer(ctx, ctx.staff, row.day, Date.now());
    if (args.left !== null) assertMoney(args.left, 'Left in the drawer', { allowZero: true });
    const note = args.note?.trim();
    if (note && note.length > COUNT_NOTE_MAX) refuse('COUNT_NOTE_LONG', `Keep the note under ${COUNT_NOTE_MAX} characters.`);
    await ctx.db.patch(row._id, { note: note || undefined, left: args.left ?? undefined });
    return null;
  },
});
