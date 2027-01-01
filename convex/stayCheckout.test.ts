// @vitest-environment edge-runtime

import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { MAX_STAY_APPOINTMENTS } from './bookings/model';
import schema from './schema';


const modules = import.meta.glob('./**/*.ts');
const now = Date.parse('2026-11-14T03:00:00Z');
beforeEach(() => {
	vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => { vi.restoreAllMocks(); });

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
	const { propertyId, bookingId, serviceId, staffId } = await t.run(async (ctx) => {
		const propertyId = await ctx.db.insert('properties', {
			slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 4,
			bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
		});
		const bookingId = await ctx.db.insert('bookings', {
			propertyId, guestName: 'Guest', guestPhone: '0812345678', guestPhoneDigits: '0812345678', checkIn: '2026-11-01', checkOut: '2026-11-30',
			guests: 2, nights: 29, subtotal: 3000000, discountAmount: 0, total: 3000000, amountPaid: 1000000, amountRefunded: 0,
			currency: 'THB', paymentStatus: 'pending', confirmationCode: 'STAY', accessToken: 'test-only', status: 'confirmed', createdAt: now
		});
		const staffId = await ctx.db.insert('staff', {
			name: 'Nok', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: now, updatedAt: now
		});
		const serviceId = await ctx.db.insert('services', {
			slug: 'massage', name: 'Massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0,
			price: 120000, currency: 'THB', staffIds: [staffId], status: 'active', createdAt: now, updatedAt: now
		});
		return { propertyId, bookingId, serviceId, staffId };
	});
	const appointment = (patch: Partial<Doc<'appointments'>> = {}) => t.run((ctx) => ctx.db.insert('appointments', {
		serviceId, staffId, bookingId, amountPaid: 0, amountRefunded: 0, serviceNameSnapshot: 'Massage', staffNameSnapshot: 'Nok', start: now, end: now + 3600000, blockedUntil: now + 3600000,
		guestName: 'Guest', guestPhone: '0812345678', guestPhoneDigits: '0812345678', source: 'admin', status: 'booked', paymentStatus: 'unpaid',
		price: 120000, currency: 'THB', confirmationCode: 'SPA', accessToken: 'test-only', createdAt: now, ...patch
	}));
	const open = () => owner.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId });
	const read = () => owner.query(api.bookings.admin.stayAppointments, { bookingId });
	const order = (orderId: Id<'orders'>) => owner.query(api.pos.orders.getOrder, { orderId }).then((view) => view!);
	return { t, owner, propertyId, bookingId, appointment, open, read, order };
}

