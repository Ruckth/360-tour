import { asTestOwner } from './testing/staff.test-support';
// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { resolveCommerceSettings } from './commerce/model';
import { termsOf } from './pos/private/paymentCommerce';
import { insertReceiptLink, RECEIPT_LINKS_PER_ORDER } from './pos/private/receiptLinkModel';
import { PAID_SHOWN_MS } from './shared/displayTypes';
import { randomSecret, sha256 } from './shared/displayTokens';
import { DAY_MS } from './shared/time';
import schema from './schema';
import { takePayment } from './testing/takePayment.test-support';

const modules = import.meta.glob('./**/*.ts');
const HERE = 'checkout-here-0001';
const UNAVAILABLE = { state: 'unavailable' };

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-11-01T03:00:00.000Z'));
	vi.stubEnv('GUEST_RECEIPT_LINKS_ENABLED', 'true');
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

/** A paired display showing the default till's order, and a checkout that sells, shows and settles. */
async function setup() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const { secret: pairSecret } = await admin.mutation(api.pos.displays.createPairLink, { clientId: HERE });
	const claimed = await t.mutation(api.pos.displays.claimLink, { secret: pairSecret });
	if (!claimed.ok) throw new Error('pairing failed');
	const display = claimed.token;
	const show = (orderId: Id<'orders'> | null) => admin.mutation(api.pos.displays.showOrder, { orderId, clientId: HERE });
	const view = async (orderId: Id<'orders'>) => (await admin.query(api.pos.orders.getOrder, { orderId }))!;
	const settle = async (orderId: Id<'orders'>) => {
		const { order, totals, customer } = await view(orderId);
		await takePayment(admin, {
			orderId, idempotencyKey: `attempt-${orderId}`, expectedDue: totals.due, expectedRevision: order.revision,
			...(customer && 'revision' in customer && typeof customer.revision === 'number' ? { expectedCustomerRevision: customer.revision } : {}),
			tenders: [{ method: 'cash', amount: totals.due }]
		});
	};
	/** An order of `items` (name, satang) shown on the display, paid in cash. */
	const sell = async (items: [string, number][] = [['Spa day', 250000], ['Juice', 12000]]) => {
		let orderId: Id<'orders'> | undefined;
		const lineIds: Id<'orderLines'>[] = [];
		for (const [name, price] of items) {
			const added = await admin.mutation(api.pos.commands.addItem.addItem, { ...(orderId ? { orderId } : {}), item: { kind: 'extra', name, price } });
			orderId = added.orderId;
			lineIds.push(added.lineId);
		}
		await show(orderId!);
		await settle(orderId!);
		return { orderId: orderId!, lineIds };
	};
	const issue = (token = display) => t.mutation(api.pos.receiptLinks.issueForDisplay, { token });
	const secretOf = async (token = display) => {
		const issued = await issue(token);
		if (!issued) throw new Error('no link issued');
		return issued.secret;
	};
	const receipt = (token: string) => t.query(api.pos.receiptLinks.byToken, { token });
	const open = (token: string) => t.mutation(api.pos.receiptLinks.markOpened, { token });
	const current = () => t.query(api.pos.displays.current, { token: display });
	const links = () => t.run((ctx) => ctx.db.query('receiptLinks').collect());
	return { t, admin, display, show, view, settle, sell, issue, secretOf, receipt, open, current, links };
}

