/** What has to be finished before erasing someone, what may still be theirs, and what they lose by it. */
import type { Doc, Id, TableNames } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { latestRefunds } from '../../../bookings/model';
import { billsOwedBy } from '../../../pos/model';
import { serviceCheckoutExpiresAt } from '../../../shared/serviceRange';
import { checkoutExpiresAt } from '../../../shared/siteSettings';
import { DAY_MS, resortDateLabel, resortDayRange } from '../../../shared/time';
import { emptyIdentity, addContacts } from './identity';
import { leaveOutOthers } from './others';
import type { Row } from './paths';

/** `todo` says what to do about it on the page the link opens. */
export type Blocker = { label: string; todo: string; href: string };
/** A stay or visit to come under their number that isn't linked to them: the owner is asked, not stopped. */
export type Question = { label: string; href: string };

/** Rows of one kind per profile looked at. */
const LOOK = 100;
/**
 * Stays, and appointments, of one profile gone through to find what is open. With more than this the answer
 * would not be whole, so erasing is refused: what it does can't be taken back.
 */
const SOURCES = 500;
/** Payments of one state looked at, for the few tables read by state only. */
const UNDER_WAY = 500;
/** Stripe sends a refund within this; one still "pending" later is not on its way any more and stops nobody. */
const REFUND_MS = 14 * DAY_MS;

const stayPage = (id: Id<'bookings'>) => `/admin/hotel?booking=${id}`;
const visitPage = (visit: Doc<'appointments'>) => `/admin/staff/calendar?date=${resortDayRange(visit.start).date}&appointment=${visit._id}`;
const stayLabel = (stay: Doc<'bookings'>) => `Stay from ${resortDateLabel(stay.checkIn)}`;
/** A label within a sentence: only its first letter changes. */
const inside = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);
const visitLabel = (visit: Doc<'appointments'>) => `Appointment on ${resortDateLabel(resortDayRange(visit.start).date)}`;

const stayToCome = (stay: Doc<'bookings'>, day = resortDayRange()) => stay.status !== 'cancelled' && stay.stayStatus !== 'checked_out' && stay.checkOut >= day.date;
const visitToCome = (visit: Doc<'appointments'>, day = resortDayRange()) => ['booked', 'arrived', 'in_service'].includes(visit.status) && visit.start >= day.start;
/** A stay or visit that isn't over: the owner is asked about it by itself. */
export const toCome = (table: TableNames, row: Row) =>
  table === 'bookings' ? stayToCome(row as unknown as Doc<'bookings'>) : table === 'appointments' && visitToCome(row as unknown as Doc<'appointments'>);

/**
 * When a refund Stripe was asked for stops counting as under way; null when it isn't. Its newest word on that very
 * refund decides, for REFUND_MS at most; before the first one, or while Stripe's name for it isn't known, the time
 * it was asked for does. The payment's own "done" adds up every refund, so with word of another one it isn't enough.
 */
async function refundUntil(ctx: QueryCtx, payment: Doc<'bookingPayments'>): Promise<number | null> {
  const { rangeRefund: refund, providerPaymentIntentId: paid } = payment, now = Date.now();
  if (!refund || refund.status === 'failed') return null;
  const reported = paid ? await latestRefunds(ctx, paid) : [];
  const request = await ctx.db.query('stayRefundRequests').withIndex('by_paymentId', q => q.eq('paymentId', payment._id)).unique();
  // Without a request it was asked for before those were kept: any word counts, as then.
  const news = request ? reported.filter(event => event.objectId === request.refundId) : reported;
  if (refund.status === 'succeeded' && (!request || news.length === reported.length && !news.some(event => event.state === 'waiting'))) return null;
  const until = news.filter(event => event.state === 'waiting').map(event => event.eventCreated * 1000 + REFUND_MS);
  if (request && !news.length) until.push(request.requestedAt + REFUND_MS);
  const last = Math.max(0, ...until);
  return last > now ? last : null;
}
const waitForStripe = (until: number) => `Wait until Stripe has sent it. It closes by itself, by ${resortDateLabel(resortDayRange(until).date)} at the latest.`;

