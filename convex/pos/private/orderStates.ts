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
	/** Correct, refund, return or void a settled receipt. */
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
 * fails when a command is missing. `none`: it changes no existing order (it creates one, finds an open
 * one, or works on a return or approval whose receipt stays paid while it is open).
 *
 * `lock`, while a till payment (activeAttemptId) or guest online payment holds the order:
 * `refused`, `required` (the caller's own active till payment) or `unchecked` (the command doesn't look).
 */
export const ORDER_COMMANDS = {
	'addAppointmentFee.addAppointmentFee': { guard: 'edit', lock: 'refused' },
	'addItem.addItem': { guard: 'edit', lock: 'refused' },
	'adjust.adjust': { guard: 'receipt', lock: 'refused' },
	'amendOrderPayment.amendOrderPayment': { guard: 'receipt', lock: 'unchecked' },
	'applyOrderCoupon.applyOrderCoupon': { guard: 'edit', lock: 'refused' },
	'armPaymentLeg.armPaymentLeg': { guard: 'pay', lock: 'required' },
	'attach.attach': { guard: 'edit', lock: 'refused' },
	'cancelPaymentAttempt.cancelPaymentAttempt': { guard: 'pay', lock: 'required' },
	'changePaymentPlan.changePaymentPlan': { guard: 'pay', lock: 'required' },
	'clearOrder.clearOrder': { guard: 'edit', lock: 'refused' },
	'createOrder.createOrder': { guard: 'none', lock: 'unchecked' },
	'discardOrder.discardOrder': { guard: 'discard', lock: 'refused' },
	'handoverPaymentAttempt.releasePaymentAttempt': { guard: 'pay', lock: 'required' },
	'handoverPaymentAttempt.takeOverPaymentAttempt': { guard: 'pay', lock: 'required' },
	'linkCustomer.linkCustomer': { guard: 'edit', lock: 'refused' },
	'linkPaidLine.linkPaidLine': { guard: 'receipt', lock: 'unchecked' },
	'openOrderForLink.openOrderForLink': { guard: 'none', lock: 'unchecked' },
	'openStayCheckout.openStayCheckout': { guard: 'edit', lock: 'refused' },
	'overrideLinePrice.overrideLinePrice': { guard: 'edit', lock: 'refused' },
	'paymentEmailChoice.setPaymentEmailChoice': { guard: 'pay', lock: 'required' },
	'recheckOrderCoupon.recheckOrderCoupon': { guard: 'edit', lock: 'refused' },
	'recordPaymentLeg.recordPaymentLeg': { guard: 'pay', lock: 'required' },
	'recoverPaymentAttempt.armPaymentGiveBack': { guard: 'pay', lock: 'required' },
	'recoverPaymentAttempt.beginPaymentSwap': { guard: 'pay', lock: 'required' },
	'recoverPaymentAttempt.previewPaymentRecovery': { guard: 'pay', lock: 'required' },
	'recoverPaymentAttempt.startPaymentRecovery': { guard: 'pay', lock: 'required' },
	'refundLine.refundLine': { guard: 'receipt', lock: 'unchecked' },
	'removeLine.removeLine': { guard: 'edit', lock: 'refused' },
	'removeOrderCoupon.removeOrderCoupon': { guard: 'edit', lock: 'refused' },
	'restoreOrder.restoreOrder': { guard: 'restore', lock: 'unchecked' },
	'returnItems.arm': { guard: 'none', lock: 'unchecked' },
	'returnItems.askManager': { guard: 'receipt', lock: 'unchecked' },
	'returnItems.authorize': { guard: 'receipt', lock: 'unchecked' },
	'returnItems.cancel': { guard: 'none', lock: 'unchecked' },
	'returnItems.claim': { guard: 'none', lock: 'unchecked' },
	'returnItems.decideApproval': { guard: 'none', lock: 'unchecked' },
	'returnItems.recordPayout': { guard: 'none', lock: 'unchecked' },
	'returnItems.release': { guard: 'none', lock: 'unchecked' },
	'returnItems.retry': { guard: 'none', lock: 'unchecked' },
	// The online payment is refused; a till payment is not checked (direct mode only).
	'settleOrder.settleOrder': { guard: 'pay', lock: 'unchecked' },
	'settleOrder.settlePaymentAttempt': { guard: 'pay', lock: 'required' },
	// A bill's check finishes its own online payment and refuses a till payment; a stay's check has no order.
	'settleOrder.settleTransferCheck': { guard: 'pay', lock: 'unchecked' },
	'splitStayPayment.splitStayPayment': { guard: 'pay', lock: 'refused' },
	'startPaymentAttempt.startPaymentAttempt': { guard: 'pay', lock: 'refused' },
	'unlinkCustomer.unlinkCustomer': { guard: 'edit', lock: 'refused' },
	'unlinkPaidLine.unlinkPaidLine': { guard: 'receipt', lock: 'unchecked' },
	'updateLine.updateLine': { guard: 'edit', lock: 'refused' },
	'updateSourceLine.updateSourceLine': { guard: 'edit', lock: 'refused' },
	'voidOrder.voidOrder': { guard: 'receipt', lock: 'refused' },
	'voidUnreceivedOrder.voidUnreceivedOrder': { guard: 'receipt', lock: 'refused' },
} as const satisfies Record<string, { guard: OrderGuard | 'none'; lock: 'refused' | 'required' | 'unchecked' }>;
