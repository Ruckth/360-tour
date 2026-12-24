import { v } from 'convex/values';
import { branchState } from '../shared/branchTypes';
import { marketingRole } from '../shared/affiliateTypes';
import { resolvedCashierRulesValidator, staffRole } from '../shared/staffTypes';

export const grantRole = v.union(v.literal('owner'), staffRole);
export const stockGrantRoles = v.object({
  requester: v.boolean(),
  approver: v.boolean(),
  buyer: v.boolean(),
  receiver: v.boolean(),
  lead: v.boolean(),
});
const branchIds = v.array(v.id('branches'));
const invitedBranches = v.array(v.object({ id: v.id('branches'), name: v.string() }));
const expiry = v.union(v.null(), v.number());

export const staffAccessMyAccessResult = v.object({
  needsNameSync: v.optional(v.boolean()),
  email: v.union(v.null(), v.string()),
  role: v.union(v.null(), grantRole),
  companyScope: v.boolean(),
  branches: v.array(v.object({ id: v.id('branches'), key: v.string(), name: v.string(), slug: v.string(), state: branchState })),
  pendingInvitation: v.union(
    v.null(),
    v.object({ role: v.literal('owner'), expiresAt: v.null(), branchIds, branches: invitedBranches }),
    v.object({ role: staffRole, expiresAt: v.number(), branchIds, branches: invitedBranches }),
  ),
  capabilities: v.object({
    marketing: v.boolean(),
    checkout: v.boolean(),
    stock: v.optional(v.boolean()),
    approve: v.boolean(),
    operations: v.boolean(),
    manageTeam: v.boolean(),
    settings: v.boolean(),
    bookings: v.boolean(),
    guestRegistration: v.optional(v.boolean()),
    services: v.boolean(),
    customers: v.boolean(),
    orders: v.boolean(),
    chats: v.boolean(),
    properties: v.boolean(),
    roster: v.boolean(),
    reports: v.boolean(),
    /** Staff pay (Pay tab, profiles): the owner, while STAFF_PAY_ENABLED is on. */
    staffPay: v.optional(v.boolean()),
  }),
  /** The branches where this person holds any stock role. */
  stockBranchIds: v.optional(v.array(v.id('branches'))),
  cashierRules: resolvedCashierRulesValidator,
  marketingInvitation: v.union(v.null(), v.object({ role: marketingRole, expiresAt: v.number() })),
  marketingRole: v.union(v.null(), v.literal('admin'), marketingRole),
});

const grantStatus = { claimed: v.boolean(), expiresAt: expiry, expired: v.boolean(), updatedAt: v.number() };
export const staffAccessListPeopleResult = v.array(v.object({
  email: v.string(),
  role: v.union(v.null(), grantRole),
  branchIds,
  registrationPropertyIds: v.optional(v.array(v.id('properties'))),
  staffGrant: v.union(v.null(), v.object({ id: v.id('staffGrants'), revision: v.number(), role: grantRole, ...grantStatus })),
  separateMarketingAccount: v.boolean(),
  marketingGrant: v.union(v.null(), v.object({ id: v.id('marketingGrants'), revision: v.number(), role: marketingRole, ...grantStatus })),
}));

// Partner sign-in.
export const partnerLinkedVia = v.union(v.literal('invite'), v.literal('email'), v.literal('phone'));
/**
 * Why a sign-in is not (yet) a partner: `unavailable` (portal switched off), `claimable` (its verified
 * email or phone matches exactly one invited partner: Link offers it), `ambiguous` (more than one),
 * `not_found`, `taken` (that partner already has another sign-in), `archived`, `removed` (the
 * partner's portal sign-in was turned off).
 */
export const partnerStatusReason = v.union(
  v.literal('unavailable'), v.literal('claimable'), v.literal('ambiguous'), v.literal('not_found'),
  v.literal('taken'), v.literal('archived'), v.literal('removed'),
);
export const partnerStatusResult = v.object({
  state: v.union(v.literal('linked'), v.literal('unlinked')),
  reason: v.optional(partnerStatusReason),
  partnerName: v.optional(v.string()),
});
export const partnerClaimResult = v.object({ partnerName: v.string() });
/** A waiting join link, before it is claimed: whether it can still link, and to which partner. Nothing else. */
export const partnerInvitePreviewResult = v.object({ valid: v.boolean(), partnerName: v.optional(v.string()) });
