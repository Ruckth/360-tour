import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { staffMutation, staffQuery } from '../../auth/model';
import { flags } from '../../lib/env';
import { seenOnArg } from '../../shared/customerToday';
import { UNDO_PAID_MS } from '../../shared/staffPay/month';
import { requirePayOn } from '../private/pay/access';
import { addPayAdjustment, addPayAdjustments, removePayAdjustment } from '../private/pay/adjustments';
import { countingGaps } from '../private/pay/counting';
import { addDayPay, suggestDayPay } from '../private/pay/dayPay';
import { unpaidMonth } from '../private/pay/mine';
import { closePayMonth, monthExport, monthReport, openingReport, reopenPayMonth } from '../private/pay/months';
import { markPayMonthPaid, markPersonPaid as tickPerson, undoPayMonthPaid, undoPersonPaid as untickPerson } from '../private/pay/paid';

/**
 * Pay › Month: the owner's monthly report, closing and reopening a month, marking it or one person paid, manual bonuses
 * and deductions, day pay from the roster, and the payroll CSV rows. Owner only (`manageTeam`). While STAFF_PAY_ENABLED
 * is off a query answers with nothing and every write refuses. Nothing here moves money: Mark paid only records it.
 */

/** Without a month: last month while it is still open and has anyone in it, else this month. `seenOn` as for customers: the page asks again each day. */
export const report = staffQuery({
  capability: 'manageTeam',
  args: { month: v.optional(v.string()), ...seenOnArg },
  handler: async (ctx, { month }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    return month === undefined ? openingReport(ctx) : monthReport(ctx, month);
  },
});

/** Which days of a month staff pay didn't count, and how many paid bills and visits that left out. */
export const counting = staffQuery({
  capability: 'manageTeam',
  args: { month: v.string() },
  handler: async (ctx, { month }) => flags.staffPay() ? countingGaps(ctx, month) : null,
});

/** What the roster suggests for someone paid by the day or hour; null when there is nothing to suggest. */
export const dayPay = staffQuery({
  capability: 'manageTeam',
  args: { staffId: v.id('staff'), month: v.string() },
  handler: async (ctx, args) => {
    if (!flags.staffPay()) return null;
    // eslint-disable-next-line convex-queries/no-clock -- pay: whether the month has ended; it stays ended
    return suggestDayPay(ctx, { ...args, now: Date.now() });
  },
});

/** Before somebody is archived: the month they would stop seeing in My pay, not paid yet, if their sign-in goes too. */
export const unpaid = staffQuery({
  capability: 'manageTeam',
  args: { staffId: v.id('staff') },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { staffId }) => {
    const staff = flags.staffPay() ? await ctx.db.get(staffId) : null;
    // eslint-disable-next-line convex-queries/no-clock -- pay: this month and the one before, asked once as someone is archived
    return staff && unpaidMonth(ctx, staff, Date.now());
  },
});

export const exportRows = staffQuery({
  capability: 'manageTeam',
  args: { month: v.string() },
  handler: async (ctx, { month }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    return monthExport(ctx, month);
  },
});

export const close = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), expectedRevision: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    return closePayMonth(ctx, { ...args, actor: ctx.staff.email });
  },
});

export const reopen = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), reason: v.string(), expectedRevision: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    return reopenPayMonth(ctx, { ...args, actor: ctx.staff.email });
  },
});

/** Tells the people just ticked that their pay was sent, once the tick can't be undone any more. */
const tellLater = (ctx: MutationCtx, tick: { month: string; paidAt: number; staffIds: Id<'staff'>[] }) =>
  ctx.scheduler.runAfter(UNDO_PAID_MS + 5_000, internal.notifications.staff.paySent, tick);

/** `tell`: the box beside it. The message names the month and no amount. */
export const markPaid = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), expectedRevision: v.number(), tell: v.optional(v.boolean()) },
  handler: async (ctx, { tell, ...args }) => {
    requirePayOn();
    const { revision, paidAt, staffIds } = await markPayMonthPaid(ctx, { ...args, actor: ctx.staff.email });
    if (tell) await tellLater(ctx, { month: args.month, paidAt, staffIds });
    return { revision };
  },
});

export const undoPaid = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), expectedRevision: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    return undoPayMonthPaid(ctx, { ...args, actor: ctx.staff.email });
  },
});

/** One person's pay ticked as sent, in a closed month; the last tick marks the month paid. */
export const markPersonPaid = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), staffId: v.id('staff'), closedAt: v.number(), tell: v.optional(v.boolean()) },
  handler: async (ctx, { tell, ...args }) => {
    requirePayOn();
    const ticked = await tickPerson(ctx, { ...args, actor: ctx.staff.email });
    if (tell) await tellLater(ctx, { month: args.month, paidAt: ticked.paidAt, staffIds: [args.staffId] });
    return ticked;
  },
});

export const undoPersonPaid = staffMutation({
  capability: 'manageTeam',
  args: { month: v.string(), staffId: v.id('staff'), paidAt: v.number() },
  handler: async (ctx, args) => {
    requirePayOn();
    return untickPerson(ctx, { ...args, actor: ctx.staff.email });
  },
});

export const addAdjustment = staffMutation({
  capability: 'manageTeam',
  args: { staffId: v.id('staff'), month: v.string(), amount: v.number(), label: v.string(), reason: v.string() },
  handler: async (ctx, args) => {
    requirePayOn();
    return addPayAdjustment(ctx, { ...args, actor: ctx.staff.email });
  },
});

/** The same bonus or deduction for several people: all of them or none. */
export const addAdjustments = staffMutation({
  capability: 'manageTeam',
  args: { staffIds: v.array(v.id('staff')), month: v.string(), amount: v.number(), label: v.string(), reason: v.string(), requestKey: v.string() },
  handler: async (ctx, args) => {
    requirePayOn();
    return addPayAdjustments(ctx, { ...args, actor: ctx.staff.email });
  },
});

/** Day or hour pay the owner confirmed: one line per person and month. */
export const addDayPayLine = staffMutation({
  capability: 'manageTeam',
  args: { staffId: v.id('staff'), month: v.string(),
    stretches: v.array(v.object({ from: v.string(), unit: v.union(v.literal('day'), v.literal('hour')), rate: v.number(), quantity: v.number() })) },
  handler: async (ctx, args) => {
    requirePayOn();
    return addDayPay(ctx, { ...args, actor: ctx.staff.email });
  },
});

export const removeAdjustment = staffMutation({
  capability: 'manageTeam',
  args: { lineId: v.id('payLines'), reason: v.string() },
  handler: async (ctx, args) => {
    requirePayOn();
    return removePayAdjustment(ctx, { ...args, actor: ctx.staff.email });
  },
});
