import { v, type Infer } from 'convex/values';
import { correctedTender, storedRefundMethod } from './financeValidators';

/** Public contract shared by schema, Team and checkout. No server imports. */
export const staffDisplayName = (name?: string) => name?.trim().slice(0, 200) || null;

export const staffRole = v.union(v.literal('manager'), v.literal('cashier'));
export const actionPermission = v.union(v.literal('manager'), v.literal('cashier'));
export const cashierRulesFields = {
  discountLimitPercent: v.number(),
  voidPaidSale: actionPermission,
  customPrice: actionPermission,
  paymentFix: actionPermission,
  refund: v.optional(actionPermission),
  sessionWaive: v.optional(actionPermission),
  benefitEdit: v.optional(actionPermission),
};
export const cashierRulesValidator = v.object(cashierRulesFields);
export const resolvedCashierRulesValidator = v.object({
  ...cashierRulesFields,
  refund: actionPermission,
  sessionWaive: actionPermission,
  benefitEdit: actionPermission,
  revision: v.number(),
});
export type CashierRules = Infer<typeof resolvedCashierRulesValidator>;
export type CashierAction = Exclude<keyof CashierRules, 'revision' | 'discountLimitPercent'>;
export const DEFAULT_CASHIER_RULES: CashierRules = {
  revision: 0, discountLimitPercent: 1000,
  voidPaidSale: 'manager', customPrice: 'manager', paymentFix: 'manager', refund: 'manager', sessionWaive: 'manager', benefitEdit: 'manager',
};
export type StaffRole = 'owner' | 'manager' | 'cashier' | null;

/** What a desk role opens. Pure, so Team can show what a role change takes away before saving. */
export function staffCapabilities(role: StaffRole) {
  const operations = role === 'owner' || role === 'manager';
  return {
    checkout: role !== null, approve: operations, operations,
    manageTeam: role === 'owner', settings: role === 'owner',
    bookings: operations, guestRegistration: operations, services: operations, customers: operations, orders: operations,
    chats: operations, properties: operations, roster: operations, reports: operations,
    // Marketing is resolved separately, through the existing marketing grants.
  };
}

/** Capabilities `from` has that `to` lacks: non-empty means the change reduces access. */
export function lostStaffCapabilities(from: StaffRole, to: StaffRole) {
  const before = staffCapabilities(from);
  const after = staffCapabilities(to);
  return (Object.keys(before) as (keyof typeof before)[]).filter((key) => before[key] && !after[key]);
}

export const STAFF_INVITATION_TTL_MS = 14 * 86_400_000;
export const APPROVAL_TTL_MS = 5 * 60_000;
export const lineDiscountValidator = v.object({ type: v.union(v.literal('amount'), v.literal('percent')), value: v.number() });
export const amendedCustomerValidator = v.object({ customerId: v.union(v.null(), v.id('customers')), expectedCustomerRevision: v.optional(v.number()) });

export const orderRefundFields = {
  lineId: v.id('orderLines'), amount: v.number(), currency: v.string(), method: storedRefundMethod, idempotencyKey: v.string(),
};

/** Payloads are immutable. Order IDs, non-refund reasons and correction keys come from the request. */
export const approvalPayload = v.union(
  v.object({ kind: v.literal('refund'), lineId: v.id('orderLines'), amountSatang: v.number(), currency: v.string(), method: storedRefundMethod, idempotencyKey: v.string(), reason: v.string() }),
  v.object({ kind: v.literal('discount'), lineId: v.id('orderLines'), discount: lineDiscountValidator }),
  v.object({ kind: v.literal('customPrice'), action: v.literal('overrideLinePrice'), lineId: v.id('orderLines'), price: v.union(v.number(), v.null()), note: v.string() }),
  v.object({ kind: v.literal('customPrice'), action: v.literal('addCustomItem'), name: v.string(), price: v.number() }),
  v.object({ kind: v.literal('customPrice'), action: v.literal('updateSourceLine'), lineId: v.id('orderLines') }),
  v.object({ kind: v.literal('customPrice'), action: v.literal('attachSource'), bookingId: v.optional(v.id('bookings')), appointmentId: v.optional(v.id('appointments')) }),
  v.object({ kind: v.literal('voidPaidSale') }),
  v.object({ kind: v.literal('paymentFix'), action: v.literal('amendOrderPayment'), tenders: v.optional(v.array(correctedTender)), effectiveAt: v.optional(v.number()), customer: v.optional(amendedCustomerValidator) }),
  v.object({ kind: v.literal('paymentFix'), action: v.literal('voidUnreceivedOrder') }),
  v.object({ kind: v.literal('paymentFix'), action: v.literal('linkPaidLine'), lineId: v.id('orderLines'), appointmentId: v.optional(v.id('appointments')), bookingId: v.optional(v.id('bookings')), expectedTargetRevision: v.number(), notifyGuest: v.optional(v.boolean()) }),
  v.object({ kind: v.literal('paymentFix'), action: v.literal('unlinkPaidLine'), linkId: v.id('orderLineLinks') }),
);
export type ApprovalPayload = Infer<typeof approvalPayload>;
export const approvalStatus = v.union(v.literal('pending'), v.literal('applied'), v.literal('rejected'), v.literal('cancelled'), v.literal('expired'), v.literal('stale'));

export const storedApprovalPayload = approvalPayload;

export const storedApprovalStatus = v.union(approvalStatus, v.literal('authorized'));