describe('receipt links for the display', () => {
	it('are issued only for the paid order on this till, while its Paid screen shows, and stored only as a hash', async () => {
		const { t, admin, show, settle, issue, secretOf, receipt, links } = await setup();
		expect(await issue()).toBeNull();
		const { orderId } = await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Towel', price: 30000 } });
		await show(orderId);
		// Not before payment.
		expect(await issue()).toBeNull();
		await settle(orderId);

		const secret = await secretOf();
		expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const [link] = await links();
		expect(link).toMatchObject({ orderId, createdAt: Date.now(), expiresAt: Date.now() + 365 * DAY_MS });
		expect(link.secretHash).toBe(await sha256(`receipt-link:v1:${secret}`));
		expect(JSON.stringify(link)).not.toContain(secret);
		expect(await receipt(secret)).toMatchObject({ state: 'receipt', status: 'paid' });

		// Not once the Paid screen has given way to Welcome.
		vi.setSystemTime(Date.now() + PAID_SHOWN_MS);
		expect(await issue()).toBeNull();
		// Nor for an earlier paid order once the till shows the next one (here unpaid).
		vi.setSystemTime(Date.now() - 60_000);
		const next = await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Water', price: 5000 } });
		await show(next.orderId);
		expect(await issue()).toBeNull();
		await show(null);
		expect(await issue()).toBeNull();
		expect(await t.run((ctx) => ctx.db.query('receiptLinks').collect())).toHaveLength(1);
	});

	it('are not issued to a display on another till, or to an unknown, pending or revoked display', async () => {
		const { t, admin, display, sell, issue } = await setup();
		await sell();
		const other = randomSecret();
		await t.run(async (ctx) => {
			const tillId = await ctx.db.insert('tills', { key: 'payment' });
			await ctx.db.insert('displays', { tillId, name: 'Bar TV', tokenHash: await sha256(other), status: 'active', createdAt: Date.now(), pairedAt: Date.now() });
		});
		expect(await issue(other)).toBeNull();
		expect(await issue('nope')).toBeNull();
		const pending = await t.mutation(api.pos.displays.startPairing, {});
		expect(pending.status).toBe('pending');
		if (pending.status === 'pending') expect(await issue(pending.token)).toBeNull();
		// startPairing replaced nothing active: this display still gets its link, until it is disconnected.
		expect(await issue(display)).not.toBeNull();
		const [paired] = (await admin.query(api.pos.displays.listDisplays, { clientId: HERE })).displays;
		await admin.mutation(api.pos.displays.revoke, { displayId: paired._id });
		expect(await issue(display)).toBeNull();
	});

	it('stay off until GUEST_RECEIPT_LINKS_ENABLED is true: no new links and no QR offered, while issued links keep working', async () => {
		const { sell, secretOf, issue, receipt, open, current, links } = await setup();
		await sell();
		expect(await current()).toMatchObject({ state: 'paid', receiptOnPhone: true });
		const issued = await secretOf();
		for (const value of ['', 'false', '1', 'TRUE']) {
			vi.stubEnv('GUEST_RECEIPT_LINKS_ENABLED', value);
			expect(await issue(), value).toBeNull();
			expect(await current(), value).toMatchObject({ state: 'paid', receiptOnPhone: false });
		}
		expect(await links()).toHaveLength(1);
		// Already issued: still opens, and still tells the display.
		expect(await receipt(issued)).toMatchObject({ state: 'receipt', status: 'paid' });
		await open(issued);
		expect(await current()).toMatchObject({ state: 'paid', receiptOnPhone: false, receiptOpened: true });
		vi.stubEnv('GUEST_RECEIPT_LINKS_ENABLED', 'true');
		expect(await issue()).not.toBeNull();
	});

	it('issues a new link after a reload while older ones keep working, up to the per-order cap', async () => {
		const { sell, issue, secretOf, receipt, links } = await setup();
		await sell();
		const secrets: string[] = [];
		for (let i = 0; i < RECEIPT_LINKS_PER_ORDER; i++) secrets.push(await secretOf());
		expect(new Set(secrets).size).toBe(RECEIPT_LINKS_PER_ORDER);
		expect(await issue()).toBeNull();
		expect(await links()).toHaveLength(RECEIPT_LINKS_PER_ORDER);
		for (const secret of secrets) expect(await receipt(secret)).toMatchObject({ state: 'receipt' });
	});
});

