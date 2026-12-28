// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { addDays } from './shared/dates';
import { resortTodayIso } from './shared/time';
import { sendingOn } from './testing/appointments.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const today = () => resortTodayIso();
const day = (offset: number) => addDays(today(), offset);
const HOUR = 3_600_000;

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const identity = (name: string, email: string) => ({ tokenIdentifier: `https://clerk.test|${name}`, subject: name, issuer: 'https://clerk.test', email, emailVerified: true });

type StayFields = Partial<Pick<Doc<'bookings'>, 'status' | 'paymentStatus' | 'amountPaid' | 'stripeCheckoutExpiresAt' | 'checkIn' | 'checkOut' | 'stayStatus'>>;

async function setup() {
	const t = convexTest({ schema, modules });
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner', name: 'Mali' });
	await owner.run(ctx => seedTestBranch(ctx));
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'hill-villa', name: 'Hill Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const ids = await t.run(async ctx => ({
		serviceId: await ctx.db.insert('services', { slug: 'spa', name: 'Spa', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 250_000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 }),
		staffId: await ctx.db.insert('staff', { name: 'Nok', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 }),
	}));
	const customer = (name: string, email: string, extra: { mergedInto?: Id<'customers'> } = {}) => t.run(ctx => ctx.db.insert('customers', {
		name, email, emailNormalized: email, revision: 0, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, ...extra,
	}));
	const linked = async (name: string, email: string) => {
		const id = await customer(name, email);
		const guest = t.withIdentity(identity(name, email));
		expect(await guest.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'linked' });
		return { id, guest };
	};
	/** A stay; unpaid pending hold by default, with its nights booked in availability. */
	const stay = async (customerId: Id<'customers'>, fields: StayFields = {}) => {
		const checkIn = fields.checkIn ?? day(20), checkOut = fields.checkOut ?? day(22);
		const id = await t.run((ctx: MutationCtx) => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Guest', guestPhone: '0812345678', guestEmail: 'guest@example.com', guests: 2, nights: 2, subtotal: 400_000, discountAmount: 0, total: 400_000, currency: 'THB',
			paymentStatus: 'pending', status: 'pending', createdAt: 0, confirmationCode: `C-${checkIn}`, checkIn, checkOut,
			customerId, customerLink: { source: 'staff' as const, at: 1, by: 'owner@example.com' }, ...fields,
		}));
		await t.run(async ctx => {
			for (const date of [checkIn, addDays(checkIn, 1)]) await ctx.db.insert('availability', { propertyId, date, status: 'booked', source: 'direct', bookingId: id });
		});
		return id;
	};
	const service = (customerId: Id<'customers'>, fields: Partial<Doc<'appointments'>> = {}) => {
		const start = fields.start ?? Date.now() + 48 * HOUR;
		return t.run((ctx: MutationCtx) => insertFixture(ctx, 'appointments', {
			...ids, attendeeId: customerId, start, end: start + HOUR, blockedUntil: start + HOUR, guestName: 'Guest', guestPhone: '0800000000', source: 'admin', status: 'booked',
			paymentStatus: 'unpaid', amountPaid: 0, amountRefunded: 0, price: 250_000, currency: 'THB', confirmationCode: `APPT-${start}`, accessToken: 'test-only', createdAt: 1, ...fields,
		}));
	};
	const followUps = (customerId: Id<'customers'>) => t.run(ctx => ctx.db.query('followUps').withIndex('by_customerId_and_status', q => q.eq('customerId', customerId)).collect());
	return { t, owner, propertyId, customer, linked, stay, service, followUps };
}

const noDates = { preferredFrom: null, preferredTo: null };