describe('stay checkout', () => {
	it('refuses the stay while a guest bank transfer check holds it (W1a)', async () => {
		const { t, bookingId, open } = await setup();
		await t.run(async (ctx) => {
			const branchId = await seedTestBranch(ctx);
			const checkId = await ctx.db.insert('guestTransferChecks', {
				bookingId, branchId, attemptKey: '1', reference: 'STAY', amountMinor: 2000000, currency: 'THB', bookingRevision: 0,
				account: { version: 1, bankName: 'Bank', accountName: 'Resort', accountNumber: '1234567890' }, accountKey: '1234567890',
				subjectHash: 'test', state: 'submitted', createdAt: now, submittedAt: now, deadlineAt: now + 3600000, dueAt: now + 3600000,
			});
			await ctx.db.patch(bookingId, { activeTransferCheckId: checkId });
		});
		await expect(open()).rejects.toThrow('A guest bank transfer is waiting for staff to check');
	});

	it('uses operations permission for the read and checkout permission for the write', async () => {
		const { t, owner, bookingId } = await setup();
		const outsider = t.withIdentity({ emailVerified: true, email: 'other@example.com', tokenIdentifier: 'other' });
		for (const client of [t, outsider]) {
			await expect(client.query(api.bookings.admin.stayAppointments, { bookingId })).rejects.toThrow();
			await expect(client.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId })).rejects.toThrow();
		}
		const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'cashier' });
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier@example.com', role: 'cashier', branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
		await cashier.mutation(api.auth.staffAccess.claimInvite, {});
		await expect(cashier.query(api.bookings.admin.stayAppointments, { bookingId })).rejects.toThrow('Not authorized');
		await expect(cashier.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId })).resolves.toMatchObject({ added: [] });
		const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'manager' });
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
		await manager.mutation(api.auth.staffAccess.claimInvite, {});
		await expect(manager.query(api.bookings.admin.stayAppointments, { bookingId })).resolves.toEqual({ appointments: [], spaDue: 0, complete: true });
	});

	it('attaches only unpaid chargeable appointments of this stay, with explicit skip reasons', async () => {
		const { owner, bookingId, appointment, open, read, order } = await setup();
		const booked = await appointment({ serviceNameSnapshot: 'Booked massage' });
		const completed = await appointment({ status: 'completed' });
		const arrived = await appointment({ status: 'arrived' });
		const inService = await appointment({ status: 'in_service' });
		const paid = await appointment({ paymentStatus: 'paid' });
		const refunded = await appointment({ paymentStatus: 'refunded' });
		const cancelled = await appointment({ status: 'cancelled' });
		const noShow = await appointment({ status: 'no_show' });
		const foreign = await appointment({ currency: 'USD' });
		const elsewhere = await appointment();
		const unrelated = await appointment({ bookingId: undefined });
		await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
		const { orderId: other } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Water', price: 10000 } });
		await owner.mutation(api.pos.commands.attach.attach, { orderId: other, appointmentId: elsewhere });
		const before = await read();
		expect(before.appointments.find((a) => a._id === booked)).toMatchObject({ serviceName: 'Booked massage', onOrder: null });
		expect(before.appointments.find((a) => a._id === completed)?.serviceName).toBe('Massage');
		expect(before.appointments.find((a) => a._id === elsewhere)?.onOrder).toMatchObject({ _id: other, title: 'Order #2' });
		expect(before.appointments.map((a) => a._id)).not.toContain(unrelated);
		const result = await open();
		expect(result.added).toEqual([booked, completed, arrived, inService]);
		for (const appointmentId of [paid, refunded, cancelled, noShow]) {
			expect(result.skipped).toContainEqual({ appointmentId, reason: 'This appointment has nothing left to pay' });
		}
		expect(result.skipped).toContainEqual({ appointmentId: foreign, reason: 'This appointment is priced in USD. Checkout takes THB only.' });
		expect(result.skipped).toContainEqual({ appointmentId: elsewhere, reason: 'This appointment is already on Order #2' });
		const view = await order(result.orderId);
		expect(view.lines.filter((l) => l.appointmentId).map((l) => l.appointmentId)).toEqual(result.added);
		expect(view.lines.filter((l) => l.bookingId === bookingId)).toHaveLength(1);
		expect(view.order.due).toBe(2480000);
		expect((await read()).appointments.find((a) => a._id === booked)?.onOrder?._id).toBe(result.orderId);
	});

	it('reuses the stay order and does not write again on a second call', async () => {
		const { t, owner, bookingId, appointment, open, order } = await setup();
		const appointmentId = await appointment();
		const existing = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
		const first = await open();
		expect(first).toEqual({ ...existing, added: [appointmentId], skipped: [] });
		const before = await order(first.orderId);
		const second = await open();
		expect(second).toEqual({ orderId: first.orderId, added: [], skipped: [{ appointmentId, reason: 'This appointment is already on this order' }] });
		expect(await order(first.orderId)).toEqual(before);
		expect(await t.run((ctx) => ctx.db.query('orders').take(2))).toHaveLength(1);
		// Source edits are still caught by the ordinary checkout revision and source guards.
		await t.run((ctx) => ctx.db.patch(appointmentId, { price: 150000, revision: 1 }));
		expect((await order(first.orderId)).lines.find((l) => l.appointmentId === appointmentId)?.sourceIssue?.kind).toBe('changed');
	});

	it('can attach spa on an already paid stay without recharging the stay', async () => {
		const { t, bookingId, appointment, open, order } = await setup();
		await t.run((ctx) => ctx.db.patch(bookingId, { paymentStatus: 'paid', amountPaid: 3000000 }));
		const appointmentId = await appointment();
		const first = await open();
		expect(first.added).toEqual([appointmentId]);
		expect((await order(first.orderId)).order.due).toBe(120000);
		expect((await open()).orderId).toBe(first.orderId);
	});

	it('reads by stay across long dates, returns at most 50 and detects overflow before writing', async () => {
		const { t, appointment, open, read } = await setup();
		for (let i = 0; i < MAX_STAY_APPOINTMENTS; i++) await appointment({ start: now + i * 86400000 });
		expect(await read()).toMatchObject({ complete: true });
		expect((await read()).appointments).toHaveLength(50);
		await appointment();
		const result = await read();
		expect(result.complete).toBe(false);
		expect(result.appointments).toHaveLength(50);
		await expect(open()).rejects.toThrow('more than 50 appointments');
		expect(await t.run((ctx) => ctx.db.query('orders').take(1))).toEqual([]);
	});

	it('preserves live checkout, currency and cancellation guards without partial writes', async () => {
		const { t, bookingId, appointment, open } = await setup();
		await appointment();
		for (const [patch, message] of [
			[{ stripeCheckoutExpiresAt: now + 60000 }, 'Online checkout is in progress'],
			[{ stripeCheckoutExpiresAt: undefined, currency: 'USD' }, 'THB only'],
			[{ currency: 'THB', status: 'cancelled' }, 'cancelled'],
		] as const) {
			await t.run((ctx) => ctx.db.patch(bookingId, patch));
			await expect(open()).rejects.toThrow(message);
			expect(await t.run((ctx) => ctx.db.query('orders').take(1))).toEqual([]);
			expect(await t.run((ctx) => ctx.db.query('orderLines').take(1))).toEqual([]);
		}
	});

	it('keeps the stay off the till while Stripe confirms a Thai QR payment, and frees it when that payment fails (W1a-2)', async () => {
		const { t, bookingId, open } = await setup();
		await t.run((ctx) => ctx.db.patch(bookingId, { stripeCheckoutSessionId: 'cs_qr', stripeCheckoutExpiresAt: now + 60000, checkoutAttempt: 1, stripeCheckoutMethod: 'promptpay' }));
		const event = (eventId: string, type: string) => ({ eventId, type, created: Math.floor(now / 1000) });
		await t.mutation(internal.bookings.payments.stripe.markCheckoutProcessing, { bookingId, sessionId: 'cs_qr', attempt: 1, event: event('evt_processing', 'checkout.session.completed') });
		// Hours after the session's own end the bank may still pay it, so the desk cannot take money twice.
		vi.spyOn(Date, 'now').mockReturnValue(now + 2 * 60 * 60_000);
		await expect(open()).rejects.toThrow('Online checkout is in progress');
		expect(await t.run((ctx) => ctx.db.query('orders').take(1))).toEqual([]);
		await t.mutation(internal.bookings.payments.stripe.failCheckout, { bookingId, sessionId: 'cs_qr', attempt: 1, event: event('evt_failed', 'checkout.session.async_payment_failed') });
		await expect(open()).resolves.toMatchObject({ added: [] });
	});

	it('rolls back every attachment if a later write exceeds the bill limit', async () => {
		const { t, appointment, open } = await setup();
		for (let i = 0; i < 11; i++) await appointment({ price: 100000000 });
		await expect(open()).rejects.toThrow('An order is at most');
		expect(await t.run((ctx) => ctx.db.query('orders').take(1))).toEqual([]);
		expect(await t.run((ctx) => ctx.db.query('orderLines').take(1))).toEqual([]);
	});

	it('returns the sheet balance as owed without adding per-booking reads', async () => {
		const { t, owner, bookingId } = await setup();
		for (const patch of [
			{ paymentStatus: 'pending' as const, amountPaid: 1000000, amountRefunded: 0 },
			{ paymentStatus: 'paid' as const, amountPaid: 3500000, amountRefunded: 0 },
			{ paymentStatus: 'paid' as const, amountPaid: 3000000, amountRefunded: 500000 },
			{ paymentStatus: 'refunded' as const, amountPaid: 3000000, amountRefunded: 3000000, providerRefundWaived: 3000000 },
		]) {
			await t.run((ctx) => ctx.db.patch(bookingId, patch));
			const detail = (await owner.query(api.bookings.admin.getForAdmin, { bookingId }))!;
			const list = await owner.query(api.bookings.admin.listForAdmin, { from: '2026-11-13', to: '2026-11-15' });
			expect(list.bookings.find((b) => b._id === bookingId)?.owed).toBe(detail.money.owed);
			expect(detail.owed).toBe(detail.money.owed);
		}
	});
});

