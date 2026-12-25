import { ConvexError, v } from 'convex/values';
import { customerQuery, requireCustomerPermission } from '../auth/model';
import { onlyTyped, seenOnArg } from '../shared/customerToday';
import { customerProfiles, reachReader } from '../pos/model';
import { requireCustomerSubject } from './private/customerSubject';
import { requireVisitSubject } from './private/visits';

/** For links into the customer visit page from the other desk pages. */

const result = v.union(v.null(), v.object({ customerId: v.union(v.null(), v.id('customers')), name: v.union(v.null(), v.string()) }));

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
    try {
      if (args.visit !== undefined) {
        const { source, customer } = await requireVisitSubject(ctx, 'any', args.visit);
        if (source.kind === 'stay' && onlyTyped(source.booking)) return null;
        return { customerId: customer?._id ?? null, name: customer?.name ?? null };
      }
      if (args.customerId === undefined) return null;
      const { customer } = await requireCustomerSubject(ctx, 'any', args.customerId);
      return { customerId: customer._id, name: customer.name };
    } catch (error) {
      // "Not yours" and "gone" are the same answer: no link.
      if (error instanceof ConvexError) return null;
      throw error;
    }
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