describe('guest self-service cancel', () => {
	it.each(['auto', 'staff'] as const)('keeps a %s-linked cancelled hold in guest history, releases nights and accepts a retry', async source => {
		const { t, linked, stay } = await setup();
		const { guest, id: customerId } = await linked('Nicha', 'nicha@example.com');
		const id = await stay(customerId);
		await t.run(ctx => ctx.db.patch(id, {
			customerLink: { source, at: 1, by: 'system' }, guestName: 'Nicha', guestEmail: 'nicha@example.com', guestEmailNormalized: 'nicha@example.com',
		}));
		const key = `stay:${id}`;
		const actions = await guest.query(api.pos.guestBookingActions.bookingActions, { key });
		expect(actions).toMatchObject({ key, kind: 'stay', cancel: 'self', change: 'request', blocker: null, requests: { cancel: null, change: null } });
		expect(await guest.mutation(api.pos.guestBookingActions.cancelBooking, { key, expectedRevision: actions!.revision })).toEqual({ state: 'cancelled' });
		const after = await t.run(ctx => ctx.db.get(id));
		expect(after).toMatchObject({ status: 'cancelled', cancelledBy: 'guest-account:nicha@example.com' });
		expect(await t.run(ctx => ctx.db.query('availability').withIndex('by_bookingId', q => q.eq('bookingId', id)).collect())).toEqual([]);
		expect((await guest.query(api.pos.guestAccount.booking, { key }))?.row.status).toBe('cancelled');
		expect((await guest.query(api.pos.guestAccount.bookings, { today: today() }))?.past).toContainEqual(expect.objectContaining({ key, status: 'cancelled' }));
		// A second tab repeating the same cancel.
		expect(await guest.mutation(api.pos.guestBookingActions.cancelBooking, { key, expectedRevision: actions!.revision })).toEqual({ state: 'already_cancelled' });
		expect(await guest.query(api.pos.guestBookingActions.bookingActions, { key })).toMatchObject({ cancel: 'unavailable', change: 'unavailable', blocker: 'cancelled' });
	});

	it('keeps contact-only staff matches out of the guest account and its export', async () => {
		const { t, linked, stay, service } = await setup();
		const { guest, id: customerId } = await linked('Nicha', 'nicha@example.com');
		const id = await stay(customerId);
		const appointment = await service(customerId, { bookingId: id });
		const key = `stay:${id}`;
		await t.run(ctx => ctx.db.patch(id, {
			customerLink: { source: 'auto', at: 1, by: 'system' },
			guestName: 'Different guest', guestEmail: 'nicha@example.com', guestEmailNormalized: 'nicha@example.com',
		}));
		await t.run(ctx => ctx.db.insert('pointsEntries', {
			customerId, kind: 'earned', points: 10, at: Date.now(), businessDate: today(), bookingId: id, label: 'Sensitive villa',
		}));
		expect(await guest.query(api.pos.guestAccount.points, { paginationOpts: { cursor: null, numItems: 10 } }))
			.toMatchObject({ entries: [{ points: 10, label: 'Stay', bookingKey: null }] });
		expect(await guest.query(api.pos.guestPrivacy.exportPage, { part: 'points', owner: 0, cursor: null }))
			.toMatchObject({ points: [{ points: 10, label: 'Stay' }] });
		expect(await guest.query(api.pos.guestAccount.booking, { key })).toBeNull();
		expect(await guest.query(api.pos.guestBookingActions.bookingActions, { key })).toBeNull();
		await expect(guest.mutation(api.pos.guestBookingActions.cancelBooking, { key, expectedRevision: 0 })).rejects.toThrow('no longer in your account');
		expect(await guest.query(api.pos.guestAccount.booking, { key: `service:${appointment}` })).toMatchObject({ stayKey: null });
		expect(await guest.query(api.pos.guestAccount.bookingHistory, { kind: 'stay', paginationOpts: { cursor: null, numItems: 10 } })).toMatchObject({ page: [] });
		expect(await guest.query(api.pos.guestPrivacy.exportPage, { part: 'stays', owner: 0, cursor: null })).toMatchObject({ stays: [] });
		await guest.mutation(api.pos.guestAccount.updateName, { name: 'Different guest', expectedRevision: 0 });
		expect(await guest.query(api.pos.guestAccount.booking, { key })).toBeNull();
		await t.run(ctx => ctx.db.patch(id, { guestName: 'Nicha', guestEmail: 'other@example.com', guestEmailNormalized: 'other@example.com' }));
		expect(await guest.query(api.pos.guestAccount.booking, { key })).toBeNull();
		await t.run(ctx => ctx.db.patch(id, { customerLink: { source: 'staff', at: 1, by: 'system' } }));
		expect(await guest.query(api.pos.guestAccount.booking, { key })).toMatchObject({ row: { key } });
		const exported = await guest.query(api.pos.guestPrivacy.exportPage, { part: 'stays', owner: 0, cursor: null });
		expect(exported?.stays).toHaveLength(1);
		expect(JSON.stringify(exported)).not.toContain('other@example.com');
	});

	it('recognizes a new reservation under the guest’s updated profile name', async () => {
		const { t, linked, stay } = await setup();
		const { guest, id: customerId } = await linked('Nicha', 'nicha@example.com');
		await guest.mutation(api.pos.guestAccount.updateName, { name: 'Nicha Sutham', expectedRevision: 0 });
		const id = await stay(customerId);
		await t.run(ctx => ctx.db.patch(id, {
			customerLink: { source: 'auto', at: 1, by: 'system' }, guestName: 'Nicha Sutham',
			guestEmail: 'nicha@example.com', guestEmailNormalized: 'nicha@example.com', createdAt: Date.now() + 1000,
		}));
		expect(await guest.query(api.pos.guestAccount.booking, { key: `stay:${id}` })).toMatchObject({ row: { key: `stay:${id}` } });
	});

	it('keeps a verified stay from before an email replacement, without using the old email for new bookings', async () => {
		const { t, linked, stay } = await setup();
		const { guest, id: customerId } = await linked('Nicha', 'nicha@example.com');
		const older = await stay(customerId);
		const newer = await stay(customerId, { checkIn: day(27), checkOut: day(29) });
		await t.run(async ctx => {
			for (const id of [older, newer]) await ctx.db.patch(id, {
				customerLink: { source: 'auto', at: 1, by: 'system' }, guestName: 'Nicha', guestEmail: 'nicha@example.com', guestEmailNormalized: 'nicha@example.com',
				createdAt: id === older ? Date.now() - HOUR : Date.now() + HOUR,
			});
		});
		const { id: expectedChangeId } = await guest.mutation(api.pos.guestContacts.start, { kind: 'email' });
		const email = 'new-nicha@example.com';
		const changed = t.withIdentity(identity('Nicha', email));
		await changed.mutation(api.pos.guestContacts.confirm, { expectedChangeId, expectedTarget: email });
		expect(await changed.query(api.pos.guestAccount.booking, { key: `stay:${older}` })).toMatchObject({ row: { key: `stay:${older}` } });
		expect(await changed.query(api.pos.guestAccount.booking, { key: `stay:${newer}` })).toBeNull();
	});

	it('shows a lapsed online hold as ended while the expiry worker is still pending', async () => {
		const { linked, stay } = await setup();
		const { guest, id: customerId } = await linked('Nicha', 'nicha@example.com');
		const id = await stay(customerId);
		const key = `stay:${id}`;
		expect(await guest.query(api.pos.guestAccount.booking, { key })).toMatchObject({ row: { key, status: 'ended' } });
		expect(await guest.query(api.pos.guestAccount.bookings, { today: today() })).toMatchObject({ current: [], past: [{ key, status: 'ended' }] });
	});

	it('cancels an unpaid future service and frees nothing else', async () => {
		const { t, linked, service } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const id = await service(customerId);
		const key = `service:${id}`;
		const actions = await guest.query(api.pos.guestBookingActions.bookingActions, { key });
		expect(actions).toMatchObject({ cancel: 'self', change: 'request' });
		const told = await sendingOn(t);
		await guest.mutation(api.pos.guestBookingActions.cancelBooking, { key, expectedRevision: actions!.revision });
		expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ status: 'cancelled', cancelledBy: 'guest-account:nicha@example.com', paymentStatus: 'unpaid' });
		expect(await told()).toEqual([expect.stringMatching(/^dropped due /)]);
	});

	it('routes money, confirmation, benefits, linked services and started bookings to the resort', async () => {
		const { linked, stay, service } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const check = async (key: string, expected: object) => expect(await guest.query(api.pos.guestBookingActions.bookingActions, { key })).toMatchObject(expected);
		await check(`stay:${await stay(customerId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: 400_000, checkIn: day(30), checkOut: day(32) })}`, { cancel: 'request', change: 'request', blocker: 'money' });
		await check(`stay:${await stay(customerId, { status: 'confirmed', checkIn: day(40), checkOut: day(42) })}`, { cancel: 'request', blocker: 'confirmed' });
		await check(`stay:${await stay(customerId, { stripeCheckoutExpiresAt: Date.now() + 10 * 60_000, checkIn: day(50), checkOut: day(52) })}`, { cancel: 'wait', change: 'request', blocker: 'payment_open' });
		await check(`stay:${await stay(customerId, { status: 'confirmed', paymentStatus: 'paid', stayStatus: 'checked_in', checkIn: day(-1), checkOut: day(1) })}`, { cancel: 'unavailable', change: 'request', blocker: 'started' });
		await check(`stay:${await stay(customerId, { status: 'confirmed', paymentStatus: 'paid', checkIn: day(-5), checkOut: day(-3) })}`, { cancel: 'unavailable', change: 'unavailable', blocker: 'finished' });
		const withService = await stay(customerId, { checkIn: day(60), checkOut: day(62) });
		await service(customerId, { bookingId: withService });
		await check(`stay:${withService}`, { cancel: 'request', blocker: 'linked_services' });
		await check(`service:${await service(customerId, { amountPaid: 100_000, start: Date.now() + 72 * HOUR })}`, { cancel: 'request', blocker: 'money' });
		await check(`service:${await service(customerId, { start: Date.now() - HOUR })}`, { cancel: 'unavailable', change: 'unavailable', blocker: 'started' });
	});

	it('refuses a cancel the guest is not allowed to make, and leaves the booking as it was', async () => {
		const { t, linked, stay } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const id = await stay(customerId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: 400_000 });
		const actions = await guest.query(api.pos.guestBookingActions.bookingActions, { key: `stay:${id}` });
		await expect(guest.mutation(api.pos.guestBookingActions.cancelBooking, { key: `stay:${id}`, expectedRevision: actions!.revision })).rejects.toThrow(/request instead/);
		expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
	});
});