/** What one profile with full lists may still read or change in this transaction. Convex stops the whole of it past its limits, with words of its own. */
const ROOM = { databaseQueries: 1000, documentsRead: 4000, documentsWritten: 1000, bytesRead: 3_000_000 } as const;
export async function hasRoom(ctx: QueryCtx) {
  const left = await ctx.meta.getTransactionMetrics();
  return Object.entries(ROOM).every(([limit, need]) => left[limit as keyof typeof ROOM].remaining >= need);
}
export const TOO_MANY = 'This customer has more records than can be erased in one go. Ask support to do it.';
const tooMany = (customerId: Id<'customers'>): Blocker[] => [{ label: 'Too many records', todo: TOO_MANY, href: `/admin/customers/${customerId}` }];

/** Upcoming stays and visits, open bills and money under way: each with what to do and where. */
export async function blockers(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]): Promise<Blocker[]> {
  const found: Blocker[] = [], day = resortDayRange(), now = Date.now(), ids = new Set<string>(customerIds);
  const bills = new Set<Id<'orders'>>(), stays = new Map<string, Doc<'bookings'>>(), visits = new Map<string, Doc<'appointments'>>();
  const billLabel = (order: Doc<'orders'>) => order.receiptNumber === undefined ? 'Open bill' : `Bill ${order.receiptNumber}`;
  const bill = async (order: Doc<'orders'>) => {
    if (bills.has(order._id)) return;
    bills.add(order._id);
    // A payment under way holds the bill until it ends.
    const paying = order.activeAttemptId !== undefined || order.activeOnlineAttemptId !== undefined;
    if (paying) found.push({ label: `Payment on ${inside(billLabel(order))}`, todo: 'Finish or cancel the payment.', href: `/admin/checkout?order=${order._id}` });
    else if (order.status === 'draft' && order.hasItems) found.push({ label: billLabel(order), todo: 'Take payment, or discard the bill.', href: `/admin/checkout?order=${order._id}` });
  };
  const refunds = new Map<string, number>();
  const paidFor = new Set<Id<'appointments'>>();
  const waitsFor = (stay: Doc<'bookings'>, until: number) => { stays.set(stay._id, stay); refunds.set(stay._id, Math.max(until, refunds.get(stay._id) ?? 0)); };
  for (const customerId of customerIds) {
    if (!await hasRoom(ctx)) return tooMany(customerIds[0]);
    const bookings = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId)).order('desc').take(SOURCES + 1);
    if (bookings.length > SOURCES) return tooMany(customerIds[0]);
    for (const booking of bookings) {
      if (!await hasRoom(ctx)) return tooMany(customerIds[0]);
      stays.set(booking._id, booking);
      const href = stayPage(booking._id), label = stayLabel(booking);
      if (booking.status !== 'cancelled' && booking.stayStatus !== 'checked_out' && (booking.checkOut >= day.date || booking.stayStatus === 'checked_in')) {
        found.push({ label, todo: booking.stayStatus === 'checked_in' ? 'Check them out.' : 'Wait until it is over, or cancel it.', href });
      }
      // A payment on its way moves the time too; past it staff check the payment, and nobody waits for it here.
      if (checkoutExpiresAt(booking) > now) found.push({ label: `Card payment page for ${inside(label)}`, todo: 'Wait until it is paid or runs out. It closes by itself.', href });
      for (const payment of await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(LOOK)) {
        const until = await refundUntil(ctx, payment);
        if (until) waitsFor(booking, until);
      }
      for (const order of await ctx.db.query('orders').withIndex('by_bookingId_and_status', q => q.eq('bookingId', booking._id).eq('status', 'draft')).take(LOOK)) await bill(order);
    }
    const appointments = await ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', customerId)).order('desc').take(SOURCES + 1);
    // Booked by them for someone who has no profile: theirs to pay, so its bill is looked for too.
    const booked = await ctx.db.query('appointments').withIndex('by_reportCustomerId_and_paymentStatus_and_start', q => q.eq('reportCustomerId', customerId)).order('desc').take(SOURCES + 1);
    if (appointments.length > SOURCES || booked.length > SOURCES) return tooMany(customerIds[0]);
    for (const visit of booked) if (!visit.attendeeId) paidFor.add(visit._id);
    for (const visit of appointments) {
      if (!await hasRoom(ctx)) return tooMany(customerIds[0]);
      visits.set(visit._id, visit);
      const href = visitPage(visit), label = visitLabel(visit);
      if (visit.status === 'in_service') found.push({ label, todo: 'Finish the service.', href });
      else if (['booked', 'arrived'].includes(visit.status) && visit.start >= day.start) found.push({ label, todo: 'Wait until it is over, or cancel it.', href });
      if (serviceCheckoutExpiresAt(visit) > now) found.push({ label: `Card payment page for ${inside(label)}`, todo: 'Wait until it is paid or runs out. It closes by itself.', href });
      for (const refund of await ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visit._id).gt('recordedAt', now - REFUND_MS)).take(LOOK)) {
        if (refund.status === 'pending') found.push({ label: `Refund for ${inside(label)}`, todo: 'Wait until Stripe has sent it. It closes by itself.', href });
      }
      for (const order of await ctx.db.query('orders').withIndex('by_appointmentId_and_status', q => q.eq('appointmentId', visit._id).eq('status', 'draft')).take(LOOK)) await bill(order);
    }
    for (const order of await ctx.db.query('orders').withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customerId).eq('status', 'draft')).take(LOOK)) await bill(order);
  }

  if (!await hasRoom(ctx)) return tooMany(customerIds[0]);
  // Their own row on a bill that is nobody's yet, another guest's stay included: they still owe their part of it.
  const sources = [...[...stays.keys()].map(id => ({ bookingId: id as Id<'bookings'> })), ...[...visits.keys(), ...paidFor].map(id => ({ appointmentId: id as Id<'appointments'> }))];
  const owing = await billsOwedBy(ctx, new Set(customerIds), sources, () => hasRoom(ctx));
  if (!owing.complete || !await hasRoom(ctx)) return tooMany(customerIds[0]);
  for (const order of owing.bills) {
    // Listed already, or held by a payment under way: the same words as for any other bill.
    if (bills.has(order._id) || order.activeAttemptId || order.activeOnlineAttemptId) { await bill(order); continue; }
    bills.add(order._id);
    found.push({ label: `Their items on ${inside(billLabel(order))}`, todo: 'Take payment for their items, or remove them from the bill.', href: `/admin/checkout?order=${order._id}` });
  }

  /** A row on one of their stays or bills, wherever in time that is. */
  const theirStay = async (id: Id<'bookings'> | undefined) => {
    const stay = id && (stays.get(id) ?? await ctx.db.get(id));
    return stay && ids.has(stay.customerId ?? '') ? stay : null;
  };
  const theirBill = async (id: Id<'orders'> | undefined) => {
    const order = id && await ctx.db.get(id);
    if (!order) return null;
    const visit = !order.customerId && !order.bookingId && order.appointmentId ? visits.get(order.appointmentId) ?? await ctx.db.get(order.appointmentId) : null;
    return ids.has(order.customerId ?? visit?.attendeeId ?? '') || !order.customerId && await theirStay(order.bookingId) ? order : null;
  };
  for (const check of await ctx.db.query('guestTransferChecks').withIndex('by_state_and_dueAt', q => q.eq('state', 'submitted')).take(UNDER_WAY)) {
    if (await theirStay(check.bookingId) || await theirBill(check.orderId)) found.push({ label: `Bank transfer ${check.reference}`, todo: 'Confirm it or close it.', href: '/admin/transfers' });
  }
  for (const event of await ctx.db.query('stayGatewayEvents').withIndex('by_state_and_nextCheckAt', q => q.eq('state', 'waiting').gt('nextCheckAt', now)).take(UNDER_WAY)) {
    const stay = await theirStay(event.bookingId);
    if (stay && event.kind.startsWith('refund')) {
      const until = event.eventCreated * 1000 + REFUND_MS;
      if (until > now) waitsFor(stay, until);
    } else if (stay) found.push({ label: `Online payment for ${inside(stayLabel(stay))}`, todo: `Wait for Stripe. It closes by itself, by ${resortDateLabel(resortDayRange(event.nextCheckAt!).date)} at the latest.`, href: stayPage(stay._id) });
  }
  for (const [id, until] of refunds) found.push({ label: `Refund for ${inside(stayLabel(stays.get(id)!))}`, todo: waitForStripe(until), href: stayPage(stays.get(id)!._id) });
  // A failed or manual one waits for staff, not for the gateway: it stops nobody.
  for (const state of ['requested', 'unknown', 'accepted_by_provider'] as const) {
    for (const refund of await ctx.db.query('onlineRefunds').withIndex('by_state_and_updatedAt', q => q.eq('state', state)).order('desc').take(UNDER_WAY)) {
      const order = await theirBill(refund.orderId);
      if (order) found.push({ label: `Online refund on ${inside(billLabel(order))}`, todo: 'Wait until the payment company has sent it. It closes by itself.', href: `/admin/checkout?order=${order._id}` });
    }
  }
  // A return that was started needs its own request to be carried on.
  for (const customerId of customerIds) {
    for (const order of await ctx.db.query('orders').withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customerId).eq('status', 'paid')).order('desc').take(LOOK)) {
      if (await ctx.db.query('orderReturns').withIndex('by_orderId_and_status', q => q.eq('orderId', order._id).eq('status', 'authorized')).first()) {
        found.push({ label: `Return on ${inside(billLabel(order))}`, todo: 'Finish the return.', href: `/admin/checkout?order=${order._id}` });
      }
    }
  }
  return found;
}

