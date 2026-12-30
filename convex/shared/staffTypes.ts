import { v, type Infer } from 'convex/values';
import { closesDesk, customerPermissionsFor, roleDesk, type CustomerPermission, type DeskSwitches } from './customerPermissions';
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
/** The three rules the `refund` switch of a person's own list stands for. Every other rule stays the owner's. */
export const REFUND_RULES = ['refund', 'paymentFix', 'voidPaidSale'] as const satisfies readonly CashierAction[];
export type StaffRole = 'owner' | 'manager' | 'cashier' | null;

/**
 * The rules as they count for one cashier. Without their own list: the owner's rules. With one, its
 * `refund` switch decides the three refund rules; while the visit page is off it can only restrict.
 */
export function cashierRulesFor(rules: CashierRules, role: StaffRole, customerAccess: readonly CustomerPermission[] | undefined, visitOn: boolean): CashierRules {
  if (role !== 'cashier' || !customerAccess) return rules;
  const refund = customerPermissionsFor(role, customerAccess).includes('refund');
  return { ...rules, ...Object.fromEntries(REFUND_RULES.map(rule => [rule, refund && (visitOn || rules[rule] === 'cashier') ? 'cashier' : 'manager'])) };
}

export type StaffCapabilities = {
  checkout: boolean; approve: boolean; operations: boolean; manageTeam: boolean; settings: boolean; bookings: boolean;
  guestRegistration: boolean; services: boolean; customers: boolean; orders: boolean; chats: boolean; properties: boolean;
  roster: boolean; reports: boolean;
  /** Only the customer visit page: set (true) only for someone whose customerAccess list has no `money`. */
  customerVisit?: boolean;
};

/**
 * What a desk role opens. Pure, so Team can show what a role change takes away before saving.
 * `customerAccess` is the person's list (shared/customerPermissions). Without one, or with `money` in it,
 * the answer is the role's own. A list without `money` closes every desk area, the till first, and
 * leaves `customerVisit`; so does "No till". `desk` is the person's own two switches: stays with check-in
 * and the guest register, and deciding on refunds and discounts.
 */
export function staffCapabilities(role: StaffRole, customerAccess?: readonly CustomerPermission[], desk: DeskSwitches = roleDesk(role)): StaffCapabilities {
  const visitOnly = role !== null && desk.noTill || closesDesk(role, customerAccess);
  const bookings = !visitOnly && desk.bookings;
  const operations = !visitOnly && (role === 'owner' || role === 'manager');
  // Chats, leads and text messages are about anybody, whoever visits today: they take `openAll`.
  const anyCustomer = !customerAccess || customerPermissionsFor(role, customerAccess).includes('openAll');
  return {
    checkout: !visitOnly && role !== null, approve: !visitOnly && desk.approve, operations,
    manageTeam: role === 'owner', settings: role === 'owner',
    bookings, guestRegistration: bookings, services: operations, customers: operations, orders: operations,
    chats: operations && anyCustomer, properties: operations, roster: operations, reports: operations,
    // Marketing is resolved separately, through the existing marketing grants.
    ...(visitOnly ? { customerVisit: true } : {}),
  };
}

/** What a person can do that a list of their own changes, in the owner's words. `list` undefined = today's rules. */
function whatOpens(role: Exclude<StaffRole, 'owner' | null>, rules: CashierRules, list: readonly CustomerPermission[] | undefined, more: { registersGuests: boolean }): Record<string, boolean> {
  const can = staffCapabilities(role, list), own = list && customerPermissionsFor(role, list);
  const direct = cashierRulesFor(rules, role, list, true), till = (rule: CashierAction) => can.checkout && (can.approve || direct[rule] === 'cashier');
  const has = (key: CustomerPermission) => own?.includes(key) ?? false;
  return {
    'The page of any customer': has('openAll'),
    'The page of customers with a visit today': has('openAll') || (own?.length ?? 0) > 0,
    'Checkout, orders and receipts': can.checkout,
    'Bills for any customer, also without a visit today': can.checkout && (!own || has('openAll')),
    'Phone and email of the customers they open': has('book') || can.checkout && !own && role === 'manager',
    'Refunds without asking a manager': till('refund'),
    'Fixing a payment without asking a manager': till('paymentFix'),
    'Cancelling a paid receipt without asking a manager': till('voidPaidSale'),
    'Bookings, services, team hours and reports': can.operations,
    'Adding bookings and checking guests in': can.operations && (!own || has('book')),
    'Chats, leads and text messages': can.chats,
    'Guest registration for their villas': more.registersGuests && (own ? has('ids') : role === 'manager'),
    'Care notes and treatments': has('care') || has('treat'),
    'Health results and photos': has('healthSee') || has('photoSee'),
  };
}

/** What one person gains and loses when their list changes, for the owner to read before it is saved. */
export function accessChanges(role: Exclude<StaffRole, 'owner' | null>, rules: CashierRules, from: readonly CustomerPermission[] | undefined, to: readonly CustomerPermission[] | undefined, more: { registersGuests: boolean }) {
  const before = whatOpens(role, rules, from, more), after = whatOpens(role, rules, to, more);
  const only = (yes: Record<string, boolean>, no: Record<string, boolean>) => Object.keys(yes).filter(key => yes[key] && !no[key]);
  return { gains: only(after, before), loses: only(before, after) };
}

/** Capabilities `from` has that `to` lacks: non-empty means the change reduces access. */
export function lostStaffCapabilities(from: StaffRole, to: StaffRole) {
  const before = staffCapabilities(from);
  const after = staffCapabilities(to);
  return (Object.keys(before) as (keyof StaffCapabilities)[]).filter((key) => before[key] && !after[key]);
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