describe('the guest receipt', () => {
	it('gives unknown, malformed and expired links the same answer', async () => {
		const { sell, secretOf, receipt } = await setup();
		await sell();
		const secret = await secretOf();
		expect(await receipt(randomSecret())).toEqual(UNAVAILABLE);
		for (const malformed of ['', 'short', `${secret}x`, secret.slice(1), 'x'.repeat(500), `${secret.slice(0, 42)}=`]) {
			expect(await receipt(malformed), malformed).toEqual(UNAVAILABLE);
		}
		vi.setSystemTime(Date.now() + 365 * DAY_MS - 1);
		expect(await receipt(secret)).toMatchObject({ state: 'receipt' });
		vi.setSystemTime(Date.now() + 1);
		expect(await receipt(secret)).toEqual(UNAVAILABLE);
	});

	it('shows only the whitelist: business, receipt number, date, the display rows, coupon, totals, VAT and status', async () => {
		const { admin, show, settle, secretOf, receipt } = await setup();
		const customerId = await admin.mutation(api.pos.customers.createCustomer, { name: 'Somchai Jaidee', phone: '+66 89 000 0000', email: 'somchai@example.com' });
		const { orderId, lineId } = await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Spa day', price: 250000 } });
		await admin.mutation(api.pos.commands.updateLine.updateLine, { lineId, discount: { type: 'amount', value: 50000 } });
		const juice = await admin.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Juice', price: 12000 } });
		await admin.mutation(api.pos.commands.overrideLinePrice.overrideLinePrice, { lineId: juice.lineId, price: 9950, note: 'Staff gave happy hour' });
		await admin.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
		await show(orderId);
		await settle(orderId);

		const view = await receipt(await secretOf());
		expect(view).toEqual({
			state: 'receipt', status: 'paid', businessName: 'Auralis Cove Retreat', receiptNumber: 1, paidAt: Date.now(), currency: 'THB',
			lines: [
				{ name: 'Spa day', detail: null, qty: 1, unitPrice: 250000, price: 250000, discount: 50000, couponDiscount: 0, total: 200000, deposit: 0 },
				{ name: 'Juice', detail: null, qty: 1, unitPrice: 12000, price: 9950, discount: 0, couponDiscount: 0, total: 9950, deposit: 0 }
			],
			coupon: null, total: 209950, vat: 13735, amountPaid: 209950, refunded: 0, replacementVoucher: false
		});
		const json = JSON.stringify(view);
		expect(json).not.toMatch(/Somchai|Jaidee|\+66|somchai@|cash|tender|method|happy hour|admin@example\.com|order\s*number/i);
		for (const id of [orderId, lineId, juice.lineId, customerId]) expect(json).not.toContain(id);
	});

	it('shows a refunded receipt as refunded, a partly refunded one as paid with what came back, and a void one as void', async () => {
		const { admin, sell, secretOf, receipt } = await setup();
		const refundArgs = (orderId: Id<'orders'>, lineId: Id<'orderLines'>, amount: number, key: string) =>
			({ orderId, lineId, amount, idempotencyKey: key, currency: 'THB', method: 'cash' as const, reason: 'Guest changed their mind' });

		const partly = await sell([['Towel', 30000], ['Juice', 12000]]);
		const partlySecret = await secretOf();
		await admin.mutation(api.pos.commands.refundLine.refundLine, refundArgs(partly.orderId, partly.lineIds[1], 12000, 'refund-juice'));
		expect(await receipt(partlySecret)).toMatchObject({ status: 'paid', total: 42000, refunded: 12000 });
		await admin.mutation(api.pos.commands.refundLine.refundLine, refundArgs(partly.orderId, partly.lineIds[0], 30000, 'refund-towel'));
		const refunded = await receipt(partlySecret);
		expect(refunded).toMatchObject({ status: 'refunded', total: 42000, refunded: 42000 });
		expect(JSON.stringify(refunded)).not.toMatch(/changed their mind|cash/i);

		const voided = await sell([['Massage', 180000]]);
		const voidSecret = await secretOf();
		await admin.mutation(api.pos.commands.voidOrder.voidOrder, { orderId: voided.orderId, reason: 'Wrong order' });
		const view = await receipt(voidSecret);
		expect(view).toMatchObject({ status: 'void', receiptNumber: 2, total: 180000, refunded: 0 });
		expect(JSON.stringify(view)).not.toContain('Wrong order');
	});

	it('says when a return was given back as a replacement gift voucher, as the staff receipt lists it', async () => {
		const { t, sell, secretOf, receipt } = await setup();
		const { orderId, lineIds } = await sell([['Towel', 30000]]);
		const secret = await secretOf();
		expect(await receipt(secret)).toMatchObject({ status: 'paid', refunded: 0, replacementVoucher: false });
		// A completed return of the whole receipt onto a gift slip, paying out no cash: a return sets
		// `returnedTotal` but adds only cash claims to it (returnModel.ts), so it stays 0. getOrder reads the same flag.
		await t.run(async (ctx) => {
			await ctx.db.patch(orderId, { returnedTotal: 0 });
			await ctx.db.patch(lineIds[0], { saleSnapshot: {
				label: 'Towel', settingsRevision: 0, terms: termsOf(resolveCommerceSettings(null)), paidShare: 30000, vatBase: 30000,
				tenderCells: [{ kind: 'external', amount: 30000 }], returnedUnits: 1, returnedAmount: 30000, chosenVariants: [], contents: [], goodwillDiscounts: [],
			} });
			await ctx.db.insert('orderReturns', {
				orderId, key: 'return-1', fingerprint: 'f', parts: [], effectsApplied: [], claims: [], voucherCredits: [], status: 'completed',
				operator: 'admin', tillId: 'till', operatorRevision: 1, reason: 'Wrong size', createdAt: Date.now(), completedAt: Date.now(), hasReplacementSlips: true,
			});
		});
		const view = await receipt(secret);
		expect(view).toMatchObject({ status: 'refunded', refunded: 30000, replacementVoucher: true });
		expect(JSON.stringify(view)).not.toMatch(/Wrong size|GV-/);
	});

	it('never mentions a replacement voucher for a return paid back in cash', async () => {
		const { t, sell, secretOf, receipt } = await setup();
		const { orderId, lineIds } = await sell([['Towel', 30000], ['Soap', 20000]]);
		const secret = await secretOf();
		await t.run(async (ctx) => {
			await ctx.db.patch(orderId, { returnedTotal: 30000 });
			await ctx.db.patch(lineIds[0], { saleSnapshot: {
				label: 'Towel', settingsRevision: 0, terms: termsOf(resolveCommerceSettings(null)), paidShare: 30000, vatBase: 30000,
				tenderCells: [{ kind: 'external', amount: 30000 }], returnedUnits: 1, returnedAmount: 30000, chosenVariants: [], contents: [], goodwillDiscounts: [],
			} });
			await ctx.db.insert('orderReturns', {
				orderId, key: 'return-1', fingerprint: 'f', parts: [], effectsApplied: [], claims: [], voucherCredits: [], status: 'completed',
				operator: 'admin', tillId: 'till', operatorRevision: 1, reason: 'Wrong size', createdAt: Date.now(), completedAt: Date.now(),
			});
		});
		expect(await receipt(secret)).toMatchObject({ status: 'paid', refunded: 30000, replacementVoucher: false });
	});
});

