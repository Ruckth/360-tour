import { v, type Infer } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { deviceMutation, internalMutation, publicMutation, publicQuery } from '../auth/model';
import { TRIP_RECEIPT_DAYS } from '../bookings/model';
import { flags } from '../lib/env';
import { getEffectiveSettings } from '../settings/model';
import { PAID_SHOWN_MS } from '../shared/displayTypes';
import { randomSecret } from '../shared/displayTokens';
import { DAY_MS } from '../shared/time';
import { maskVoucherCodes } from '../shared/voucherCode';
import { displayCoupon, displayLines, displayPaidAt } from './private/displayView';
import { receiptTotals } from './private/orderLifecycle';
import { orderLines } from './private/orderLines';
import { customerProfiles } from './private/customerIds';
import { sourceCustomer } from './private/paperBills';
import { guestContent, guestSummary, paperRow, readPaper } from './private/paperViews';
import { RECEIPT_LINKS_PER_ORDER, insertReceiptLink, orderReceiptLinks, readReceiptLink, receiptLinksEnabled, receiptRefunds, receiptTokenHash } from './private/receiptLinkModel';
import { guestPaperContent } from './paperTables';
import { receiptLinksByTokenResult, receiptLinksIssueForDisplayResult, receiptLinksMarkOpenedResult } from './validators';

/**
 * Receipt on phone. On the Paid screen the customer display shows a QR for
 * `/receipt/<secret>`; the guest opens their receipt on their own phone, and the display, seeing it
 * opened, goes back to Welcome. A link opens one receipt for a year (as My trip keeps receipts), shows
 * only the display's whitelist, and is stored only as a hash.
 */

/** As long as My trip keeps a stay's receipts. */
const RECEIPT_LINK_MS = TRIP_RECEIPT_DAYS * DAY_MS;
const PURGE_BATCH = 200;

/**
 * Display device: a link to the receipt on this display's Paid screen. Only while the switch is on
 * (receiptLinksEnabled), for the paid order its till shows, and only while that Paid screen is up
 * (PAID_SHOWN_MS from payment). The secret is returned this once; only its hash is kept. Null
 * otherwise, or once the order has all its links.
 */
export const issueForDisplay = deviceMutation({
	returns: receiptLinksIssueForDisplayResult,
	args: { token: v.string() },
	handler: async (ctx): Promise<{ secret: string } | null> => {
		const display = ctx.device;
		if (!receiptLinksEnabled() || display?.status !== 'active') return null;
		const till = await ctx.db.get(display.tillId);
		const order = till?.orderId ? await ctx.db.get(till.orderId) : null;
		const now = Date.now();
		if (!order || order.status !== 'paid' || order.receiptNumber === undefined || !order.hasItems) return null;
		const paidAt = displayPaidAt(order);
		if (now >= paidAt + PAID_SHOWN_MS) return null;
		if ((await orderReceiptLinks(ctx, order._id)).length >= RECEIPT_LINKS_PER_ORDER) return null;
		const secret = randomSecret();
		await insertReceiptLink(ctx, { orderId: order._id, secretHash: await receiptTokenHash(secret), createdAt: now, expiresAt: paidAt + RECEIPT_LINK_MS });
		return { secret };
	}
});

const UNAVAILABLE = { state: 'unavailable' } as const;

/**
 * The paper of a link made on the Money tab. Those work only while the visit page and links are on, a tax paper only
 * while tax papers are, and none once its customer, under any of their merged profiles, is being erased or is gone.
 */
async function linkedPaper(ctx: QueryCtx, link: Doc<'receiptLinks'> | null) {
	if (!link || !flags.customerVisit() || !receiptLinksEnabled()) return null;
	const paper = link.documentId ? await readPaper(ctx, { documentId: link.documentId }) : link.snapshotId ? await readPaper(ctx, { snapshotId: link.snapshotId }) : null;
	if (!paper) return null;
	const row = paperRow(paper), customerId = row.customerId ?? await sourceCustomer(ctx, 'source' in row ? row.source : row);
	const profiles = customerId ? await customerProfiles(ctx, customerId) : [];
	return customerId && !profiles.length || profiles.some((profile) => profile.erasingAt !== undefined) ? null : paper;
}

