import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { actorOfGrant, authenticatedQuery, customerActor, customerQuery, worksAtResort, readGrantLists, readOtherAccess, requireCustomerFeature, saveGrantList, inviteVisitTeam, staffInvitationExpiry, staffMutation, staffQuery, type CustomerActor, type CustomerCtx } from '../auth/model';
import { todayCustomers } from '../pos/model';
import { marketingRole } from '../shared/affiliateTypes';
import { customerAccessList, customerPermission, customerPermissionsFor, lockedPermissions, readAccess } from '../shared/customerPermissions';
import { seenOnArg } from '../shared/customerToday';
import { maskContact } from '../shared/phone';
import { refuse } from '../shared/refuse';
import { staffRole } from '../shared/staffTypes';
import { hasVisitToday, requireCustomerSubject, type CustomerSubject } from './private/customerSubject';
import { requireVisitSubject } from './private/visits';
import { customerPage, openResult } from './private/visitView';
import { maskedContact } from './validators';

/** Who may do what on the customer visit page. Part A owns this file. */

const permissions = v.array(customerPermission);

/** The signed-in person's own switches. Empty: the page isn't open to them. The browser hides by it; every call still checks. */
export const mine = authenticatedQuery({
  args: {},
  returns: v.object({ owner: v.boolean(), permissions }),
  handler: async ctx => {
    requireCustomerFeature('visit');
    const actor = await customerActor(ctx);
    return { owner: actor?.role === 'owner', permissions: [...actor?.permissions ?? []] };
  },
});

/**
 * Until when this person may see the customer (or the visit, while nobody is linked), and the time now by the
 * server's clock, which a tablet's may not be. `until` null: with `openAll` it never ends. The open page asks
 * again then, on a new day and when someone comes back to it, each time with another `ask`, so the answer is
 * never an earlier one. Refuses like every other read once it is over.
 */
export const until = customerQuery({
  permission: 'any',
  args: { customerId: v.optional(v.id('customers')), visit: v.optional(v.string()), ask: v.number() },
  returns: v.object({ now: v.number(), until: v.union(v.null(), v.number()), customerId: v.union(v.null(), v.id('customers')) }),
  handler: async (ctx, { customerId, visit }) => {
    if (customerId === undefined && visit === undefined) refuse('invalid_input', 'Open a visit or a customer.');
    const subject = customerId !== undefined ? await requireCustomerSubject(ctx, 'any', customerId) : await requireVisitSubject(ctx, 'any', visit!);
    // eslint-disable-next-line convex-queries/no-clock -- the server's clock is what this is asked for; `ask` makes each answer new
    return { now: Date.now(), until: subject.until, customerId: subject.customer?._id ?? null };
  },
});

const peopleResult = v.array(v.object({
  grantId: v.id('staffGrants'), revision: v.number(), name: v.union(v.string(), v.null()), email: v.string(),
  role: v.union(v.literal('owner'), staffRole), claimed: v.boolean(), branchIds: v.array(v.id('branches')),
  /** An invitation nobody accepted in time. Resend it in Team. */
  expired: v.boolean(),
  access: v.union(v.null(), customerAccessList),
  /** What is really on for them, the switches a manager can't lose included. */
  permissions, locked: permissions,
  registrationPropertyIds: v.array(v.id('properties')),
  staffId: v.union(v.null(), v.id('staff')),
  /** Access given elsewhere that counts beside the list: a Marketing role (without sales for a list without `money`) and Stock. */
  other: v.object({ marketing: v.union(v.null(), marketingRole), stock: v.boolean() }),
}));
/** Settings › Permissions: everyone with desk access or an open invitation, owners first. `access` null = no list yet, so today's rules. */
export const people = staffQuery({
  capability: 'manageTeam',
  args: {},
  returns: peopleResult,
  handler: async ctx => {
    requireCustomerFeature('visit');
    const [{ grants, staffOf }, otherOf] = await Promise.all([readGrantLists(ctx), readOtherAccess(ctx)]);
    const rank = (grant: Doc<'staffGrants'>) => grant.role === 'owner' ? 0 : 1;
    const label = (grant: Doc<'staffGrants'>) => grant.displayName || grant.email;
    return grants.sort((a, b) => rank(a) - rank(b) || label(a).localeCompare(label(b))).map(grant => {
      const expiresAt = staffInvitationExpiry(grant);
      return {
        grantId: grant._id, revision: grant.revision ?? 0, name: grant.displayName ?? null, email: grant.email, role: grant.role,
        // eslint-disable-next-line convex-queries/no-clock -- access: whether an invitation has run out
        claimed: Boolean(grant.tokenIdentifier), branchIds: grant.branchIds, expired: expiresAt !== null && expiresAt <= Date.now(),
        access: readAccess(grant.role, grant.customerAccess).list ?? null,
        permissions: customerPermissionsFor(grant.role, readAccess(grant.role, grant.customerAccess).list), locked: lockedPermissions(grant.role),
        registrationPropertyIds: grant.registrationPropertyIds ?? [], staffId: staffOf(grant), other: otherOf(grant),
      };
    });
  },
});

const setPersonResult = v.object({ revision: v.number() });
/**
 * Saves one person's list; `access` null goes back to today's rules. The owner can't be reduced and
 * nobody changes their own. Going back to today's rules gives a Visit team member Checkout, so it is
 * refused (`TILL_CHOICE`) without `confirmTill`.
 */
