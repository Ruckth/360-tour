import { ConvexError, v } from 'convex/values';
import { customerQuery, requireCustomerPermission, type CustomerCtx } from '../auth/model';
import { onlyTyped, seenOnArg } from '../shared/customerToday';
import { arrivingStays } from '../bookings/model';
import { customerProfiles, reachReader, withoutErasing } from '../pos/model';
import { lateArrivalDay, resortTodayIso } from '../shared/time';
import { visitKey } from '../shared/visitKey';
import { requireCustomerSubject } from './private/customerSubject';
import { seesToday, todaysAppointments } from './private/dayRows';
import { requireVisitSubject } from './private/visits';

/** For links into the customer visit page from the other desk pages. */

const result = v.union(v.null(), v.object({ customerId: v.union(v.null(), v.id('customers')), name: v.union(v.null(), v.string()) }));

async function visitTarget(ctx: CustomerCtx, visit: string) {
  try {
    const { source, customer } = await requireVisitSubject(ctx, 'any', visit);
    if (source.kind === 'stay' && onlyTyped(source.booking)) return null;
    return { customerId: customer?._id ?? null, name: customer?.name ?? null };
  } catch (error) {
    // "Not yours" and "gone" are the same answer: no link.
    if (error instanceof ConvexError) return null;
    throw error;
  }
}

/**
 * Whether one visit's page, or one customer's, opens for this person now: the same rules as the page's own
 * reads. Null means no link, also for an unpaid online stay (`onlyTyped`), whose booking opens instead.
 * `customerId` and `name` are the person behind it, null for a visit without one. One of `visit` and `customerId`.
 */
export const target = customerQuery({
  permission: 'any',
  args: { visit: v.optional(v.string()), customerId: v.optional(v.id('customers')), ...seenOnArg },
  returns: result,
  handler: async (ctx, args) => {
    if (args.visit !== undefined) return await visitTarget(ctx, args.visit);
    if (args.customerId === undefined) return null;
    try {
      const { customer } = await requireCustomerSubject(ctx, 'any', args.customerId);
      return { customerId: customer._id, name: customer.name };
    } catch (error) {
      if (error instanceof ConvexError) return null;
      throw error;
    }
  },
});

/** Visits answered of each kind: what each of Today's lists shows before "Show all". */
const TODAY_LINKS = 8;

/**
 * `target` for the visits Today lists: the first arrivals by name and the next open appointments by time. Asked beside
 * the lists themselves, so a link comes with its row. A visit that is not in the answer, as of someone being erased, is asked about by itself.
 */
export const today = customerQuery({
  permission: 'any',
  args: seenOnArg,
  returns: v.array(v.object({ visit: v.string(), found: result })),
  handler: async ctx => {
    if (!await seesToday(ctx, await requireCustomerPermission(ctx, 'any'))) return [];
    // eslint-disable-next-line convex-queries/no-clock -- which visits Today lists; asked again each day (seenOn), and a row without its link asks for it by itself
    const now = Date.now();
    const date = resortTodayIso(now);
    const [stays, appointments] = await Promise.all([
      arrivingStays(ctx, lateArrivalDay(now), date).then(rows => withoutErasing(ctx, rows, stay => stay.customerId)),
      todaysAppointments(ctx).filter(q => q.and(q.neq(q.field('status'), 'completed'), q.gt(q.field('end'), now))).take(TODAY_LINKS)
        .then(rows => withoutErasing(ctx, rows, appointment => appointment.attendeeId)),
    ]);
    const visits = [
      ...stays.sort((a, b) => a.guestName.localeCompare(b.guestName)).slice(0, TODAY_LINKS).map(stay => visitKey({ kind: 'stay', bookingId: stay._id, date })),
      ...appointments.map(({ _id }) => visitKey({ kind: 'appointment', appointmentId: _id })),
    ];
    return await Promise.all(visits.map(async visit => ({ visit, found: await visitTarget(ctx, visit) })));
  },
});

/**
 * Whether this record was erased: its address then shows the erased profile, not the visit page. Only someone
 * who may open the record is told; for everyone else it is "no", the same as for a record that is not theirs.
 */
export const erased = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers') },
  returns: v.boolean(),
  handler: async (ctx, { customerId }) => {
    const actor = await requireCustomerPermission(ctx, 'any');
    const [kept] = await customerProfiles(ctx, customerId);
    return kept?.erasedAt !== undefined && await reachReader(ctx, actor).customer(kept._id);
  },
});
