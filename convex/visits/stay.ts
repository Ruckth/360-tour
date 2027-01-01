import { v } from 'convex/values';
import { customerMutation, customerQuery } from '../auth/model';
import { recordStayStatusChange } from '../bookings/model';
import { requireVisitSubject, requireVisitWrite } from './private/visits';
import { stayBalance, stayDetails, stayOf, stayRegistration } from './private/stay';
import { visitStatus } from './private/visitView';
import { seen } from './validators';

/** Key, registration and balance of a stay (`visit` is a `b_…` address). Part G3 owns this file. */

const handKeyResult = v.object({ bookingRevision: v.number() });

/**
 * Checks the stay in with the key, through the bookings model and nothing else: the booking keeps the one
 * copy of the status. A retry with the same revision and reason changes nothing (the model knows it).
 */
export const handKey = customerMutation({
  permission: 'book',
  args: { visit: v.string(), seen, expectedBookingRevision: v.number(), operationKey: v.string(), reason: v.optional(v.string()) },
  returns: handKeyResult,
  handler: async (ctx, args) => {
    const subject = await requireVisitWrite(ctx, 'book', args);
    const booking = stayOf(subject);
    const { actor } = subject;
    await recordStayStatusChange(ctx, {
      bookingId: booking._id, expectedRevision: args.expectedBookingRevision, status: 'checked_in', reason: args.reason,
    }, { tokenIdentifier: actor.tokenIdentifier, email: actor.email });
    return { bookingRevision: (await ctx.db.get(booking._id))!.revision ?? 0 };
  },
});

const detailsResult = v.object({
  bookingId: v.id('bookings'), propertyId: v.id('properties'), place: v.string(), reference: v.string(), checkIn: v.string(), checkOut: v.string(), nights: v.number(), guests: v.number(),
  status: v.union(v.literal('booked'), v.literal('checked_in'), v.literal('checked_out'), v.literal('cancelled')),
  /** For `handKey`. */
  bookingRevision: v.number(),
  /** This person may open the booking's own edit (change villa or dates). */
  canEdit: v.boolean(),
  /** The transfer booked with the stay; null when there is none. */
  car: v.union(v.null(), v.object({ visit: v.string(), what: v.string(), start: v.number(), withName: v.union(v.null(), v.string()), status: visitStatus, own: v.boolean() })),
  /** The guest's own stay preferences, for `care` or `book`; dietary needs for `care` only. */
  preferences: v.union(v.null(), v.object({
    pillow: v.union(v.null(), v.literal('soft'), v.literal('firm'), v.literal('hypoallergenic')),
    occasion: v.union(v.null(), v.string()), dietary: v.union(v.null(), v.string()),
  })),
});
/** Dates, guests, the airport car and the booking's revision. No money: that needs `money` and the Balance card. */
export const details = customerQuery({
  permission: 'any',
  args: { visit: v.string() },
  returns: detailsResult,
  handler: async (ctx, args) => stayDetails(ctx, await requireVisitSubject(ctx, 'any', args.visit)),
});

const registrationStateResult = v.union(v.null(), v.object({
  bookingId: v.id('bookings'), propertyId: v.id('properties'), needed: v.boolean(), complete: v.boolean(), registered: v.number(), expected: v.number(), canOpen: v.boolean(),
}));
/** What the existing guest register says: counts only, never a name or document. `canOpen`: `ids`, and this villa is assigned to the person. */
export const registrationState = customerQuery({
  permission: 'any',
  args: { visit: v.string() },
  returns: registrationStateResult,
  handler: async (ctx, args) => stayRegistration(ctx, await requireVisitSubject(ctx, 'any', args.visit)),
});

const balanceResult = v.object({
  bookingId: v.id('bookings'), currency: v.string(),
  state: v.union(v.literal('due'), v.literal('deposit'), v.literal('deposit_paid'), v.literal('credit'), v.literal('paid'), v.literal('cancelled'), v.literal('failed')),
  /** The booking page's headline figure for this state. */
  amount: v.number(), total: v.number(), paid: v.number(), stayOwed: v.number(), spa: v.number(), extras: v.number(), extrasApart: v.number(),
  /** What the stay and its spa still cost at Checkout; null = nothing to collect here. */
  collect: v.union(v.null(), v.number()),
  /** Visits of another day already on that bill, still booked: it asks for them besides `collect`. */
  ahead: v.array(v.object({ serviceName: v.string(), start: v.number(), due: v.number() })),
  locked: v.union(v.null(), v.literal('transfer'), v.literal('online')),
  /** False when the stay has more visits or open bills than its amounts were counted from. */
  complete: v.boolean(),
});
export const balance = customerQuery({
  permission: 'money',
  args: { visit: v.string() },
  returns: balanceResult,
  handler: async (ctx, args) => stayBalance(ctx, await requireVisitSubject(ctx, 'money', args.visit)),
});
