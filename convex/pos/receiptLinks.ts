import { v, type Infer } from 'convex/values';
import { deviceMutation, publicMutation, publicQuery } from '../auth/model';
import { TRIP_RECEIPT_DAYS } from '../bookings/model';
import { enforceRateLimit } from '../messaging/model';
import { getEffectiveSettings } from '../settings/model';
import { PAID_SHOWN_MS } from '../shared/displayTypes';
import { randomSecret } from '../shared/displayTokens';
import { DAY_MS } from '../shared/time';
import { maskVoucherCodes } from '../shared/voucherCode';
import { displayCoupon, displayLines, displayPaidAt } from './private/displayView';
import { receiptTotals } from './private/orderLifecycle';
import { orderLines } from './private/orderLines';
import { RECEIPT_LINKS_PER_ORDER, orderReceiptLinks, readReceiptLink, receiptRefunds, receiptTokenHash } from './private/receiptLinkModel';
import { receiptLinksByTokenResult, receiptLinksIssueForDisplayResult, receiptLinksMarkOpenedResult } from './validators';

/**
 * Receipt on phone (cool elements P2). On the Paid screen the customer display shows a QR for
 * `/receipt/<secret>`; the guest opens their receipt on their own phone, and the display, seeing it
 * opened, goes back to Welcome. A link opens one receipt for a year (as My trip keeps receipts), shows
 * only the display's whitelist, and is stored only as a hash.
 */

/** As long as My trip keeps a stay's receipts. */
const RECEIPT_LINK_MS = TRIP_RECEIPT_DAYS * DAY_MS;
/** Opens of links that don't work, allowed per window; working links always open. */
const INVALID_OPEN_LIMIT = 30;
const INVALID_OPEN_WINDOW_MS = 10 * 60_000;

/**
 * Display device: a link to the receipt on this display's Paid screen. Only for the paid order its
 * till shows, and only while that Paid screen is up (PAID_SHOWN_MS from payment). The secret is
 * returned this once; only its hash is kept. Null otherwise, or once the order has all its links.
 */
export const issueForDisplay = deviceMutation({
	returns: receiptLinksIssueForDisplayResult,
	args: { token: v.string() },
	handler: async (ctx): Promise<{ secret: string } | null> => {
		const display = ctx.device;
		if (display?.status !== 'active') return null;
		const till = await ctx.db.get(display.tillId);
		const order = till?.orderId ? await ctx.db.get(till.orderId) : null;
		const now = Date.now();
		if (!order || order.status !== 'paid' || order.receiptNumber === undefined || !order.hasItems) return null;
		const paidAt = displayPaidAt(order);
		if (now >= paidAt + PAID_SHOWN_MS) return null;
		if ((await orderReceiptLinks(ctx, order._id)).length >= RECEIPT_LINKS_PER_ORDER) return null;
		const secret = randomSecret();
		await ctx.db.insert('receiptLinks', { orderId: order._id, secretHash: await receiptTokenHash(secret), createdAt: now, expiresAt: paidAt + RECEIPT_LINK_MS });
		return { secret };
	}
});

const UNAVAILABLE = { state: 'unavailable' } as const;

/** Public: the guest's receipt from a secret link. Every link that does not work gets the same answer. */
export const byToken = publicQuery({
	reason: 'Secret receipt link: a hashed, expiring link opens one receipt, whitelisted like the customer display; every link that does not work gets one answer.',
	args: { token: v.string() },
	returns: receiptLinksByTokenResult,
	handler: async (ctx, { token }): Promise<Infer<typeof receiptLinksByTokenResult>> => {
		const link = await readReceiptLink(ctx, token, Date.now());
		// Read only after the link is accepted, so a wrong link learns nothing about any order.
		const order = link ? await ctx.db.get(link.orderId) : null;
		if (!order || (order.status !== 'paid' && order.status !== 'void') || order.receiptNumber === undefined) return UNAVAILABLE;
		const [lines, { businessName }] = await Promise.all([orderLines(ctx, order._id), getEffectiveSettings(ctx)]);
		const totals = receiptTotals(order, lines);
		// A void receipt never had refunds (a void refuses them).
		const refunds = order.status === 'paid' ? await receiptRefunds(ctx, order, lines, totals.total) : { refunded: 0, full: false };
		return {
			state: 'receipt',
			status: order.status === 'void' ? 'void' : refunds.full ? 'refunded' : 'paid',
			businessName,
			receiptNumber: order.receiptNumber,
			paidAt: displayPaidAt(order),
			currency: order.currency,
			// A link anyone may forward never carries a full voucher code.
			lines: displayLines(lines).map((line) => ({ ...line, name: maskVoucherCodes(line.name), detail: line.detail === null ? null : maskVoucherCodes(line.detail) })),
			coupon: displayCoupon(order, totals),
			total: totals.total,
			vat: totals.vat,
			amountPaid: totals.due,
			refunded: refunds.refunded,
		};
	}
});

/**
 * Public: the guest's phone opened the receipt, so the display can show "On your phone". Idempotent:
 * the first open is kept. A working link always marks; links that don't work count toward (and past it
 * are refused by) a rate limit, and otherwise answer like a working one.
 */
export const markOpened = publicMutation({
	reason: 'Secret receipt link: records the first open of a hashed, expiring link; idempotent, and links that do not work are rate limited.',
	args: { token: v.string() },
	returns: receiptLinksMarkOpenedResult,
	handler: async (ctx, { token }): Promise<null> => {
		const now = Date.now();
		const link = await readReceiptLink(ctx, token, now);
		if (!link) {
			await enforceRateLimit(ctx, 'receipt-open:invalid', INVALID_OPEN_LIMIT, INVALID_OPEN_WINDOW_MS);
			return null;
		}
		if (link.openedAt === undefined) await ctx.db.patch(link._id, { openedAt: now });
		return null;
	}
});
