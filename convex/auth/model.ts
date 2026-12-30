/** Public registration seam: maintenance first, then trust, then per-record handler policy. */
import { customAction, customCtx, customMutation, customQuery, NoOp, type Customization } from 'convex-helpers/server/customFunctions';
import type { HttpActionBuilder } from 'convex/server';
import { ConvexError, v, type PropertyValidators } from 'convex/values';
import type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server';
import { action as rawAction, httpAction as rawHttpAction, internalMutation as rawInternalMutation, mutation as rawMutation, query as rawQuery } from '../_generated/server';
import { sha256 } from '../shared/displayTokens';
import { maintenancePaused } from '../lib/maintenance';
import { requireMarketingPermission } from './private/marketingAccess';
import { type MarketingPermission } from '../shared/marketingAccess';
import { requireOperationsContext, type DeskRight } from './private/adminAuth';
import { requireStaff, type StaffCapability } from './private/staffAccess';
import { refuse } from '../shared/refuse';
import { seenOnArg } from '../shared/customerToday';
import { requireGuestToken } from './private/guestSession';
import { requirePartner } from './private/partnerAccess';
import { requireCustomerFeature, requireCustomerPermission, requireDeskOrList, type CustomerFeature, type CustomerRequirement } from './private/customerAccess';
import { watchReportSources } from './private/reportSources';
import type { CustomerPermission } from '../shared/customerPermissions';


// Never re-export raw public builders through this seam.
export { internalAction, internalQuery } from '../_generated/server';
export type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server';
export { maintenancePaused } from '../lib/maintenance';
function operational() {
  if (maintenancePaused()) {
    throw new ConvexError({ code: 'MAINTENANCE', message: 'The resort is temporarily unavailable for maintenance. Please try again shortly.' });
  }
}

/** Every mutation, also an internal one, keeps the stored report rows with what it wrote (private/reportSources). Its `ctx` is otherwise what `access` gives. */
function writing<Args extends PropertyValidators, Added extends Record<string, unknown>, Made extends Record<string, unknown>, Extra extends Record<string, unknown>>(
  access: Customization<MutationCtx, Args, Added, Made, Extra>,
): Customization<MutationCtx, Args, Added & { db: MutationCtx['db'] }, Made, Extra> {
  return {
    args: access.args,
    input: async (ctx, args, extra) => {
      const added = await access.input(ctx, args, extra), { db, remake } = watchReportSources(ctx);
      return { ctx: { ...added.ctx, db }, args: added.args, onSuccess: remake };
    },
  };
}
export const internalMutation = customMutation(rawInternalMutation, writing(NoOp));

type IdentityCtx = QueryCtx | MutationCtx | ActionCtx;
const publicAccess = customCtx((_ctx: IdentityCtx, { reason }: { reason: string }) => {
  operational();
  if (!reason.trim()) throw new Error('Public access requires a reason'); // invariant-only: programming invariant
  return {};
});
/** Anonymous and capability-link endpoints must explain their public contract at registration. */
export const publicQuery = customQuery(rawQuery, publicAccess);
export const publicMutation = customMutation(rawMutation, writing(publicAccess));
export const publicAction = customAction(rawAction, publicAccess);

const authenticatedAccess = customCtx(async (ctx: IdentityCtx) => {
  operational();
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) refuse('not_authenticated', 'Not authenticated');
  return { identity };
});
/** Clerk identity alone: invitation claims and self-owned records do not require a staff grant. */
export const authenticatedQuery = customQuery(rawQuery, authenticatedAccess);
export const authenticatedMutation = customMutation(rawMutation, writing(authenticatedAccess));
export const authenticatedAction = customAction(rawAction, authenticatedAccess);

// `right`: a person's own switch in Team where it isn't `operations`: `bookings` for stays, check-in and the
// guest register, `approve` for refunds and special prices (shared/customerPermissions DeskSwitches).
const adminAccess = customCtx(async (ctx: IdentityCtx, { right }: { right?: DeskRight }) => {
  operational();
  // Authoritative operations policy, including managers. Actions use its internal access query.
  return await requireOperationsContext(ctx, right);
});
export const adminQuery = customQuery(rawQuery, adminAccess);
export const adminMutation = customMutation(rawMutation, writing(adminAccess));
export const adminAction = customAction(rawAction, adminAccess);

const staffAccess = customCtx(async (ctx: IdentityCtx, { capability, scope }: { capability: DeskRight; scope?: 'selectedBranch' }) => {
  operational();
  return { staff: await requireStaff(ctx, capability, scope) };
});
export const staffQuery = customQuery(rawQuery, staffAccess);
export const staffMutation = customMutation(rawMutation, writing(staffAccess));
export const staffAction = customAction(rawAction, staffAccess);

// Customer visit page: the page's switch, then `feature`'s own (health, tax), then the person's list.
// It never says which customer; handlers add requireCustomerSubject or requireVisitSubject (visits/model).
type CustomerNeeds = { permission: CustomerRequirement; feature?: CustomerFeature };
const customerStaffOf = async (ctx: QueryCtx | MutationCtx, { permission, feature }: CustomerNeeds) => {
  operational();
  requireCustomerFeature(feature ?? 'visit');
  return { customerStaff: await requireCustomerPermission(ctx, permission) };
};
/** Takes `seenOn` beside its own arguments and drops it (shared/customerToday): whose pages open depends on the day. */
export const customerQuery = customQuery(rawQuery, {
  args: seenOnArg, input: async (ctx: QueryCtx, _args, needs: CustomerNeeds) => ({ ctx: await customerStaffOf(ctx, needs), args: {} }),
});
export const customerMutation = customMutation(rawMutation, writing(customCtx(customerStaffOf)));