export const setPerson = staffMutation({
  capability: 'manageTeam',
  args: {
    grantId: v.id('staffGrants'), expectedRevision: v.number(), access: v.union(v.null(), customerAccessList),
    /** Villas whose guest register this person may open (`ids`). Omitted = unchanged. */
    registrationPropertyIds: v.optional(v.array(v.id('properties'))),
    confirmTill: v.optional(v.boolean()),
  },
  returns: setPersonResult,
  handler: async (ctx, args) => {
    requireCustomerFeature('visit');
    const grant = await ctx.db.get(args.grantId);
    if (!grant) throw new ConvexError('This person no longer has access. Reload the page.');
    if (grant.role === 'owner') throw new ConvexError('An owner always has every switch.');
    if (grant._id === ctx.staff.grantId) throw new ConvexError('You can\'t change your own switches.');
    if ((grant.revision ?? 0) !== args.expectedRevision) throw new ConvexError({ code: 'STALE', message: 'Someone changed this person\'s access. Review it and save again.' });
    return await saveGrantList(ctx, grant, args, ctx.staff.email);
  },
});

const inviteResult = v.object({ grantId: v.id('staffGrants'), revision: v.number() });
/**
 * "Visit team (no Checkout)": invites someone with their list from the first moment, so they never have
 * the till in between. The role stored is cashier. `money` and `refund` are Checkout and refused here.
 */
export const invite = staffMutation({
  capability: 'manageTeam',
  args: {
    email: v.string(), branchIds: v.array(v.id('branches')), access: customerAccessList,
    registrationPropertyIds: v.array(v.id('properties')),
    /** The person on the roster they are; linked when they accept. */
    staffId: v.union(v.null(), v.id('staff')),
  },
  returns: inviteResult,
  handler: async (ctx, args) => {
    requireCustomerFeature('visit');
    return await inviteVisitTeam(ctx, args, ctx.staff.email);
  },
});

const SHOWN_AS = 20;
const seeAsResult = v.union(v.null(), v.object({
  name: v.union(v.string(), v.null()), email: v.string(), role: v.union(v.literal('owner'), staffRole),
  permissions, checkout: v.boolean(),
  /** Whose pages open: nobody's, those of customers with a visit today at a branch of theirs, or everyone's. */
  reach: v.union(v.literal('none'), v.literal('today'), v.literal('everyone')),
  /** The first of today's customers they find, as their own list shows them. */
  customers: v.array(v.object({ id: v.id('customers'), name: v.string(), contact: maskedContact })), more: v.boolean(),
}));
/**
 * "See the page as": what the server answers this person now. Worked out from their stored access with
 * the same rules as their own calls, so it needs no sign-in of theirs and can change nothing. Null once
 * their access is gone.
 */
export const seeAs = staffQuery({
  capability: 'manageTeam',
  args: { grantId: v.id('staffGrants'), ...seenOnArg },
  returns: seeAsResult,
  handler: async (ctx, args) => {
    requireCustomerFeature('visit');
    const seen = await actorOfGrant(ctx, args.grantId);
    if (!seen) return null;
    const { actor } = seen;
    const own = customerPermissionsFor(actor.role, actor.customerAccess);
    const { customers: found, complete } = own.length ? await todayCustomers(ctx, actor) : { customers: [], complete: true };
    const today = found.filter(customer => customer.archivedAt === undefined);
    return {
      name: seen.name, email: actor.email, role: actor.role!, permissions: own, checkout: actor.capabilities.checkout,
      reach: !own.length ? 'none' as const : own.includes('openAll') ? 'everyone' as const : 'today' as const,
      customers: today.slice(0, SHOWN_AS).map(customer => ({ id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email) })),
      more: today.length > SHOWN_AS || !complete,
    };
  },
});

/**
 * The signed-in person's own view of this customer, only when it covers the other person's: they could
 * open the customer themselves and have every switch the other has.
 */
async function coveringSubject(ctx: CustomerCtx<QueryCtx>, other: CustomerActor, customerId: CustomerSubject['customer']['_id']) {
  let mine: CustomerSubject;
  try {
    mine = await requireCustomerSubject(ctx, 'any', customerId);
  } catch (failure) {
    if (failure instanceof ConvexError) return null;
    throw failure;
  }
  return other.permissions.every(permission => mine.actor.permissions.includes(permission)) ? mine : null;
}

const seeAsPageResult = v.union(v.object({ kind: v.literal('closed') }), v.object({ kind: v.literal('page'), permissions, page: openResult }));
/**
 * "See the page as", one of their customers: what visits/visit:open answers them. It reads only, so
 * nothing is recorded in their name, and shows nobody more than their own page would.
 */
export const seeAsPage = staffQuery({
  capability: 'manageTeam',
  args: { grantId: v.id('staffGrants'), customerId: v.id('customers'), ...seenOnArg },
  returns: seeAsPageResult,
  handler: async (ctx, args): Promise<Infer<typeof seeAsPageResult>> => {
    requireCustomerFeature('visit');
    const seen = await actorOfGrant(ctx, args.grantId);
    const other = seen && { ...seen.actor, permissions: customerPermissionsFor(seen.actor.role, seen.actor.customerAccess) };
    const mine = other?.permissions.length ? await coveringSubject(ctx, other, args.customerId) : null;
    // Their page opens with their reach, not with the one looking's.
    if (!other || !mine || !other.permissions.includes('openAll') && !(await worksAtResort(ctx, other) && await hasVisitToday(ctx, mine.customerIds))) {
      return { kind: 'closed' };
    }
    const page = await customerPage({ ...ctx, customerStaff: other } as CustomerCtx<QueryCtx>, { ...mine, actor: other }, undefined);
    // The preview draws no warning's words.
    return { kind: 'page', permissions: other.permissions, page: page.visit ? { ...page, visit: { ...page.visit, newWarnings: [] } } : page };
  },
});