describe('collecting from the customer’s visit page', () => {
	afterEach(() => { vi.unstubAllEnvs(); });
	async function named() {
		const base = await setup();
		vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
		const [guest, friend] = await base.t.run(async ctx => [
			await ctx.db.insert('customers', { name: 'Example Guest', createdBy: 'test', createdAt: 1, updatedAt: 1 }),
			await ctx.db.insert('customers', { name: 'Example Friend', createdBy: 'test', createdAt: 1, updatedAt: 1 }),
		]);
		await base.t.run(ctx => ctx.db.patch(base.bookingId, { customerId: guest }));
		const collect = (customerId = guest) => base.owner.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId: base.bookingId, customerId });
		const payer = async (orderId: Id<'orders'>) => (await base.t.run(ctx => ctx.db.get(orderId)))!.customerId;
		return { ...base, guest, friend, collect, payer };
	}

	it('puts the customer on the sale, once', async () => {
		const s = await named(), { orderId } = await s.collect();
		expect(await s.payer(orderId)).toBe(s.guest);
		expect((await s.collect()).orderId).toBe(orderId);
		expect(await s.payer(orderId)).toBe(s.guest);
	});

	it('never overwrites a customer somebody chose', async () => {
		const s = await named(), { orderId } = await s.open();
		await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: s.friend });
		await s.collect();
		expect(await s.payer(orderId)).toBe(s.friend);
	});

	it('leaves the old call unnamed, and takes no customer with the visit page off', async () => {
		const s = await named(), { orderId } = await s.open();
		expect(await s.payer(orderId)).toBeUndefined();
		vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
		await expect(s.collect()).rejects.toThrow('switched off');
		expect(await s.payer(orderId)).toBeUndefined();
	});

	it('opens nothing for someone who only reaches today’s customers, when this one has no visit today', async () => {
		const s = await named();
		await s.t.run(async ctx => ctx.db.insert('staffGrants', {
			email: 'desk@example.com', tokenIdentifier: 'desk', role: 'cashier', branchIds: [await seedTestBranch(ctx)], displayName: null,
			customerAccess: ['money', 'book'], createdAt: now, updatedAt: now, updatedByEmail: 'owner@example.com',
		}));
		const desk = s.t.withIdentity({ emailVerified: true, email: 'desk@example.com', tokenIdentifier: 'desk' });
		await expect(desk.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId: s.bookingId, customerId: s.friend })).rejects.toThrow();
		expect(await s.t.run(ctx => ctx.db.query('orders').collect())).toEqual([]);
		// The same person collects for the guest whose stay is on today.
		await desk.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId: s.bookingId, customerId: s.guest });
		expect(await s.t.run(ctx => ctx.db.query('orders').collect())).not.toEqual([]);
	});
});