describe('opening a receipt', () => {
	it('tells the display once, keeping the first open, and changes nothing for a link that does not work', async () => {
		const { sell, secretOf, open, current, links } = await setup();
		await sell();
		const secret = await secretOf();
		expect(await current()).toMatchObject({ state: 'paid', receiptOpened: false });
		const openedAt = Date.now();
		expect(await open(secret)).toBeNull();
		expect(await current()).toMatchObject({ state: 'paid', receiptOpened: true });
		vi.setSystemTime(openedAt + 60_000);
		expect(await open(secret)).toBeNull();
		expect((await links())[0].openedAt).toBe(openedAt);
		expect(await open(randomSecret())).toBeNull();
		expect(await open('nope')).toBeNull();
		expect((await links()).map((link) => link.openedAt)).toEqual([openedAt]);
	});

	it('answers links that do not work the same every time, with no limit to trip', async () => {
		const { t, sell, secretOf, open, links } = await setup();
		await sell();
		const secret = await secretOf();
		for (let i = 0; i < 40; i++) expect(await open(randomSecret())).toBeNull();
		expect(await t.run((ctx) => ctx.db.query('rateLimits').collect())).toEqual([]);
		expect(await open(secret)).toBeNull();
		expect((await links())[0].openedAt).toBe(Date.now());
	});

	it('leaves an expired link unopened', async () => {
		const { sell, secretOf, open, current, links } = await setup();
		await sell();
		const secret = await secretOf();
		vi.setSystemTime(Date.now() + 365 * DAY_MS);
		expect(await open(secret)).toBeNull();
		expect((await links())[0].openedAt).toBeUndefined();
		expect(await current()).not.toMatchObject({ receiptOpened: true });
	});
});

describe('purging receipt links', () => {
	it('deletes only expired links, nightly, in batches that chain', async () => {
		const { t, sell, secretOf, links } = await setup();
		await sell();
		const kept = await secretOf();
		const [link] = await links();
		await t.run(async (ctx) => {
			for (let i = 0; i < 205; i++) {
				await ctx.db.insert('receiptLinks', { orderId: link.orderId, secretHash: await sha256(`old-${i}`), createdAt: 0, expiresAt: Date.now() - 1 - i });
			}
		});
		expect(await t.mutation(internal.pos.receiptLinks.purgeExpired, {})).toEqual({ deleted: 200 });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect((await links()).map((row) => row._id)).toEqual([link._id]);
		expect(await t.mutation(internal.pos.receiptLinks.purgeExpired, {})).toEqual({ deleted: 0 });
		// A link expires at the end of its year, and is purged then.
		vi.setSystemTime(link.expiresAt);
		expect(await t.mutation(internal.pos.receiptLinks.purgeExpired, {})).toEqual({ deleted: 1 });
		expect(kept).toBeTruthy();
	});

	it('a link to one paper opens no order receipt', async () => {
		const t = convexTest(schema, modules);
		const token = 'a'.repeat(43);
		const { receiptTokenHash } = await import('./pos/private/receiptLinkModel');
		const secretHash = await receiptTokenHash(token);
		await t.run((ctx) => ctx.db.insert('receiptLinks', { secretHash, createdAt: 1, expiresAt: Date.now() + 1000 }));
		expect(await t.query(api.pos.receiptLinks.byToken, { token })).toEqual({ state: 'unavailable' });
	});
});

it('a link names exactly one thing: an order, a printed receipt or a tax paper', async () => {
	const { t, sell } = await setup();
	const { orderId } = await sell();
	await t.run(async (ctx) => {
		const link = { secretHash: 'h', createdAt: 1, expiresAt: 2 };
		for (const bad of [link, { orderId, snapshotId: orderId as never, ...link }, { orderId, documentId: orderId as never, ...link }])
			await expect(async () => insertReceiptLink(ctx, bad)).rejects.toThrow('exactly one');
		await insertReceiptLink(ctx, { orderId, ...link });
		expect(await ctx.db.query('receiptLinks').take(5)).toHaveLength(1);
	});
});
