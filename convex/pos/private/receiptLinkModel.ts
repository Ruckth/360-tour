import type { WithoutSystemFields } from 'convex/server';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { flags } from '../../lib/env';
import { SECRET_SHAPE, sha256 } from '../../shared/displayTokens';
import { MAX_ORDER_REFUNDS } from '../../shared/orderMath';
import { readCommerceReceiptStatus } from './orderLifecycle';
import { orderRefunds } from './orderRefunds';

/**
 * Receipt on phone (pos/receiptLinks.ts): secret links to one paid order's receipt, stored only as
 * hashes, read the way trip and bill-pay links are (bookings/private/tripAccess.ts, pos/guestPay.ts).
 */

/**
 * The `guestReceiptLinks` switch (server-side, off unless `GUEST_RECEIPT_LINKS_ENABLED=true`). Off, displays
 * issue no new links and offer no QR; links already issued keep working until they expire (or delete their
 * `receiptLinks` rows to close them at once).
 *
 * ENABLEMENT GATE (as `/trip/<secret>`, bookings/private/tripAccess.ts): `/receipt/<secret>` carries a live
 * secret in its path, so every host request log sees it. Do not set the switch until the host's request
 * logs and every log drain drop or redact `/receipt/*` paths, verified on the real deployment, or until the
 * link moves to a fragment that the page exchanges by POST. Until then it stays off everywhere but tests.
 */
export function receiptLinksEnabled(): boolean {
	return flags.guestReceiptLinks();
}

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
	const shaped = SECRET_SHAPE.test(token);
	const secretHash = await receiptTokenHash(shaped ? token : '');
	if (!shaped) return null;
	const link = await ctx.db.query('receiptLinks').withIndex('by_secretHash', (q) => q.eq('secretHash', secretHash)).unique();
	return link && now < link.expiresAt ? link : null;
}

/** The only way a link is stored: it opens exactly one thing, so a paper's link never opens the order's receipt. */
export function insertReceiptLink(ctx: MutationCtx, link: WithoutSystemFields<Doc<'receiptLinks'>>) {
	if ([link.orderId, link.snapshotId, link.documentId].filter((id) => id !== undefined).length !== 1) {
		throw new Error('A receipt link names exactly one order, snapshot or document'); // invariant-only: programming invariant
	}
	return ctx.db.insert('receiptLinks', link);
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
 * What came back on a paid receipt, and whether that is all of it, by the staff receipt's rule
 * (pos/orders.ts getOrder: `fullyRefunded`). On a commerce receipt that is the value returned, cash or a
 * replacement gift voucher: `returnedTotal` counts cash only, so a voucher-only return would read ฿0.
 * A history past the refund cap never counts as fully refunded.
 */
export async function receiptRefunds(ctx: QueryCtx, order: Doc<'orders'>, lines: readonly Doc<'orderLines'>[], total: number) {
	if (await readCommerceReceiptStatus(ctx, order, lines)) {
		const returned = lines.reduce((sum, line) => sum + (line.saleSnapshot?.returnedAmount ?? 0), 0);
		// A completed return that issued gift slips (getOrder's `hasReplacementSlips`; the staff receipt lists them as replacement vouchers).
		const replacementVoucher = returned > 0 && await ctx.db.query('orderReturns')
			.withIndex('by_orderId_and_hasReplacementSlips', (q) => q.eq('orderId', order._id).eq('hasReplacementSlips', true)).first() !== null;
		return { refunded: returned, full: total > 0 && returned === total, replacementVoucher };
	}
	const rows = await orderRefunds(ctx, order._id, true);
	const refunded = rows.reduce((sum, row) => sum + row.amount, 0);
	return { refunded, full: rows.length <= MAX_ORDER_REFUNDS && total > 0 && refunded === total, replacementVoucher: false };
}