// Customer endpoints from before the visit page: `capability` for people without their own list, exactly
// as staffQuery; `permission` from the list for people with one. It never says which customer: handlers
// add openCustomer (pos/model), which also reads nothing for people without a list.
type DeskCustomerNeeds = { capability: StaffCapability; permission: CustomerRequirement | readonly CustomerPermission[] };
const deskCustomerStaff = async (ctx: QueryCtx | MutationCtx, { capability, permission }: DeskCustomerNeeds) => {
  operational();
  return { staff: await requireDeskOrList(ctx, capability, permission) };
};
/** Also takes `seenOn`, as customerQuery. */
export const deskCustomerQuery = customQuery(rawQuery, {
  args: seenOnArg, input: async (ctx: QueryCtx, _args, needs: DeskCustomerNeeds) => ({ ctx: await deskCustomerStaff(ctx, needs), args: {} }),
});
export const deskCustomerMutation = customMutation(rawMutation, writing(customCtx(deskCustomerStaff)));

// Marketing grants are independent of desk roles. Never require a staff grant here.
const marketingContext = customCtx(async (ctx: QueryCtx | MutationCtx, { permission }: { permission: MarketingPermission }) => {
  operational();
  return { marketing: await requireMarketingPermission(ctx, permission) };
});
export const marketingQuery = customQuery(rawQuery, marketingContext);
export const marketingMutation = customMutation(rawMutation, writing(marketingContext));

// An outside partner's own sign-in, never a staff or marketing grant. `ctx.partner`
// is the only partner a portal endpoint may read or change; none takes a partner id from the browser.
const partnerContext = customCtx(async (ctx: QueryCtx | MutationCtx) => {
  operational();
  return { partner: await requirePartner(ctx) };
});
export const partnerQuery = customQuery(rawQuery, partnerContext);
export const partnerMutation = customMutation(rawMutation, writing(partnerContext));

const guestAccess = {
  // Missing optional credentials still fail with INVALID_GUEST_TOKEN, in the transaction.
  args: { sessionId: v.id('conversations'), guestToken: v.optional(v.string()) },
  input: async (ctx: QueryCtx | MutationCtx, args: { sessionId: import('../_generated/dataModel').Id<'conversations'>; guestToken?: string }) => {
    operational();
    const guestSession = await requireGuestToken(await ctx.db.get(args.sessionId), args.guestToken);
    return { ctx: { guestSession }, args: { ...args, guestToken: args.guestToken! } };
  },
};
export const guestQuery = customQuery(rawQuery, guestAccess);
export const guestMutation = customMutation(rawMutation, writing(guestAccess));

const deviceAccess = {
  args: { token: v.string() },
  input: async (ctx: QueryCtx | MutationCtx, args: { token: string }) => {
    operational();
    const tokenHash = args.token && args.token.length <= 128 ? await sha256(args.token) : null;
    const device = tokenHash ? await ctx.db.query('displays').withIndex('by_tokenHash', q => q.eq('tokenHash', tokenHash)).unique() : null;
    // Preserve display polling's unpaired/no-op contract; a revoked token has no authority.
    return { ctx: { device: device?.status === 'revoked' ? null : device }, args };
  },
};
export const deviceQuery = customQuery(rawQuery, deviceAccess);
export const deviceMutation = customMutation(rawMutation, writing(deviceAccess));

export const httpAction: HttpActionBuilder = handler => rawHttpAction((ctx, request) =>
  maintenancePaused()
    ? Promise.resolve(new Response('Temporarily unavailable for maintenance', { status: 503, headers: { 'Retry-After': '60' } }))
    : handler(ctx, request),
);
// Auth-owned plain ctx implementations. Registrations stay in users.ts/staffAccess.ts.
export { alsoNeeds, requireAdmin, requireApproval, requireOwner } from './private/adminAuth';
export { accessForIdentity, actorOfGrant, canAccessGuestRegistration, canAccessResortDesk, findStaffGrantByEmail, grantCapabilities, staffTokenForEmail, staffEmailForToken, requireStaff, staffAccess, staffActorForToken, staffCapabilities, staffDisplayNameForToken, staffInvitationExpiry, validStaffEmail, worksAtResort, type StaffAccess, type StaffActor, type StaffCapability } from './private/staffAccess';

export { canCustomer, cashierRulesOf, customerActor, customerFeatureOn, requireCustomerFeature, requireCustomerPermission, requireListed, type CustomerActor, type CustomerCtx, type CustomerRequirement } from './private/customerAccess';
export { reviewNewInvite, saveStaffGrant } from './private/saveStaffGrant';
export { inviteVisitTeam, readGrantLists, readOtherAccess, saveGrantList } from './private/visitTeam';
export { manualReduction } from '../shared/staffDiscount';
export { readStockGrant, readStockPolicy } from './private/stockGrants';
export { stockGrantRoles } from './validators';
export { createGuestToken, hashGuestToken } from './private/guestSession';

export { OWNER_MANAGEMENT_MESSAGE } from './private/owners';
export { isSeparateMarketingAccount, marketingAccess, marketingAccessForStaff, marketingInvitationExpired, requireMarketingPermission } from './private/marketingAccess';
export { eligibleChatAssignee, listChatAssignees } from './private/chatAssignees';
export { createPartnerInviteRecord, partnerAccessSummary, revokePartnerInviteRecords, unlinkPartnerAccountRecords, type PartnerContext } from './private/partnerAccess';
