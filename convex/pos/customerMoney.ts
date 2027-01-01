import { v } from 'convex/values';
import { customerQuery, requireCustomerPermission } from '../auth/model';
import { requireCustomerSubject } from '../visits/model';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { canAccessCheckoutOrderBranch } from './private/checkoutAccess';
import { staffCustomerLens } from './private/customerAccess';
import { readBalances, readTransactions, requireRowBranch, startOfDay } from './private/customerMoneyReads';
import { readToPay } from './private/customerToPay';
import { readRowAbout, rowAbout } from './private/customerRowAbout';
import { paymentRow, readRowPayments, transactionKind, transactionRow } from './private/customerTransactions';
import { orderLines } from './private/orderLines';
import { visitCost } from '../shared/serviceAddOns';

/**
 * The visit page's Money tab: the profile's Transactions, Balances and Unpaid (pos/customerHistory),
 * the same figures from the same readers and under the same branch rule, for a person whose list has
 * `money` and who may open this customer. Without `money` nothing of it is sent.
 */

export const transactions = customerQuery({
  permission: 'money',
  args: { customerId: v.id('customers'), cursor: v.union(v.string(), v.null()), kind: v.union(transactionKind, v.null()), today: v.string() },
  returns: v.object({ rows: v.array(transactionRow), next: v.union(v.string(), v.null()), partial: v.boolean(), about: v.array(rowAbout) }),
  handler: async (ctx, args) => {
    const { actor, customer } = await requireCustomerSubject(ctx, 'money', args.customerId);
    startOfDay(args.today);
    const page = await readTransactions(ctx, customer, actor, staffCustomerLens(actor), args);
    const { about, partial } = await readRowAbout(ctx, page.rows);
    return { ...page, about, partial: page.partial || partial };
  },
});

export const payments = customerQuery({
  permission: 'money',
  args: { customerId: v.id('customers'), kind: v.union(v.literal('stay'), v.literal('visit'), v.literal('receipt'), v.literal('bill')), id: v.string() },
  returns: v.object({ payments: v.array(paymentRow), more: v.boolean() }),
  handler: async (ctx, args) => {
    const { actor, customer } = await requireCustomerSubject(ctx, 'money', args.customerId);
    await requireRowBranch(ctx, actor, args.kind, args.id);
    return await readRowPayments(ctx, customer, args.kind, args.id);
  },
});

/**
 * What this customer still has to pay (private/customerToPay): Unpaid's own figures for the open bills,
 * and beside them every stay and visit with money to take, the totals by currency, and whether the
 * viewer may adjust credit here.
 */
export const unpaid = customerQuery({
  permission: 'money',
  args: { customerId: v.id('customers'), today: v.string() },
  handler: async (ctx, args) => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'money', args.customerId);
    startOfDay(args.today);
    const toPay = await readToPay(ctx, customer, customerIds, actor, args.today);
    return { ...toPay, adjustCredit: customer.archivedAt === undefined && staffCustomerLens(actor).adjustCredit };
  },
});

export const balances = customerQuery({
  permission: 'money',
  args: { customerId: v.id('customers'), today: v.string() },
  handler: async (ctx, args) => {
    const { actor, customer } = await requireCustomerSubject(ctx, 'money', args.customerId);
    return await readBalances(ctx, customer, actor, startOfDay(args.today));
  },
});

const APPOINTMENTS = 10;
/**
 * What on one bill, visit or stay the existing refund forms can give money back for: appointments (their
 * refund form), stays (the booking's) and goods (the receipt's own Refund and Return). For `refund`;
 * the appointment and stay forms themselves are for the people who run the resort, so nobody else is sent those.
 */
export const refundTargets = customerQuery({
  permission: 'refund',
  args: { customerId: v.id('customers'), source: v.union(v.object({ orderId: v.id('orders') }), v.object({ appointmentId: v.id('appointments') }), v.object({ bookingId: v.id('bookings') })) },
  returns: v.object({
    appointments: v.array(v.object({
      _id: v.id('appointments'), name: v.string(), currency: v.string(), price: v.number(), revision: v.number(),
      paymentStatus: v.union(v.literal('unpaid'), v.literal('paid'), v.literal('refunded')),
    })),
    bookings: v.array(v.id('bookings')),
    goods: v.boolean(),
  }),
  handler: async (ctx, { customerId, source }) => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'refund', customerId);
    // Refunding is Checkout's: it takes `money` as well.
    await requireCustomerPermission(ctx, 'money');
    const lines = 'orderId' in source ? await orderLines(ctx, source.orderId) : [];
    const order = 'orderId' in source ? await ctx.db.get(source.orderId) : null;
    const owned = await ownsSource(ctx, source, customerIds) && (!order || canAccessCheckoutOrderBranch(actor, order));
    if (!owned) return { appointments: [], bookings: [], goods: false };
    const operations = actor.capabilities.operations === true;
    const appointmentIds = [...new Set('appointmentId' in source ? [source.appointmentId] : lines.flatMap(line => line.appointmentId ? [line.appointmentId] : []))];
    const bookings = [...new Set('bookingId' in source ? [source.bookingId] : lines.flatMap(line => line.bookingId && !line.appointmentId ? [line.bookingId] : []))];
    const appointments = !operations ? [] : (await Promise.all(appointmentIds.slice(0, APPOINTMENTS).map(async id => {
      const row = await ctx.db.get(id), service = row ? await ctx.db.get(row.serviceId) : null;
      return row && { _id: row._id, name: service?.name ?? 'Service', currency: row.currency, price: visitCost(row), revision: row.revision ?? 0, paymentStatus: row.paymentStatus };
    }))).flatMap(row => row ? [row] : []);
    return { appointments, bookings: operations ? bookings : [], goods: lines.some(line => !line.appointmentId && !line.bookingId) };
  },
});

/** The bill, visit or stay is this customer's (or a merged-in profile's); anything else gets nothing. */
async function ownsSource(ctx: QueryCtx, source: { orderId: Id<'orders'> } | { appointmentId: Id<'appointments'> } | { bookingId: Id<'bookings'> }, customerIds: readonly Id<'customers'>[]) {
  let owner: Doc<'customers'>['_id'] | undefined;
  if ('orderId' in source) owner = (await ctx.db.get(source.orderId))?.customerId;
  else if ('bookingId' in source) owner = (await ctx.db.get(source.bookingId))?.customerId;
  else { const row = await ctx.db.get(source.appointmentId); owner = row?.attendeeId ?? row?.reportCustomerId; }
  return owner !== undefined && customerIds.includes(owner);
}