/**
 * Public: the guest's receipt from a secret link. Every link that does not work gets the same answer. For a link to
 * one paper it says only which paper that is; who it is made out to and what was bought come from `paperByToken`.
 */
export const byToken = publicQuery({
	reason: 'Secret receipt link: a hashed, expiring link opens one receipt, whitelisted like the customer display; every link that does not work gets one answer.',
	args: { token: v.string() },
	returns: receiptLinksByTokenResult,
	handler: async (ctx, { token }): Promise<Infer<typeof receiptLinksByTokenResult>> => {
		// eslint-disable-next-line convex-queries/no-clock -- secret receipt link expiry
		const link = await readReceiptLink(ctx, token, Date.now());
		if (link && !link.orderId) {
			const paper = await linkedPaper(ctx, link);
			return paper ? guestSummary(ctx, paper) : UNAVAILABLE;
		}
		// Read only after the link is accepted, so a wrong link learns nothing about any order.
		const order = link?.orderId ? await ctx.db.get(link.orderId) : null;
		if (!order || (order.status !== 'paid' && order.status !== 'void') || order.receiptNumber === undefined) return UNAVAILABLE;
		const [lines, { businessName }] = await Promise.all([orderLines(ctx, order._id), getEffectiveSettings(ctx)]);
		const totals = receiptTotals(order, lines);
		// A void receipt never had refunds (a void refuses them).
		const refunds = order.status === 'paid' ? await receiptRefunds(ctx, order, lines, totals.total) : { refunded: 0, full: false, replacementVoucher: false };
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
			replacementVoucher: refunds.replacementVoucher,
		};
	}
});

const paperByTokenResult = v.union(v.object({ state: v.literal('unavailable') }), guestPaperContent);
/** Public: the whole paper of a link, asked for once the guest taps "Show". A display's link has no paper and gets the one answer. */
export const paperByToken = publicQuery({
	reason: 'Secret receipt link: after the guest\'s tap, a hashed, expiring link opens the one paper it was made for; every link that does not work gets one answer.',
	args: { token: v.string() },
	returns: paperByTokenResult,
	handler: async (ctx, { token }): Promise<Infer<typeof paperByTokenResult>> => {
		// eslint-disable-next-line convex-queries/no-clock -- secret receipt link expiry
		const paper = await linkedPaper(ctx, await readReceiptLink(ctx, token, Date.now()));
		return paper ? guestContent(ctx, paper) : UNAVAILABLE;
	}
});

/**
 * Public: the guest's phone opened the receipt, so the display can show "On your phone". Idempotent:
 * the first open is kept. A link that does not work changes nothing and gets the same answer. No rate
 * limit: the secret can't be guessed, byToken answers the same links unlimited, and the page calls this
 * only after a working receipt has loaded.
 */
export const markOpened = publicMutation({
	reason: 'Secret receipt link: records the first open of a hashed, expiring link; idempotent, and a link that does not work changes nothing.',
	args: { token: v.string() },
	returns: receiptLinksMarkOpenedResult,
	handler: async (ctx, { token }): Promise<null> => {
		const now = Date.now();
		const link = await readReceiptLink(ctx, token, now);
		if (link && link.openedAt === undefined) await ctx.db.patch(link._id, { openedAt: now });
		return null;
	}
});

/** Deletes expired `receiptLinks` rows (already refused like any wrong link), in chained batches. Scheduled nightly. */
export const purgeExpired = internalMutation({
	args: {},
	returns: v.object({ deleted: v.number() }),
	handler: async (ctx): Promise<{ deleted: number }> => {
		const expired = await ctx.db.query('receiptLinks').withIndex('by_expiresAt', (q) => q.lte('expiresAt', Date.now())).take(PURGE_BATCH);
		for (const link of expired) await ctx.db.delete(link._id);
		if (expired.length === PURGE_BATCH) await ctx.scheduler.runAfter(0, internal.pos.receiptLinks.purgeExpired, {});
		return { deleted: expired.length };
	}
});
