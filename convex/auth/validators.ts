import { v } from 'convex/values';
import { branchState } from '../shared/branchTypes';
import { marketingRole } from '../shared/affiliateTypes';
import { customerAccessList, deskSwitches } from '../shared/customerPermissions';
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
const marketingCapabilities = v.object({
  view: v.boolean(), sales: v.boolean(), draft: v.boolean(), publish: v.boolean(), spend: v.boolean(), partners: v.boolean(),
  reviewCredits: v.boolean(), manageAccess: v.boolean(), serviceFinance: v.boolean(), programme: v.boolean(), payouts: v.boolean(),
});

export const staffAccessMyAccessResult = v.object({
  needsNameSync: v.optional(v.boolean()),
  email: v.union(v.null(), v.string()),
  role: v.union(v.null(), grantRole),
  companyScope: v.boolean(),
  branches: v.array(v.object({ id: v.id('branches'), key: v.string(), name: v.string(), slug: v.string(), state: branchState })),
  pendingInvitation: v.union(
    v.null(),
    v.object({ role: v.literal('owner'), expiresAt: v.null(), branchIds, branches: invitedBranches }),
    v.object({ role: staffRole, expiresAt: v.number(), branchIds, branches: invitedBranches, visitTeam: v.optional(v.literal(true)) }),
  ),
  capabilities: v.object({
    marketing: v.boolean(),
    checkout: v.boolean(),
    /** They hold a stock role somewhere, whatever their desk role. */
    stock: v.optional(v.boolean()),
    /** One of those roles reads what stock costs (buyer or lead). */
    stockCosts: v.optional(v.boolean()),
    /** Their Marketing role reads and enters spend, which Profitability needs. */
    marketingSpend: v.optional(v.boolean()),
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
    /** Set only for someone who opens the customer visit page and no desk area. */
    customerVisit: v.optional(v.boolean()),
  }),
  /** The customer visit page's switches that are on. Absent while the page is off, and for people with no role. */
  customerSwitches: v.optional(v.object({ visit: v.literal(true), health: v.boolean(), tax: v.boolean() })),
  /** Their own list opens customer pages (shared/customerPermissions). Absent for the owner, for people without a list and while the page is off. */
  customerPages: v.optional(v.literal(true)),
  /** Their own switches on the customer pages (as visits/access.mine), so no page waits to ask. Absent while the page is off, and for people with no role. */
  customerPermissions: v.optional(customerAccessList),
  /** Customer settings opens for them (the `setup` switch), while the visit page is on. */
  customerSetup: v.optional(v.literal(true)),
  /** They have their own list, so what they see of a guest depends on who has a visit today. Absent for everyone else. */
  ownList: v.optional(v.literal(true)),
  /** An owner chose "No till": they see their own work. */
  noTill: v.optional(v.literal(true)),
  /** They have no access yet because their desk or Marketing invitation ran out. */
  invitationExpired: v.optional(v.literal(true)),
  /** Their sign-in is linked to someone in Therapists, so My services is theirs. */
  therapist: v.optional(v.literal(true)),
  /** How-to guides are on (HOW_TO_GUIDES). Absent while they are off, and for people with no role. */
  howTo: v.optional(v.literal(true)),
  /** The branches where this person holds any stock role. */
  stockBranchIds: v.optional(v.array(v.id('branches'))),
  cashierRules: resolvedCashierRulesValidator,
  marketingInvitation: v.union(v.null(), v.object({ role: marketingRole, expiresAt: v.number() })),
  marketingRole: v.union(v.null(), v.literal('admin'), marketingRole),
  /** What Marketing opens to them, as marketing/access.current says it, so its pages don't ask again. Absent without Marketing. */
  marketingCapabilities: v.optional(marketingCapabilities),
});

const grantStatus = { claimed: v.boolean(), expiresAt: expiry, expired: v.boolean(), updatedAt: v.number() };
export const staffAccessListPeopleResult = v.array(v.object({
  email: v.string(),
  role: v.union(v.null(), grantRole),
  /** Their own list of customer page switches; without `money` in it they are Visit team, without Checkout. */
  customerAccess: v.optional(customerAccessList),
  /** Their desk switches. Absent for owners, who have everything, and for people without desk access. */
  desk: v.optional(deskSwitches),
  /** What their customer page list also closes, beside that page (shared/customerPermissions listCloses). */
  listCloses: v.optional(v.union(v.literal('till'), v.literal('bookings'))),
  /** The stock roles they hold, at any branch. Which branch, and changing them, is in Stock. */
  stockRoles: v.optional(v.array(v.union(v.literal('requester'), v.literal('approver'), v.literal('buyer'), v.literal('receiver'), v.literal('lead')))),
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
