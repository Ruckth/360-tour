import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { flags } from '../../lib/env';
import { customerPermissionsFor, type CustomerPermission } from '../../shared/customerPermissions';
import { refuse } from '../../shared/refuse';
import { cashierRulesFor, type CashierRules } from '../../shared/staffTypes';
import { resolveStaffAccess, type StaffAccess, type StaffActor, type StaffCapability } from './staffAccess';

/** Who may do what on the customer visit page. One list per person (shared/customerPermissions), never a role. */

/** The visit page is the master switch; the other two also need their own. */
export type CustomerFeature = 'visit' | 'health' | 'tax';
/** `any`: the person has at least one switch on. The handler then decides what each part may show. */
export type CustomerRequirement = CustomerPermission | 'any';
export type CustomerActor = StaffActor & { permissions: readonly CustomerPermission[] };
/** customerQuery and customerMutation put the resolved person here, so the helpers don't read them again. */
export type CustomerCtx<Ctx extends QueryCtx | MutationCtx = QueryCtx | MutationCtx> = Ctx & { customerStaff?: CustomerActor };

export function customerFeatureOn(feature: CustomerFeature): boolean {
  if (!flags.customerVisit()) return false;
  return feature === 'visit' || (feature === 'health' ? flags.healthRecords() : flags.taxDocuments());
}

export function requireCustomerFeature(feature: CustomerFeature) {
  if (!customerFeatureOn(feature)) refuse('feature_off', 'This part of the customer page is switched off.');
}

export const canCustomer = (staff: Pick<StaffAccess, 'role' | 'customerAccess'>, key: CustomerPermission) =>
  customerPermissionsFor(staff.role, staff.customerAccess).includes(key);

/** A desk action a switch also stands for: someone with their own list needs it there too. Nothing changes without a list. */
export function requireListed(staff: Pick<StaffAccess, 'role' | 'customerAccess'>, key: CustomerPermission) {
  if (staff.customerAccess && !canCustomer(staff, key)) refuse('not_authorized', 'Not authorized');
}

/** The signed-in person with their switches, or null when they have no working grant. Checks no switch. */
export async function customerActor(ctx: CustomerCtx): Promise<CustomerActor | null> {
  if (ctx.customerStaff) return ctx.customerStaff;
  const { access, grantId } = await resolveStaffAccess(ctx, await ctx.auth.getUserIdentity());
  if (!access.role || !access.email || !access.tokenIdentifier) return null;
  return {
    ...access, email: access.email, tokenIdentifier: access.tokenIdentifier, ...(grantId ? { grantId } : {}),
    permissions: customerPermissionsFor(access.role, access.customerAccess),
  };
}

/**
 * The person, if the visit page is on and this switch is on for them. It says nothing about WHICH
 * customer: anything about one customer also needs requireCustomerSubject or requireVisitSubject
 * (visits/model).
 */
export async function requireCustomerPermission(ctx: CustomerCtx, key: CustomerRequirement): Promise<CustomerActor> {
  requireCustomerFeature('visit');
  const actor = await customerActor(ctx);
  if (!actor) refuse('not_authorized', 'Not authorized');
  if (key === 'any' ? !actor.permissions.length : !actor.permissions.includes(key)) refuse('not_authorized', 'Not authorized');
  return actor;
}

/**
 * An older customer endpoint. Without their own list a person needs `capability`, as before the visit
 * page. With one, the list decides (`permission`: this switch, or one of these); while the page is off
 * they need both, so a restriction stays and nothing new opens.
 */
export async function requireDeskOrList(ctx: QueryCtx | MutationCtx, capability: StaffCapability, permission: CustomerRequirement | readonly CustomerPermission[]): Promise<StaffActor & { accessReads: number }> {
  const { access, accessReads, grantId } = await resolveStaffAccess(ctx, await ctx.auth.getUserIdentity());
  if (!access.email || !access.tokenIdentifier) refuse('not_authenticated', 'Not authenticated');
  const own = access.customerAccess && customerPermissionsFor(access.role, access.customerAccess);
  const listed = !own || (permission === 'any' ? own.length > 0 : (typeof permission === 'string' ? [permission] : permission).some(key => own.includes(key)));
  if (!listed || !(own && customerFeatureOn('visit')) && !access.capabilities[capability]) refuse('not_authorized', 'Not authorized');
  return { ...access, email: access.email, tokenIdentifier: access.tokenIdentifier, accessReads, ...(grantId ? { grantId } : {}) };
}

/** The cashier rules as they count for this person: `refund` in their own list replaces three of them. */
export const cashierRulesOf = (rules: CashierRules, staff: Pick<StaffAccess, 'role' | 'customerAccess'>): CashierRules =>
  cashierRulesFor(rules, staff.role, staff.customerAccess, customerFeatureOn('visit'));