describe('guest bank transfer (W1a)', () => {
	it('makes a guest wait while a bank transfer check holds the stay, and leaves it as it was', async () => {
		const { t, linked, stay } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const id = await stay(customerId);
		await t.run(async ctx => {
			const branchId = await seedTestBranch(ctx);
			const checkId = await ctx.db.insert('guestTransferChecks', {
				bookingId: id, branchId, attemptKey: '1', reference: 'T-ABCDEF', amountMinor: 400_000, currency: 'THB', bookingRevision: 0,
				account: { version: 1, bankName: 'Bank', accountName: 'Resort', accountNumber: '1234567890' }, accountKey: '1234567890',
				subjectHash: 'test', state: 'submitted', createdAt: Date.now(), submittedAt: Date.now(), deadlineAt: Date.now() + HOUR, dueAt: Date.now() + HOUR,
			});
			await ctx.db.patch(id, { activeTransferCheckId: checkId });
		});
		const key = `stay:${id}`;
		const actions = await guest.query(api.pos.guestBookingActions.bookingActions, { key });
		expect(actions).toMatchObject({ cancel: 'wait', blocker: 'payment_open' });
		await expect(guest.mutation(api.pos.guestBookingActions.cancelBooking, { key, expectedRevision: actions!.revision })).rejects.toThrow();
		expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ status: 'pending' });
	});
});

