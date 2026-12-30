import { grantRole, partnerLinkedVia, stockGrantRoles } from './validators';
import { marketingRole } from '../shared/affiliateTypes';
import { storedAccessList } from '../shared/customerPermissions';
import { stockSellMode } from '../shared/commerce/stock';
import { defineTable } from 'convex/server';
import { v } from 'convex/values';

// Owned by auth; assembled only by convex/schema.ts.
export const authTables = {
 staffGrants: defineTable({
  email: v.string(), role: grantRole, branchIds: v.array(v.id('branches')), tokenIdentifier: v.optional(v.string()), revision: v.optional(v.number()),
  displayName: v.optional(v.union(v.string(), v.null())),
  registrationPropertyIds: v.optional(v.array(v.id('properties'))),
  /** This person's switches: customer pages, No till, bookings and approvals (shared/customerPermissions readAccess). Absent = what their role opens. */
  customerAccess: v.optional(storedAccessList),
  /** The service person (staff) this invitation is for; linked and cleared when it is accepted. */
  pendingStaffId: v.optional(v.id('staff')),
  inviteExpiresAt: v.optional(v.number()), createdAt: v.number(), updatedAt: v.number(), updatedByEmail: v.string()
 }).index('by_email', ['email']).index('by_tokenIdentifier', ['tokenIdentifier'])
   .index('by_role', ['role']).index('by_role_and_tokenIdentifier', ['role', 'tokenIdentifier']),
 // Marketing grants bind an explicit email invitation to the authenticated canonical identity.
 marketingGrants: defineTable({
  email: v.string(),
  role: marketingRole,
  revision: v.optional(v.number()),
  inviteExpiresAt: v.optional(v.number()),
  tokenIdentifier: v.optional(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
  updatedByEmail: v.string()
 }).index('by_email', ['email']).index('by_tokenIdentifier', ['tokenIdentifier']),
 stockGrants: defineTable({
  branchId: v.id('branches'), staffGrantId: v.id('staffGrants'), roles: stockGrantRoles,
  revision: v.number(), changedBy: v.string(), changedAt: v.number(),
 }).index('by_branch_staff', ['branchId', 'staffGrantId'])
  /** Stock leads at a branch, for the stocktake approver rule and the morning stock digest. */
  .index('by_branch_lead', ['branchId', 'roles.lead'])
  /** Buyers at a branch, for the morning stock digest. */
  .index('by_branch_buyer', ['branchId', 'roles.buyer']),
 stockBranchPolicies: defineTable({
  branchId: v.id('branches'), directOrder: v.boolean(), directReceipt: v.boolean(),
  /** Purchasing policies (optional; absent = off). The order issuer may not receive it. */
  separateReceiving: v.optional(v.boolean()),
  /** Satang. Direct orders above it need a different approver before they are issued. */
  directOrderLimit: v.optional(v.number()),
  /** Whole percent of a line's ordered quantity that may be accepted beyond due (absent = 0, off). Above it, hold the excess. */
  overReceiptTolerancePct: v.optional(v.number()),
  /** Printed on supplier copies of purchase orders. */
  receivingContact: v.optional(v.string()), receivingPhone: v.optional(v.string()),
  /** Checkout stock mode (absent = Warn). Only the owner changes it (commerce.stock.setStockMode). */
  sellMode: v.optional(stockSellMode),
  /** When a whole-branch count last made Block available. Nothing sets it before the branch stocktake exists. */
  blockUnlockedAt: v.optional(v.number()),
  /** Stocktake recount rule: a counted line this many units off needs a recount or a reason (absent = 4). */
  countRecountUnits: v.optional(v.number()),
  /** When a whole-branch count last posted. */
  lastFullCountAt: v.optional(v.number()),
  /** The 08:00 morning stock digest (absent = on). Only the owner changes it (commerce.stockDigest.setMorningDigest). */
  morningDigest: v.optional(v.boolean()),
  revision: v.number(), changedBy: v.string(), changedAt: v.number(),
 }).index('by_branch', ['branchId']),
 // A sign-in bound to exactly one outside partner (marketingAffiliates), any Clerk method.
 partnerAccounts: defineTable({
  tokenIdentifier: v.string(), subject: v.string(), affiliateId: v.id('marketingAffiliates'),
  linkedVia: partnerLinkedVia, linkedAt: v.number(),
 }).index('by_tokenIdentifier', ['tokenIdentifier']).index('by_affiliateId', ['affiliateId']),
 /** The owner's one-time join links: only the SHA-256 of the token is kept. */
 partnerInvites: defineTable({
  affiliateId: v.id('marketingAffiliates'), tokenHash: v.string(), expiresAt: v.number(),
  createdAt: v.number(), createdByEmail: v.string(), usedAt: v.optional(v.number()),
 }).index('by_tokenHash', ['tokenHash']).index('by_affiliateId', ['affiliateId']),
};
