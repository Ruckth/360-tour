import type { Doc } from '../../_generated/dataModel';
import { DISCARDED_ORDER } from './orderLifecycle';

export type OrderStatus = Doc<'orders'>['status'];
type ClosedStatus = Exclude<OrderStatus, 'draft'>;

/** Every order status. orderStates.test.ts fails when the schema gains one this table doesn't place. */
export const ORDER_STATUSES = ['draft', 'paid', 'void', 'discarded'] as const satisfies readonly OrderStatus[];

/** The statuses each guard accepts: an allow-list, so a new status is refused until it is added here. */
const GUARD_STATUSES = {
	/** Change a draft's rows, coupon or customer (editableOrder). */
	edit: ['draft'],
	/** Take payment: start, run or settle a payment, or split a room bill. */
	pay: ['draft'],
	discard: ['draft'],
	restore: ['discarded'],
	/**
	 * Correct, refund, return or void a settled receipt. Relies on void-unreceived orders always being
	 * `status: 'void'` (paymentCorrections writes both in one patch).
	 */
	receipt: ['paid'],
} as const satisfies Record<string, readonly OrderStatus[]>;

export type OrderGuard = keyof typeof GUARD_STATUSES;

export function orderAllows(guard: OrderGuard, status: OrderStatus) {
	return (GUARD_STATUSES[guard] as readonly OrderStatus[]).includes(status);
}

/** The refusal for a draft-only command on an order that is no longer a draft. */
export function closedOrderMessage(status: OrderStatus) {
	const messages: Record<ClosedStatus, string> = {
		paid: 'This order is already paid',
		void: 'This order was voided',
		discarded: DISCARDED_ORDER,
	};
	return status === 'draft' ? 'This order is still open' : messages[status];
}

/**
 * Every mutation in pos/commands (`file.export`) and the order guard it applies; orderStates.test.ts
 * fails when a command is missing. Scope: pos/commands only (approvals, guest pay, online payments and
 * memberships still check status themselves). `none`: it changes no existing order (it creates one,
 * finds an open one, or works on a return or approval whose receipt stays paid while it is open).
 * This is a map for readers and the completeness test; only the spot checks tie rows to runtime.
 */
export const ORDER_COMMANDS = {
	'addAppointmentFee.addAppointmentFee': 'edit',
	'addItem.addItem': 'edit',
	// A bill of its own, made with the fee on it.
	'addStayFee.addStayFee': 'none',
	'adjust.adjust': 'receipt',
	'amendOrderPayment.amendOrderPayment': 'receipt',
	'applyOrderCoupon.applyOrderCoupon': 'edit',
	'armPaymentLeg.armPaymentLeg': 'pay',
	'attach.attach': 'edit',
	'cancelPaymentAttempt.cancelPaymentAttempt': 'pay',
	'changePaidSeller.changePaidSeller': 'receipt',
	'changePaidSeller.changePaidSellers': 'receipt',
	'changePaymentPlan.changePaymentPlan': 'pay',
	'clearOrder.clearOrder': 'edit',
	'createOrder.createOrder': 'none',
	'discardOrder.discardOrder': 'discard',
	// Set aside a bill on which only items were tapped, take it back, and label an open one.
	'discardOrder.keepBill': 'restore',
	'discardOrder.labelOrder': 'edit',
	'discardOrder.leaveBill': 'discard',
	'handoverPaymentAttempt.releasePaymentAttempt': 'pay',
	'handoverPaymentAttempt.takeOverPaymentAttempt': 'pay',
	'linkCustomer.linkCustomer': 'edit',
	'linkPaidLine.linkPaidLine': 'receipt',
	'linkTripStay.linkTripStay': 'edit',
	// Two of the commands here in one call; each keeps its own guard.
	'oneCallPayment.recordAndSettle': 'pay',
	'oneCallPayment.startAndArm': 'pay',
	'openOrderForLink.openOrderForLink': 'none',
	'openStayCheckout.openStayCheckout': 'edit',
	'overrideLinePrice.overrideLinePrice': 'edit',
	'paymentEmailChoice.setPaymentEmailChoice': 'pay',
	'recheckOrderCoupon.recheckOrderCoupon': 'edit',
	'recordPaymentLeg.recordPaymentLeg': 'pay',
	'recoverPaymentAttempt.armPaymentGiveBack': 'pay',
	'recoverPaymentAttempt.beginPaymentSwap': 'pay',
	'recoverPaymentAttempt.previewPaymentRecovery': 'pay',
	'recoverPaymentAttempt.startPaymentRecovery': 'pay',
	'refundLine.refundLine': 'receipt',
	'removeLine.removeLine': 'edit',
	'removeOrderCoupon.removeOrderCoupon': 'edit',
	'restoreOrder.restoreOrder': 'restore',
	'returnItems.arm': 'none',
	'returnItems.askManager': 'receipt',
	'returnItems.authorize': 'receipt',
	'returnItems.cancel': 'none',
	'returnItems.claim': 'none',
	'returnItems.decideApproval': 'none',
	// The receipt guard applies only to a `given` payout.
	'returnItems.recordPayout': 'receipt',
	'returnItems.release': 'none',
	'returnItems.retry': 'none',
	'settleOrder.settlePaymentAttempt': 'pay',
	'settleOrder.settleTransferCheck': 'pay',
	'splitStayPayment.splitStayPayment': 'pay',
	'startPaymentAttempt.startPaymentAttempt': 'pay',
	'unlinkCustomer.unlinkCustomer': 'edit',
	'unlinkPaidLine.unlinkPaidLine': 'receipt',
	'updateLine.updateLine': 'edit',
	'updateSourceLine.updateSourceLine': 'edit',
	'voidOrder.voidOrder': 'receipt',
	'voidUnreceivedOrder.voidUnreceivedOrder': 'receipt',
} as const satisfies Record<string, OrderGuard | 'none'>;
