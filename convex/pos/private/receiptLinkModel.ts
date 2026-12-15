import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { sha256 } from '../../shared/displayTokens';
import { MAX_ORDER_REFUNDS } from '../../shared/orderMath';
import { readCommerceReceiptStatus } from './orderLifecycle';
import { orderRefunds } from './orderRefunds';

/**
 * Receipt on phone (pos/receiptLinks.ts): secret links to one paid order's receipt, stored only as
 * hashes, read the way trip and bill-pay links are (bookings/private/tripAccess.ts, pos/guestPay.ts).
 */

/** `randomSecret()`: 32 random bytes, base64url. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/**
 * A display issues a link each time it shows an order's QR (again after a reload, while older QRs keep
 * working), so one order collects a few. This bounds how many.
 */
export const RECEIPT_LINKS_PER_ORDER = 10;

/** Purpose-labelled, so the hash of a receipt secret can never match one stored for another kind of token. */
export function receiptTokenHash(token: string): Promise<string> {
	return sha256(`receipt-link:v1:${token}`);
}

/**
 * The link a secret opens, or null for every link that does not work (malformed, unknown or expired):
 * the caller answers them all the same way. A malformed secret is hashed too, so every refusal does the same work.
 */
export async function readReceiptLink(ctx: QueryCtx, token: string, now: number): Promise<Doc<'receiptLinks'> | null> {
	const shaped = TOKEN_SHAPE.test(token);
	const secretHash = await receiptTokenHash(shaped ? token : '');
	if (!shaped) return null;
	const link = await ctx.db.query('receiptLinks').withIndex('by_secretHash', (q) => q.eq('secretHash', secretHash)).unique();
	return link && now < link.expiresAt ? link : null;
}

/** One order's links (never more than RECEIPT_LINKS_PER_ORDER). */
export function orderReceiptLinks(ctx: QueryCtx | MutationCtx, orderId: Id<'orders'>) {
	return ctx.db.query('receiptLinks').withIndex('by_orderId', (q) => q.eq('orderId', orderId)).take(RECEIPT_LINKS_PER_ORDER);
}

/** Whether the guest has opened any of this order's receipt links. */
export async function receiptOpened(ctx: QueryCtx, orderId: Id<'orders'>) {
	return (await orderReceiptLinks(ctx, orderId)).some((link) => link.openedAt !== undefined);
}

/**
 * What has been refunded on a paid receipt, and whether that is all of it, by the staff receipt's rule
 * (pos/orders.ts getOrder: `refundedAmountSatang`, `fullyRefunded`). A history past the refund cap never
 * counts as fully refunded.
 */
export async function receiptRefunds(ctx: QueryCtx, order: Doc<'orders'>, lines: readonly Doc<'orderLines'>[], total: number) {
	if (await readCommerceReceiptStatus(ctx, order, lines)) {
		const returned = lines.reduce((sum, line) => sum + (line.saleSnapshot?.returnedAmount ?? 0), 0);
		return { refunded: order.returnedTotal ?? 0, full: total > 0 && returned === total };
	}
	const rows = await orderRefunds(ctx, order._id, true);
	const refunded = rows.reduce((sum, row) => sum + row.amount, 0);
	return { refunded, full: rows.length <= MAX_ORDER_REFUNDS && total > 0 && refunded === total };
}