describe('stale and racing requests', () => {
	it('refuses a cancel against a revision the guest did not see (staff edit or payment)', async () => {
		const { t, linked, stay } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const id = await stay(customerId);
		const key = `stay:${id}`;
		const seen = (await guest.query(api.pos.guestBookingActions.bookingActions, { key }))!.revision;
		// A payment lands between opening the dialog and confirming.
		await t.run(async ctx => { await ctx.db.patch(id, { paymentStatus: 'paid', status: 'confirmed', amountPaid: 400_000, revision: seen + 1 }); });
		await expect(guest.mutation(api.pos.guestBookingActions.cancelBooking, { key, expectedRevision: seen })).rejects.toThrow(/changed since you opened it/);
		expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ status: 'confirmed' });
	});

	it('re-checks eligibility even when the revision did not move (a checkout opened)', async () => {
		const { t, linked, stay } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const id = await stay(customerId);
		const seen = (await guest.query(api.pos.guestBookingActions.bookingActions, { key: `stay:${id}` }))!.revision;
		await t.run(async ctx => { await ctx.db.patch(id, { stripeCheckoutExpiresAt: Date.now() + 10 * 60_000 }); });
		await expect(guest.mutation(api.pos.guestBookingActions.cancelBooking, { key: `stay:${id}`, expectedRevision: seen })).rejects.toThrow(/request instead/);
		expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ status: 'pending' });
	});

	it('keeps one open request per booking and kind, even when sent twice', async () => {
		const { linked, stay, followUps } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const key = `stay:${await stay(customerId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: 400_000 })}`;
		const args = { key, kind: 'cancel' as const, message: 'Flight cancelled', ...noDates };
		const [first, second] = await Promise.all([
			guest.mutation(api.pos.guestBookingActions.requestBookingChange, args),
			guest.mutation(api.pos.guestBookingActions.requestBookingChange, args),
		]);
		expect([first.state, second.state].sort()).toEqual(['already_requested', 'requested']);
		expect(await followUps(customerId)).toHaveLength(1);
	});
});

