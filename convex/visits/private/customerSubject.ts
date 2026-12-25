import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { requireCustomerPermission, worksAtResort, type CustomerActor, type CustomerCtx, type CustomerRequirement } from '../../auth/model';
import { customerProfiles, exactCustomer, hasVisitToday, refuseCustomer, visitTodayUntil } from '../../pos/model';
import { phoneLookupDigits } from '../../shared/phone';
import { resortDayRange } from '../../shared/time';

// The same "today" and the same answer as every older customer endpoint (pos/private/customerScope).
export { hasVisitToday, refuseCustomer, visitTodayUntil };
export { appointmentToday, appointmentTodayUntil, stayOpensCustomer, stayToday } from '../../shared/customerToday';

export type CustomerSubject = {
  actor: CustomerActor;
  /** The kept profile, also when the id given was merged into it. */
  customer: Doc<'customers'>;
  /** customerIdSet of it: use these for every read of visit records. */
  customerIds: Id<'customers'>[];
};

/** `until`: when this person's access ends if nothing changes; null with `openAll`. */
export type Reach = { until: number | null };

/**
 * The rule for anything about ONE customer: the person has this switch, and either `openAll` or the
 * customer has a visit today at a branch they belong to. A customer being erased is closed to everyone. For a stored record pass the customer id from
 * the record, never one the browser sent beside it.
 */
export async function requireCustomerSubject(ctx: CustomerCtx, key: CustomerRequirement, customerId: Id<'customers'>): Promise<CustomerSubject & Reach> {
  const actor = await requireCustomerPermission(ctx, key);
  const all = actor.permissions.includes('openAll');
  if (!all && !await worksAtResort(ctx, actor)) refuseCustomer();
  const { customer, customerIds } = await openProfiles(ctx, customerId);
  const until = all ? null : await visitTodayUntil(ctx, customerIds);
  if (!customer || !all && until === null) refuseCustomer();
  return { actor, customer, customerIds, until };
}

/**
 * For stopping only: the customer withdraws an agreement or a results link is stopped. Any day, for
 * someone with the switch who works here: the customer may ask at any time. It opens nothing to read.
 */
export async function requireCustomerToStop(ctx: CustomerCtx, key: CustomerRequirement, customerId: Id<'customers'> | undefined): Promise<CustomerSubject> {
  const actor = await requireCustomerPermission(ctx, key);
  if (!customerId || !actor.permissions.includes('openAll') && !await worksAtResort(ctx, actor)) refuseCustomer();
  const { customer, customerIds } = await openProfiles(ctx, customerId);
  if (!customer) refuseCustomer();
  return { actor, customer, customerIds };
}

/** requireCustomerSubject for a stored record named by id: the customer comes from the row. One answer for "gone" and "not yours". */
export async function requireRowSubject(ctx: CustomerCtx, key: CustomerRequirement, row: { customerId: Id<'customers'> } | null): Promise<CustomerSubject> {
  if (!row) refuseCustomer();
  return requireCustomerSubject(ctx, key, row.customerId);
}

/** One person's kept profile and all their ids; null and none when the profile doesn't exist. Refuses at once while any of them is being erased, and after. */
export async function openProfiles(ctx: QueryCtx, customerId: Id<'customers'>): Promise<{ customer: Doc<'customers'> | null; customerIds: Id<'customers'>[] }> {
  const profiles = await customerProfiles(ctx, customerId);
  if (profiles.some(profile => profile.erasingAt !== undefined || profile.erasedAt !== undefined)) refuseCustomer();
  return { customer: profiles[0] ?? null, customerIds: profiles.map(profile => profile._id) };
}

/** Profiles with one phone or email looked at for a match. */
const MATCH_ROWS = 20;

/** A phone or email counts only whole: an address, or a whole number, never a few digits. */
export const wholeContact = (raw: string) => raw.includes('@') ? /.+@.+/.test(raw) : raw.replace(/\D/g, '').length >= 8;

/**
 * Every kept, active profile with this whole phone number or email, to tell that a number is taken. Never
 * for linking: that is exactCustomer. None while one of a person's profiles is being erased.
 */
export async function profilesByContact(ctx: QueryCtx, match: string): Promise<Doc<'customers'>[]> {
  const raw = match.trim();
  if (!wholeContact(raw)) return [];
  const rows = (raw.includes('@')
    ? [await ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', raw.toLowerCase())).take(MATCH_ROWS)]
    : await Promise.all(phoneLookupDigits(raw).map(digits => ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', digits)).take(MATCH_ROWS)))).flat();
  const kept = new Map<Id<'customers'>, Doc<'customers'>>();
  for (const row of rows) {
    const profiles = await customerProfiles(ctx, row._id);
    const [customer] = profiles;
    if (customer && customer.archivedAt === undefined && profiles.every(profile => profile.erasingAt === undefined)) kept.set(customer._id, customer);
  }
  return [...kept.values()];
}

/**
 * The customer someone may link to a visit without one, after requireVisitSubject(ctx, 'book', …).
 * Linking makes that person "here today" and so opens them: without `openAll` it takes their whole phone
 * number or email in `match`, belonging to exactly one person (exactCustomer), and to `customerId`, when
 * given, or a customer this person added today, whose details they typed themselves. Null is the one
 * answer for every other case, so guessing tells nothing. It doesn't throw: the caller counts the failed try.
 */
export async function findLinkTarget(ctx: QueryCtx, actor: CustomerActor, target: { customerId?: Id<'customers'>; match?: string }): Promise<Doc<'customers'> | null> {
  let given: Doc<'customers'> | null = null;
  if (target.customerId) {
    const profiles = await customerProfiles(ctx, target.customerId);
    if (!profiles.length || profiles.some(profile => profile.erasingAt !== undefined)) return null;
    given = profiles[0];
    const { start, end } = resortDayRange();
    const own = given.createdBy === actor.email && given.createdAt >= start && given.createdAt < end;
    if (own || actor.permissions.includes('openAll')) return given.archivedAt === undefined ? given : null;
  }
  const found = await exactCustomer(ctx, target.match);
  return found && (!given || given._id === found._id) ? found : null;
}