/** Stays and visits still to come under their number or address now, linked to nobody. */
export async function questions(ctx: QueryCtx, profiles: readonly Doc<'customers'>[]): Promise<Question[]> {
  const [profile] = profiles, identity = emptyIdentity(), day = resortDayRange();
  addContacts(identity.now, profile);
  await leaveOutOthers(ctx, new Set<string>(profiles.map(row => row._id)), identity);
  const stays = new Map<string, Doc<'bookings'>>(), visits = new Map<string, Doc<'appointments'>>();
  const { phones, emails } = identity.now;
  for (const digits of phones) {
    for (const row of await ctx.db.query('bookings').withIndex('by_guestPhoneDigits', q => q.eq('guestPhoneDigits', digits)).order('desc').take(LOOK)) stays.set(row._id, row);
    for (const row of await ctx.db.query('appointments').withIndex('by_guestPhoneDigits_and_paymentStatus', q => q.eq('guestPhoneDigits', digits)).order('desc').take(LOOK)) visits.set(row._id, row);
  }
  for (const email of emails) {
    for (const row of await ctx.db.query('bookings').withIndex('by_guestEmailNormalized', q => q.eq('guestEmailNormalized', email)).order('desc').take(LOOK)) stays.set(row._id, row);
    for (const row of await ctx.db.query('appointments').withIndex('by_guestEmailNormalized_and_paymentStatus', q => q.eq('guestEmailNormalized', email)).order('desc').take(LOOK)) visits.set(row._id, row);
  }
  return [
    ...[...stays.values()].filter(row => !row.customerId && stayToCome(row, day)).map(row => ({ label: stayLabel(row), href: stayPage(row._id) })),
    ...[...visits.values()].filter(row => !row.attendeeId && visitToCome(row, day)).map(row => ({ label: visitLabel(row), href: visitPage(row) })),
  ];
}

/** Points stay on the record and can't be used again. Credit, vouchers and packages are shown by the profile's own ledger. */
export async function pointsLost(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
  let points = 0;
  for (const id of customerIds) points += (await ctx.db.query('pointsAccounts').withIndex('by_customerId', q => q.eq('customerId', id)).unique())?.balance ?? 0;
  return points;
}