describe('ownership', () => {
	it('answers someone else’s booking exactly like a missing one and never changes it', async () => {
		const { t, linked, stay, service, customer, followUps } = await setup();
		await linked('Nicha', 'nicha@example.com');
		const { guest: other } = await linked('Ploy', 'ploy@example.com');
		const victim = (await t.run(ctx => ctx.db.query('customers').collect())).find(row => row.email === 'nicha@example.com')!._id;
		const stayId = await stay(victim);
		const serviceId = await service(victim);
		for (const key of [`stay:${stayId}`, `service:${serviceId}`]) {
			expect(await other.query(api.pos.guestBookingActions.bookingActions, { key })).toBeNull();
			await expect(other.mutation(api.pos.guestBookingActions.cancelBooking, { key, expectedRevision: 0 })).rejects.toThrow('This booking is no longer in your account.');
			await expect(other.mutation(api.pos.guestBookingActions.requestBookingChange, { key, kind: 'cancel', message: '', ...noDates })).rejects.toThrow('This booking is no longer in your account.');
		}
		for (const key of ['stay:nope', `service:${stayId}`, `stay:${stayId}:x`, 'bill:0']) {
			expect(await other.query(api.pos.guestBookingActions.bookingActions, { key })).toBeNull();
		}
		expect(await t.run(ctx => ctx.db.get(stayId))).toMatchObject({ status: 'pending' });
		expect(await t.run(ctx => ctx.db.get(serviceId))).toMatchObject({ status: 'booked' });
		expect(await followUps(victim)).toEqual([]);
		// An unlinked guest (no matching record) and a signed-out caller get nothing.
		await customer('Dup A', 'shared@example.com');
		await customer('Dup B', 'shared@example.com');
		const ambiguous = t.withIdentity(identity('shared', 'shared@example.com'));
		expect(await ambiguous.query(api.pos.guestBookingActions.bookingActions, { key: `stay:${stayId}` })).toBeNull();
		await expect(ambiguous.mutation(api.pos.guestBookingActions.cancelBooking, { key: `stay:${stayId}`, expectedRevision: 0 })).rejects.toThrow('Connect your guest account first.');
		await expect(t.query(api.pos.guestBookingActions.bookingActions, { key: `stay:${stayId}` })).rejects.toThrow('Not authenticated');
	});

	it('acts on bookings recorded on a record merged into the guest’s', async () => {
		const { t, linked, stay, customer } = await setup();
		const { id: kept, guest } = await linked('Nicha', 'nicha@example.com');
		const merged = await customer('Nicha (old)', 'old@example.com', { mergedInto: kept });
		const id = await stay(merged);
		const actions = await guest.query(api.pos.guestBookingActions.bookingActions, { key: `stay:${id}` });
		expect(actions).toMatchObject({ cancel: 'self' });
		await guest.mutation(api.pos.guestBookingActions.cancelBooking, { key: `stay:${id}`, expectedRevision: actions!.revision });
		expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ status: 'cancelled' });
	});
});

describe('resort-handled requests', () => {
	it('writes a follow-up due today that staff see in To chase, with the message in its history', async () => {
		const { t, owner, linked, stay, followUps } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const key = `stay:${await stay(customerId, { status: 'confirmed', paymentStatus: 'paid', amountPaid: 400_000 })}`;
		const result = await guest.mutation(api.pos.guestBookingActions.requestBookingChange, {
			key, kind: 'change', message: 'Could we arrive  a week later?', preferredFrom: day(27), preferredTo: day(29),
		});
		expect(result.state).toBe('requested');
		const [task] = await followUps(customerId);
		expect(task).toMatchObject({ kind: 'manual', status: 'open', due: today(), createdBy: 'guest-account:nicha@example.com', sourceKey: `guest-request:change:${key}` });
		expect(task.title).toMatch(/^Guest asks to change dates: Hill Villa, .* \(C-.*\) → .*“Could we arrive a week later\?”$/);
		const history = await t.run(ctx => ctx.db.query('recordChanges').collect());
		expect(history.find(row => row.entityId === task._id)).toMatchObject({ entityType: 'customerFollowUp', kind: 'created', after: { request: 'change', booking: key, message: 'Could we arrive a week later?', preferredFrom: day(27), preferredTo: day(29), blocker: 'money' } });
		const card = await owner.query(api.pos.customerFollowUps.customerChase, { customerId, today: today() });
		expect(card?.items.some(item => item.kind === 'manual' && item.reason.startsWith('Guest asks to change dates'))).toBe(true);
		expect(await guest.query(api.pos.guestBookingActions.bookingActions, { key })).toMatchObject({ requests: { change: { state: 'open' }, cancel: null } });
	});

	it('validates the request and refuses finished or cancelled bookings', async () => {
		const { linked, stay, service } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const key = `stay:${await stay(customerId)}`;
		const send = (args: Partial<{ kind: 'cancel' | 'change'; message: string; preferredFrom: string | null; preferredTo: string | null }>, target = key) =>
			guest.mutation(api.pos.guestBookingActions.requestBookingChange, { key: target, kind: 'change', message: '', ...noDates, ...args });
		await expect(send({})).rejects.toThrow(/what you would like to change/);
		await expect(send({ message: 'x'.repeat(501) })).rejects.toThrow(/under 500/);
		await expect(send({ preferredFrom: day(5), preferredTo: day(5) })).rejects.toThrow(/check-out after the check-in/);
		await expect(send({ preferredFrom: day(-1), preferredTo: day(2) })).rejects.toThrow(/today or a later date/);
		await expect(send({ preferredFrom: '2026-02-30', preferredTo: day(2) })).rejects.toThrow(/dates that exist/);
		await expect(send({ kind: 'cancel', preferredFrom: day(5), preferredTo: day(7) })).rejects.toThrow(/no new dates/);
		const serviceKey = `service:${await service(customerId)}`;
		await expect(send({ preferredFrom: day(3), preferredTo: day(4) }, serviceKey)).rejects.toThrow(/one date/);
		expect((await send({ preferredFrom: day(3) }, serviceKey)).state).toBe('requested');
		const past = `stay:${await stay(customerId, { status: 'confirmed', paymentStatus: 'paid', checkIn: day(-5), checkOut: day(-3) })}`;
		await expect(send({ kind: 'cancel' }, past)).rejects.toThrow(/has finished/);
	});

	it('closes open requests when the guest then cancels themselves', async () => {
		const { linked, stay, followUps } = await setup();
		const { id: customerId, guest } = await linked('Nicha', 'nicha@example.com');
		const key = `stay:${await stay(customerId)}`;
		await guest.mutation(api.pos.guestBookingActions.requestBookingChange, { key, kind: 'change', message: 'Different dates please', ...noDates });
		const actions = await guest.query(api.pos.guestBookingActions.bookingActions, { key });
		await guest.mutation(api.pos.guestBookingActions.cancelBooking, { key, expectedRevision: actions!.revision });
		expect(await followUps(customerId)).toMatchObject([{ status: 'done', doneBy: 'system' }]);
	});
});
