// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { FunctionArgs, FunctionReturnType, WithoutSystemFields } from 'convex/server';
import type { QueryCtx } from './_generated/server';
import { listSchedule } from './services/admin';
import { createAppointmentRecord, localDateTimeUtc, validateService } from './services/model';
import { addDays } from './shared/dates';
import { DAY_MS } from './shared/time';
import { MAX_TIME_OFF_DAYS } from './shared/timeOff';
import schema from './schema';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./bookings/payments/config', async original => ({ ...await original<typeof import('./bookings/payments/config')>(), cardOfferedTo: async () => true }));

const modules = import.meta.glob('./**/*.ts');
const date = '2026-09-25';
const at = (time: string) => localDateTimeUtc(date, time);
const maxTimeOff = MAX_TIME_OFF_DAYS * DAY_MS;
const weekdays = [0, 1, 2, 3, 4, 5, 6];

async function setup() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const staffId = await admin.mutation(api.services.commands.createStaff.createStaff, {
		name: 'Mali', role: 'Therapist', color: '#abc',
		workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '18:00' })),
		breaks: weekdays.map((weekday) => ({ weekday, start: '12:00', end: '13:00', label: 'Lunch' }))
	});
	const serviceId = await admin.mutation(api.services.commands.createService.createService, {
		slug: 'thai-massage', name: 'Thai massage', description: 'Massage', category: 'Wellness',
		durationMin: 60, bufferMin: 15, price: 200000, currency: 'THB', staffIds: [staffId]
	});
	const booking = { serviceId, staffId, guestName: 'Guest', guestPhone: '+66000000000' };
	const appointment = async (id: Id<'appointments'>) => (await t.run((ctx) => ctx.db.get(id)))!;
	const revision = async (id: Id<'appointments'>) => (await appointment(id)).revision ?? 0;
	return { t, admin, staffId, serviceId, booking, appointment, revision };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); });

const durationOptions = [{ durationMin: 60, price: 80000 }, { durationMin: 90, price: 110000 }, { durationMin: 120, price: 140000 }];

it('blocks desk deposits while an online request is in flight and after a hold expires', async () => {
	const { t, admin, serviceId, booking, appointment, revision } = await setup();
	const rangedPrice = { minimum: 90000, maximum: 120000, deposit: 30000, conditions: 'Oil selection' };
	await admin.mutation(api.services.commands.updateService.updateService, {
		serviceId, options: [{ durationMin: 60, price: 90000, rangedPrice }], defaultDurationMin: 60,
	});
	const create = api.services.commands.createAppointment.createAppointment;
	const first = await admin.mutation(create, { ...booking, start: at('09:00') });
	const second = await admin.mutation(create, { ...booking, start: at('13:00') });
	const deskDeposit = async (appointmentId: Id<'appointments'>) => {
		const row = await appointment(appointmentId);
		return admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
			appointmentId, expectedRevision: await revision(appointmentId), offerVersion: row.rangeOffer!.version,
			locale: 'th', method: 'cash', idempotencyKey: `desk-deposit-${appointmentId}`,
		});
	};
	const row = await appointment(first.appointmentId);
	await t.mutation(internal.services.payments.stripe.beginCheckout, {
		appointmentId: row._id, accessToken: row.accessToken!, siteUrl: 'https://example.com',
		rangeReview: { version: row.rangeOffer!.version, locale: 'th' },
	});
	await expect(deskDeposit(row._id)).rejects.toThrow('Online checkout is in progress');
	vi.setSystemTime((await appointment(second.appointmentId)).holdExpiresAt! + 1);
	await expect(deskDeposit(second.appointmentId)).rejects.toThrow('hold expired');
	expect(await t.run(ctx => ctx.db.query('appointmentPayments').collect())).toHaveLength(0);
});

it('reverses only the mistaken ranged desk tender and reopens a deposit hold when no funds remain', async () => {
	const { admin, serviceId, booking, appointment, revision } = await setup();
	const rangedPrice = { minimum: 90000, maximum: 120000, deposit: 30000, conditions: 'Oil selection' };
	await admin.mutation(api.services.commands.updateService.updateService, {
		serviceId, options: [{ durationMin: 60, price: 90000, rangedPrice }], defaultDurationMin: 60,
	});
	const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
	const offerVersion = (await appointment(appointmentId)).rangeOffer!.version;
	const deposit = await admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
		appointmentId, expectedRevision: await revision(appointmentId), offerVersion, locale: 'th', method: 'cash', idempotencyKey: 'desk-cash-deposit',
	});
	await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		appointmentId, expectedRevision: await revision(appointmentId), offerVersion, price: 120000, condition: 'Premium oil',
	});
	const pay = api.services.commands.markAppointmentPaid.markAppointmentPaid;
	const paymentArgs = { appointmentId, expectedRevision: await revision(appointmentId), method: 'cash' as const };
	await expect(admin.mutation(pay, { ...paymentArgs, idempotencyKey: 'desk-cash-deposit' })).rejects.toThrow('attempt key');
	const balance = await admin.mutation(pay, { ...paymentArgs, idempotencyKey: 'desk-cash-balance' });
	const reverse = async (paymentId: Id<'appointmentPayments'>) => admin.mutation(api.services.commands.correctAppointmentPaymentEntry.correctAppointmentPaymentEntry, {
		appointmentId, paymentId, expectedRevision: await revision(appointmentId), idempotencyKey: `reverse-${paymentId}`,
		action: 'cancel', reason: 'Tender recorded in error',
	});
	await expect(reverse(deposit.paymentId)).rejects.toThrow('Other payments');
	await reverse(balance.paymentId);
	expect(await appointment(appointmentId)).toMatchObject({ amountPaid: 30000, price: 120000, paymentStatus: 'unpaid', rangeFinal: { price: 120000 } });
	await reverse(deposit.paymentId);
	const reopened = await appointment(appointmentId);
	expect(reopened).toMatchObject({ amountPaid: 0, price: 90000, paymentStatus: 'unpaid' });
	expect(reopened.rangeReview).toBeUndefined();
	expect(reopened.rangeFinal).toBeUndefined();
	expect(reopened.holdExpiresAt).toBeGreaterThan(Date.now());
});

describe('service duration options', () => {
	it.each([
		{ options: [], message: 'distinct' },
		{ options: Array.from({ length: 7 }, (_, i) => ({ durationMin: (i + 1) * 15, price: 0 })), message: 'distinct' },
		{ options: [durationOptions[0], durationOptions[0]], message: 'distinct' },
		{ options: [{ durationMin: 80, price: 1 }], message: 'multiple of 15' },
		{ options: [{ durationMin: 0, price: 1 }], message: 'positive' },
		{ options: [durationOptions[0], { durationMin: 1440, price: 1 }], message: '24 hours' },
		{ options: [{ durationMin: 60, price: -1 }], message: 'satang' },
		{ options: [{ durationMin: 60, price: 8.5 }], message: 'satang' },
		{ options: [{ durationMin: 60, price: Number.MAX_SAFE_INTEGER + 1 }], message: 'satang' },
		{ options: [durationOptions[1]], message: 'default duration' },
	])('validates option sets ($message)', ({ options, message }) => {
		expect(() => validateService({ options, defaultDurationMin: 60, bufferMin: 15 })).toThrow(message);
	});

	it('sorts options, mirrors the chosen default and audits both catalogue edit paths', async () => {
		const { t, admin, staffId } = await setup();
		const serviceId = await admin.mutation(api.services.commands.createService.createService, {
			slug: 'massage-options', name: 'Massage', description: '', category: 'Wellness',
			options: [...durationOptions].reverse(), defaultDurationMin: 90, bufferMin: 15, currency: 'THB', staffIds: [staffId],
		});
		const service = () => t.run(ctx => ctx.db.get(serviceId));
		expect(await service()).toMatchObject({ durationMin: 90, price: 110000, options: durationOptions });
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, defaultDurationMin: 120, expectedRevision: 0 });
		await expect(admin.mutation(api.services.commands.updateService.updateService, { serviceId, defaultDurationMin: 60, expectedRevision: 0 }))
			.rejects.toThrow('STALE_ADJUSTMENT_REVISION');
		const adjusted = await admin.mutation(api.pos.commands.adjust.adjust, {
			target: { targetType: 'service', targetId: serviceId }, kind: 'editCatalogue',
			input: { price: 145000 }, expectedRevision: 1, clientKey: 'edit-default-price',
		});
		if (adjusted.status !== 'applied') throw new Error('Expected an authorized catalogue edit');
		const changed = [...durationOptions.slice(0, 2), { durationMin: 120, price: 145000 }];
		expect(await service()).toMatchObject({ durationMin: 120, price: 145000, options: changed, revision: 2 });
		expect(await t.run(ctx => ctx.db.get(adjusted.adjustmentId))).toMatchObject({ before: { options: durationOptions }, after: { options: changed } });
		expect(await t.run(ctx => ctx.db.query('recordChanges')
			.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'service').eq('entityId', serviceId)).take(5)))
			.toEqual(expect.arrayContaining([expect.objectContaining({ after: expect.objectContaining({ options: changed }) })]));
		const update = api.services.commands.updateService.updateService;
		await admin.mutation(update, { serviceId, price: 150000 });
		expect(await service()).toMatchObject({ durationMin: 120, price: 150000, options: [...durationOptions.slice(0, 2), { durationMin: 120, price: 150000 }] });
		await expect(admin.mutation(update, { serviceId, durationMin: 60 })).rejects.toThrow('distinct service durations');
		await admin.mutation(update, { serviceId, durationMin: 45 });
		expect((await admin.query(api.services.admin.listServices, {})).find(row => row._id === serviceId))
			.toMatchObject({ durationMin: 45, price: 150000, options: [{ durationMin: 45, price: 150000 }, ...durationOptions.slice(0, 2)] });
		await admin.mutation(update, { serviceId, options: [durationOptions[0]], defaultDurationMin: 60 });
		expect(await service()).toMatchObject({ ...durationOptions[0], options: [durationOptions[0]] });
	});

	it('uses the chosen duration to date the cost schedule of completed work', async () => {
		const { t, admin, serviceId, booking, appointment } = await setup();
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, options: durationOptions, defaultDurationMin: 60 });
		const costScheduleId = await t.run(ctx => ctx.db.insert('serviceCostSchedules', {
			serviceId, from: '2026-09-26', staff: 1000, materials: 0, tools: 0, actor: 'admin@example.com', recordedAt: Date.now(),
		}));
		vi.setSystemTime(new Date('2026-09-27T00:00:00.000Z'));
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, {
			...booking, durationMin: 90, start: at('22:45'),
		});
		expect(await appointment(appointmentId)).toMatchObject({
			status: 'completed', end: localDateTimeUtc('2026-09-26', '00:15'), costScheduleId,
		});
	});

	it('requires a fresh price review before creating an appointment for the chosen duration', async () => {
		const { t, admin, serviceId, booking, appointment } = await setup();
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, options: durationOptions, defaultDurationMin: 60 });
		const create = api.services.commands.createAppointment.createAppointment;
		const args = { ...booking, durationMin: 90, start: at('09:00') };
		await expect(admin.mutation(create, { ...args, expectedPrice: 80000 })).rejects.toThrow(/SERVICE_PRICE_CHANGED.*The price changed to ฿1,100\. Review and try again\./);
		expect(await t.run(ctx => ctx.db.query('appointments').take(1))).toEqual([]);
		const { appointmentId } = await admin.mutation(create, { ...args, expectedPrice: 110000 });
		expect(await appointment(appointmentId)).toMatchObject({ end: at('10:30'), price: 110000 });
	});

	it('uses the chosen option for availability, appointment terms and upcoming usage', async () => {
		const { t, admin, serviceId, staffId, booking, appointment } = await setup();
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, options: durationOptions, defaultDurationMin: 60 });
		const slotArgs = { serviceId, staffId, date };
		const starts = async (durationMin?: number) => (await admin.query(api.services.admin.findOpenSlots, { ...slotArgs, durationMin })).map(slot => slot.start);
		expect(await starts()).toContain(at('10:45'));
		expect(await starts(90)).not.toContain(at('10:45'));
		await expect(starts(45)).resolves.toEqual([]);
		await expect(admin.query(api.services.admin.previewAppointmentTime, { serviceId, staffId, durationMin: 45, start: at('10:45') }))
			.resolves.toEqual({ warnings: [], needsReason: false, problem: 'This duration is no longer offered. Choose another length.' });
		await expect(admin.query(api.services.admin.previewAppointmentTime, { serviceId, staffId, durationMin: 90, start: at('10:45') }))
			.resolves.toMatchObject({ problem: expect.stringContaining('full service and turnaround') });
		const create = (time: string, durationMin?: number) =>
			admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, durationMin, start: at(time) });
		const long = await create('09:00', 90);
		expect(await appointment(long.appointmentId)).toMatchObject({ end: at('10:30'), blockedUntil: at('10:45'), price: 110000 });
		const standard = await create('13:00');
		expect(await appointment(standard.appointmentId)).toMatchObject({ end: at('14:00'), blockedUntil: at('14:15'), price: 80000 });
		const arrived = await create('14:30', 90);
		const cancelled = await create('16:30');
		await t.run(async ctx => {
			await ctx.db.patch(arrived.appointmentId, { status: 'arrived' });
			await ctx.db.patch(cancelled.appointmentId, { status: 'cancelled' });
		});
		const usage = () => admin.query(api.services.admin.upcomingOptionUsage, { serviceId });
		expect(await usage()).toEqual([{ durationMin: 60, count: 1 }, { durationMin: 90, count: 2 }]);
		vi.setSystemTime(at('11:00'));
		expect(await usage()).toEqual([{ durationMin: 60, count: 1 }, { durationMin: 90, count: 1 }]);
		await expect(t.query(api.services.admin.upcomingOptionUsage, { serviceId })).rejects.toThrow('Not authenticated');
	});

	it('checks the reviewed terms when changing only the duration of an appointment', async () => {
		const { admin, serviceId, booking, appointment } = await setup();
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, options: durationOptions, defaultDurationMin: 60 });
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		const change = { appointmentId, expectedRevision: 0, serviceId, durationMin: 90, guestName: booking.guestName, guestPhone: booking.guestPhone };
		const expectedService = { ...durationOptions[1], bufferMin: 15, currency: 'THB' };
		const update = api.services.commands.updateAppointmentDetails.updateAppointmentDetails;
		await expect(admin.mutation(update, { ...change, expectedService: { ...expectedService, price: 80000 } }))
			.rejects.toThrow('changed since you reviewed');
		await admin.mutation(update, { ...change, expectedService });
		expect(await appointment(appointmentId)).toMatchObject({ serviceId, end: at('10:30'), blockedUntil: at('10:45'), price: 110000, revision: 1 });
	});
});

describe('admin services', () => {
	it.each([
		['', '', undefined],
		['  ', '  ', '  '],
		[' Ann ', '', undefined],
		['', ' +66111 ', undefined],
		['', '', ' ann@example.com '],
		[' Ann ', ' +66111 ', ' ann@example.com '],
	])('reserves an admin appointment with partial guest details (%j, %j, %j)', async (guestName, guestPhone, guestEmail) => {
		const { admin, booking, appointment } = await setup();
		const result = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00'), guestName, guestPhone, guestEmail });
		expect(await appointment(result.appointmentId)).toMatchObject({ guestName: guestName.trim(), guestPhone: guestPhone.trim(), source: 'admin', status: 'booked' });
		expect((await appointment(result.appointmentId)).guestEmail).toBe(guestEmail?.trim() || undefined);
		expect(result.confirmationCode).toMatch(/^SVC-/);
		await expect(admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00'), guestName: '', guestPhone: '' })).rejects.toThrow('That time was just taken');
	});

	it('adds and clears guest details later, preserving the slot and recording history', async () => {
		const { admin, booking, appointment, revision } = await setup();
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00'), guestName: '', guestPhone: '' });
		await admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: 0, guestName: ' Ann ', guestPhone: ' +66111 ', guestEmail: 'ann@example.com' });
		await admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: await revision(appointmentId), guestName: ' ', guestPhone: ' ', guestEmail: '' });
		expect(await appointment(appointmentId)).toMatchObject({ guestName: '', guestPhone: '', start: at('09:00'), staffId: booking.staffId, serviceId: booking.serviceId });
		expect((await appointment(appointmentId)).guestEmail).toBeUndefined();
		const history = (await admin.query(api.services.admin.listAppointmentHistoryPage, { appointmentId, paginationOpts: { numItems: 100, cursor: null } })).page;
		expect(history).toHaveLength(3);
		expect(history[2]).toMatchObject({ actor: 'admin@example.com', changes: expect.arrayContaining([
			expect.objectContaining({ field: 'created', from: null }),
			{ field: 'effectiveAt', from: null, to: at('09:00') }
		]) });
		expect(history[0].changes).toEqual(expect.arrayContaining([{ field: 'guestName', from: 'Ann', to: '' }, { field: 'guestPhone', from: '+66111', to: '' }]));
	});

	it('cancels and rebooks anonymous appointments as linked, distinct records', async () => {
		const { admin, booking, appointment } = await setup();
		const original = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00'), guestName: '', guestPhone: '' });
		await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: original.appointmentId, expectedRevision: 0 });
		const rebooked = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00'), guestName: '', guestPhone: '', rebookedFromId: original.appointmentId });
		expect(await appointment(rebooked.appointmentId)).toMatchObject({ guestName: '', guestPhone: '', rebookedFromId: original.appointmentId });
		expect(rebooked.appointmentId).not.toBe(original.appointmentId);
		expect(rebooked.confirmationCode).toMatch(/^SVC-/);
		expect((await appointment(original.appointmentId)).status).toBe('cancelled');
	});

	it('keeps shared appointment writes strict for chat sources and validates supplied emails', async () => {
		const { t, admin, booking } = await setup();
		await expect(t.run((ctx) => createAppointmentRecord(ctx, { ...booking, start: at('09:00'), source: 'whatsapp', guestName: '' }))).rejects.toThrow('Guest name is required');
		await expect(t.run((ctx) => createAppointmentRecord(ctx, { ...booking, start: at('09:00'), source: 'messenger', guestPhone: ' ' }))).rejects.toThrow('Guest phone is required');
		await expect(admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00'), guestName: '', guestPhone: '', guestEmail: 'invalid' })).rejects.toThrow();
	});

	it('preserves contact details for chat-linked appointments when staff create or edit them', async () => {
		const { t, admin, booking } = await setup();
		const chatSessionId = await t.run((ctx) => ctx.db.insert('conversations', { channel: 'web', visitorId: 'visitor', createdAt: Date.now() }));
		await expect(admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00'), chatSessionId, guestName: '', guestPhone: '' })).rejects.toThrow('Guest name is required');
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00'), chatSessionId });
		await expect(admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: 0, guestName: 'Guest', guestPhone: '' })).rejects.toThrow('Guest phone is required');
	});

	it.each(['whatsapp', 'messenger'] as const)('keeps contact details required when admins edit %s appointments without a chat link', async (source) => {
		const { t, admin, booking, appointment } = await setup();
		const { appointmentId } = await t.run((ctx) => createAppointmentRecord(ctx, { ...booking, start: at('09:00'), source }));
		await expect(admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: 0, guestName: '', guestPhone: booking.guestPhone })).rejects.toThrow('Guest name is required');
		await expect(admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: 0, guestName: booking.guestName, guestPhone: '' })).rejects.toThrow('Guest phone is required');
		expect(await appointment(appointmentId)).toMatchObject({ guestName: booking.guestName, guestPhone: booking.guestPhone, source });
	});

	it('loads original appointment references only for authenticated admins', async () => {
		const { t, admin, booking } = await setup();
		const original = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00'), guestName: '', guestPhone: '' });
		expect(await admin.query(api.services.admin.getAppointmentReference, { appointmentId: original.appointmentId })).toBe(original.confirmationCode);
		await expect(t.query(api.services.admin.getAppointmentReference, { appointmentId: original.appointmentId })).rejects.toThrow('Not authenticated');
	});
	it('requires an admin for reads and writes', async () => {
		const { t, serviceId } = await setup();
		await expect(t.query(api.services.admin.listStaff, {})).rejects.toThrow('Not authenticated');
		await expect(t.query(api.services.admin.findOpenSlots, { serviceId, date })).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.services.commands.createStaff.createStaff, { name: 'X', role: 'Y', color: '#fff', workingHours: [], breaks: [] })).rejects.toThrow('Not authenticated');
		const stranger = t.withIdentity({ emailVerified: true, email: 'other@example.com', tokenIdentifier: 'other' });
		await expect(stranger.query(api.services.admin.listServices, {})).rejects.toThrow('Not authorized');
	});

	it('clears the staff photo when the URL is blank', async () => {
		const { t, admin, staffId } = await setup();
		const avatar = async () => (await t.run((ctx) => ctx.db.get(staffId)))?.avatarUrl;
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, avatarUrl: 'https://example.com/mali.jpg' });
		expect(await avatar()).toBe('https://example.com/mali.jpg');
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, name: 'Mali K' }); // omitted: kept
		expect(await avatar()).toBe('https://example.com/mali.jpg');
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, avatarUrl: ' ' });
		expect(await avatar()).toBeUndefined();
	});

	it('validates staff hours, services and time off', async () => {
		const { admin, staffId, serviceId } = await setup();
		await expect(admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, workingHours: [{ weekday: 7, start: '09:00', end: '17:00' }] })).rejects.toThrow('Weekday');
		await expect(admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, breaks: [{ weekday: 1, start: '13:00', end: '12:00', label: 'Lunch' }] })).rejects.toThrow('Start must be before end');
		await expect(admin.mutation(api.services.commands.updateService.updateService, { serviceId, durationMin: 61 })).rejects.toThrow('multiple of 15');
		await expect(admin.mutation(api.services.commands.updateService.updateService, { serviceId, bufferMin: 7 })).rejects.toThrow('multiple of 5');
		await expect(admin.mutation(api.services.commands.updateService.updateService, { serviceId, price: -100 })).rejects.toThrow('Price');
		await expect(admin.mutation(api.services.commands.addTimeOff.addTimeOff, { staffId, start: at('09:00'), end: at('09:00') + maxTimeOff + 1, label: 'Leave' })).rejects.toThrow(`${MAX_TIME_OFF_DAYS} days`);
		await expect(admin.mutation(api.services.commands.createService.createService, {
			slug: 'thai-massage', name: 'Duplicate', description: '', category: 'Wellness',
			durationMin: 60, bufferMin: 0, price: 100, currency: 'THB', staffIds: [staffId]
		})).rejects.toThrow('slug already exists');
	});

	it('lists appointments and clips maximum-length time off to the calendar window', async () => {
		const { admin, staffId, serviceId, booking } = await setup();
		const start = at('10:00') - maxTimeOff;
		const [{ timeOffId }] = await admin.mutation(api.services.commands.addTimeOff.addTimeOff, {
			staffId, start, end: at('10:00'), label: 'Training'
		});
		const slots = await admin.query(api.services.admin.findOpenSlots, { staffId, serviceId, date });
		expect(slots[0]?.start).toBe(at('10:00'));
		await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('14:00') });
		const schedule = await admin.query(api.services.admin.listSchedule, { from: at('09:00'), to: at('17:00'), staffIds: [staffId] });
		expect(schedule.staff).toHaveLength(1);
		expect(schedule.staff[0].workingHours).toHaveLength(7);
		expect(schedule.services).toHaveLength(1);
		expect(schedule.appointments).toHaveLength(1);
		expect(schedule.blocks).toContainEqual({
			staffId, start: at('12:00'), end: at('13:00'), label: 'Lunch', kind: 'break', date, override: false,
			original: { start: '12:00', end: '13:00', label: 'Lunch' },
			plan: { shifts: [{ start: '09:00', end: '18:00' }], breaks: [{ start: '12:00', end: '13:00', label: 'Lunch' }] }
		});
		expect(schedule.blocks).toContainEqual({ staffId, start: at('09:00'), end: at('10:00'), label: 'Training', kind: 'time_off', timeOff: expect.objectContaining({ _id: timeOffId, start }) });
		await admin.mutation(api.services.commands.removeTimeOff.removeTimeOff, { timeOffId: timeOffId! });
		expect((await admin.query(api.services.admin.listSchedule, { from: at('09:00'), to: at('17:00') })).blocks.some((block) => block.kind === 'time_off')).toBe(false);
	});

	it('reads only appointments and staff for the Today summary', async () => {
		const { admin, booking } = await setup();
		for (let i = 1; i < 12; i++) {
			await admin.mutation(api.services.commands.createStaff.createStaff, {
				name: `Therapist ${i}`, role: 'Therapist', color: '#abc',
				workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '18:00' })),
				breaks: weekdays.map((weekday) => ({ weekday, start: '12:00', end: '13:00', label: 'Lunch' }))
			});
		}
		const first = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		const second = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('14:00') });
		const range = { from: at('00:00'), to: at('00:00') + 86_400_000 };
		const measure = (params: FunctionArgs<typeof api.services.admin.listSchedule>) => admin.run(async ctx => {
			const queries = vi.spyOn(ctx.db, 'query');
			const invoke: (ctx: QueryCtx, args: typeof params) => Promise<FunctionReturnType<typeof api.services.admin.listSchedule>> =
				Reflect.get(listSchedule, '_handler');
			const schedule = await invoke(ctx, params);
			const tables = queries.mock.calls.map(([table]) => table);
			queries.mockRestore();
			return { schedule, tables };
		});

		const calendar = await measure(range);
		const today = await measure({ ...range, appointmentsOnly: true });
		expect(calendar.schedule.appointments.map(row => row._id)).toEqual([first.appointmentId, second.appointmentId]);
		expect(calendar.schedule.staff).toHaveLength(12);
		expect(calendar.schedule.blocks).toHaveLength(12);
		expect(today.tables).toEqual(['staffGrants', 'appointments', 'staff']);
		expect(today.schedule).toEqual({
			appointments: calendar.schedule.appointments, staff: [], services: [], blocks: [], shifts: []
		});
		// The Spa calendar asks the team and the services on their own; a tab opened before that still gets them here.
		const days = await measure({ ...range, lists: false });
		expect(days.schedule).toEqual({ ...calendar.schedule, staff: [], services: [] });
		expect(days.tables).not.toContain('services');
	});

	it('reschedules with conflict checks and enforces status transitions', async () => {
		const { admin, booking, staffId, revision, appointment } = await setup();
		const first = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		const second = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('13:00') });
		const move = { appointmentId: first.appointmentId, expectedRevision: 0, staffId };
		await expect(admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { ...move, start: at('09:00') })).rejects.toThrow('Nothing to change');
		await expect(admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { ...move, start: at('13:00') })).rejects.toThrow('That time was just taken');
		await admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { ...move, start: at('15:00') });
		const schedule = await admin.query(api.services.admin.listSchedule, { from: at('09:00'), to: at('17:00') });
		expect(schedule.appointments.find((a) => a._id === first.appointmentId)).toMatchObject({ staffId, start: at('15:00') });
		await admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: first.appointmentId, status: 'arrived' });
		await admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: first.appointmentId, status: 'in_service' });
		await expect(admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: first.appointmentId, expectedRevision: await revision(first.appointmentId) })).rejects.toThrow('cannot be cancelled');
		await admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: first.appointmentId, status: 'completed' });
		const completed = await appointment(first.appointmentId);
		await admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { ...move, expectedRevision: await revision(first.appointmentId), start: at('16:00') });
		expect(await appointment(first.appointmentId)).toMatchObject({
			start: at('16:00'), status: 'completed', price: completed.price,
			paymentStatus: completed.paymentStatus, currency: completed.currency
		});
		await admin.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId: second.appointmentId });
		await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: second.appointmentId, expectedRevision: 1 });
		await expect(admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: second.appointmentId, status: 'arrived' })).rejects.toThrow('That step no longer fits this appointment. Reload it and choose again.');
	});

	it('moves appointments without changing their length and refuses to archive staff with upcoming appointments', async () => {
		const { admin, booking, staffId } = await setup();
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		await admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId, expectedRevision: 0, staffId, start: at('10:00') });
		const [appointment] = (await admin.query(api.services.admin.listSchedule, { from: at('09:00'), to: at('17:00') })).appointments;
		expect(appointment).toMatchObject({ start: at('10:00'), end: at('11:00'), blockedUntil: at('11:15') });
		await expect(admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId, expectedRevision: 1, staffId, start: at('11:30') })).rejects.toThrow('That time was just taken'); // lunch
		await expect(admin.mutation(api.services.commands.archiveStaff.archiveStaff, { staffId })).rejects.toThrow("Reassign or cancel Mali's 1 upcoming appointment first");
		expect(await admin.mutation(api.services.commands.addTimeOff.addTimeOff, { key: 'time-off-save-1', staffId, start: at('10:00'), end: at('11:00'), label: 'Leave' }))
			.toEqual([{ staffId, name: 'Mali', timeOffId: expect.any(String), conflicts: [{ appointmentId, start: at('10:00') }] }]);
		await expect(admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, status: 'no_show' })).rejects.toThrow('after the start time');
		await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId, expectedRevision: 1 });
		await admin.mutation(api.services.commands.archiveStaff.archiveStaff, { staffId });
	});

	it('refuses new hours that would leave booked appointments outside them', async () => {
		const { admin, booking, staffId } = await setup();
		await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('16:00') });
		const shorter = weekdays.map((weekday) => ({ weekday, start: '09:00', end: '15:00' }));
		await expect(admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, workingHours: shorter })).rejects.toThrow('outside the new hours');
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, name: 'Mali K' }); // unrelated edits still save
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, workingHours: weekdays.map((weekday) => ({ weekday, start: '10:00', end: '18:00' })) });
	});

	it.each(['arrived', 'in_service'] as const)('protects %s appointments from shorter hours; under time off one that has not begun needs cover', async (status) => {
		const { t, admin, booking, staffId } = await setup();
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('16:00') });
		await t.run((ctx) => ctx.db.patch(appointmentId, { status }));
		expect(await admin.mutation(api.services.commands.addTimeOff.addTimeOff, {
			key: 'time-off-save-1', staffId, start: at('16:00'), end: at('17:00'), label: 'Leave'
		})).toMatchObject([{ timeOffId: expect.any(String), conflicts: status === 'arrived' ? [{ appointmentId }] : [] }]);
		await expect(admin.mutation(api.services.commands.updateStaff.updateStaff, {
			staffId, workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '15:00' }))
		})).rejects.toThrow('outside the new hours');
	});

	it('finds ongoing appointments when backdating long leave', async () => {
		const { admin, booking, staffId } = await setup();
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		const end = at('09:30');
		const leave = { staffId, start: end - maxTimeOff, end, label: 'Leave' };
		vi.setSystemTime(at('09:45'));
		expect(await admin.mutation(api.services.commands.addTimeOff.addTimeOff, leave)).toMatchObject([{ conflicts: [{ appointmentId }] }]);
		vi.setSystemTime(at('10:00'));
		expect(await admin.mutation(api.services.commands.addTimeOff.addTimeOff, leave)).toMatchObject([{ conflicts: [] }]);
	});

	it('archives staff out of services, rejects them on services and restores', async () => {
		const { admin, staffId, serviceId } = await setup();
		const nokId = await admin.mutation(api.services.commands.createStaff.createStaff, {
			name: 'Nok', role: 'Therapist', color: '#def', workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '18:00' })), breaks: []
		});
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, staffIds: [staffId, nokId] });
		expect(await admin.mutation(api.services.commands.archiveStaff.archiveStaff, { staffId: nokId })).toMatchObject({ servicesUpdated: 1, archivedAt: expect.any(Number) });
		expect((await admin.query(api.services.admin.listServices, {}))[0].staffIds).toEqual([staffId]);
		await expect(admin.mutation(api.services.commands.updateService.updateService, { serviceId, staffIds: [staffId, nokId] })).rejects.toThrow('Nok is archived');
		// Archiving through updateStaff takes the same path.
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, status: 'archived' });
		expect((await admin.query(api.services.admin.listServices, {}))[0].staffIds).toEqual([]);
		// A service with no active staff can be archived but not restored.
		expect(await admin.mutation(api.services.commands.archiveService.archiveService, { serviceId })).toEqual({ upcomingAppointments: 0 });
		await expect(admin.mutation(api.services.commands.updateService.updateService, { serviceId, status: 'active' })).rejects.toThrow('Assign at least one active staff member');
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId: nokId, status: 'active' });
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, staffIds: [nokId], status: 'active' });
		expect(await admin.query(api.services.admin.listServices, {})).toMatchObject([{ status: 'active', staffIds: [nokId] }]);
		expect((await admin.query(api.services.admin.listStaff, {})).map((person) => person.name)).toEqual(['Nok']);
	});

	it('invalidates open service edits when staff assignments are archived or restored', async () => {
		const { admin, staffId, serviceId } = await setup();
		const current = async () => (await admin.query(api.services.admin.listServices, {}))[0];
		const revision = (await current()).revision ?? 0;
		const { archivedAt } = await admin.mutation(api.services.commands.archiveStaff.archiveStaff, { staffId });
		const archived = await current();
		expect(archived).toMatchObject({ staffIds: [], revision: revision + 1 });
		await expect(admin.mutation(api.services.commands.updateService.updateService, {
			serviceId, staffIds: [staffId], expectedRevision: revision,
		})).rejects.toThrow('STALE_ADJUSTMENT_REVISION');
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, status: 'active', expectedArchivedAt: archivedAt });
		expect(await current()).toMatchObject({ staffIds: [staffId], revision: revision + 2 });
		await expect(admin.mutation(api.services.commands.updateService.updateService, {
			serviceId, name: 'Traditional massage', expectedRevision: archived.revision,
		})).rejects.toThrow('STALE_ADJUSTMENT_REVISION');
	});

	it('refuses an archive undo after another operator changes the archived profile', async () => {
		const { admin, staffId } = await setup();
		const { archivedAt } = await admin.mutation(api.services.commands.archiveStaff.archiveStaff, { staffId });
		vi.setSystemTime(archivedAt + 1);
		await admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, name: 'Mali K' });
		await expect(admin.mutation(api.services.commands.updateStaff.updateStaff, { staffId, status: 'active', expectedArchivedAt: archivedAt })).rejects.toThrow('changed after archiving');
		expect(await admin.query(api.services.admin.listStaff, { includeArchived: true })).toMatchObject([{ name: 'Mali K', status: 'archived' }]);
	});

	it('D14/D21: finds appointments beyond the loaded dates and the next one after an empty range, bounded', async () => {
		const { admin, booking } = await setup();
		const day = (offset: number, time = '10:00') => localDateTimeUtc(addDays(date, offset), time);
		const later = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, guestName: 'Lena Park', start: day(20) });
		await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, guestName: 'Ben Ito', start: day(3) });
		const found = await admin.query(api.services.admin.searchAppointments, { query: 'lena' });
		expect(found.results.map((r) => r._id)).toEqual([later.appointmentId]);
		expect(found.results[0]).toMatchObject({ start: day(20), guestName: 'Lena Park' });
		expect((await admin.query(api.services.admin.searchAppointments, { query: 'l' })).results).toEqual([]);
		expect(await admin.query(api.services.admin.nextAppointment, { from: day(0, '00:00') })).toMatchObject({ appointment: { start: day(3) } });
		expect(await admin.query(api.services.admin.nextAppointment, { from: day(4, '00:00') })).toMatchObject({ appointment: { start: day(20) } });
		expect((await admin.query(api.services.admin.nextAppointment, { from: day(21, '00:00') })).appointment).toBeNull();
	});

	it('D21: the next appointment respects the calendar filters, so a hidden earlier one never wins', async () => {
		const { t, admin, booking, staffId } = await setup();
		const day = (offset: number, time = '10:00') => localDateTimeUtc(addDays(date, offset), time);
		const otherStaff = await admin.mutation(api.services.commands.createStaff.createStaff, {
			name: 'Ploy', role: 'Therapist', color: '#def', workingHours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '09:00', end: '18:00' })), breaks: []
		});
		await t.run(async (ctx) => {
			const service = (await ctx.db.get(booking.serviceId))!;
			await ctx.db.patch(booking.serviceId, { staffIds: [...service.staffIds, otherStaff] });
		});
		const hidden = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: otherStaff, guestName: 'Hidden', start: day(2) });
		const visible = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId, guestName: 'Shown', start: day(5) });
		const from = day(1, '00:00');
		expect((await admin.query(api.services.admin.nextAppointment, { from }))?.appointment?._id).toBe(hidden.appointmentId);
		expect((await admin.query(api.services.admin.nextAppointment, { from, hiddenStaffIds: [otherStaff] }))?.appointment?._id).toBe(visible.appointmentId);
		expect((await admin.query(api.services.admin.nextAppointment, { from, hiddenStatuses: ['booked'] }))?.appointment).toBeNull();
		expect((await admin.query(api.services.admin.nextAppointment, { from, hiddenServiceIds: [booking.serviceId] }))).toMatchObject({ appointment: null, until: from + 30 * 86_400_000 });
		vi.setSystemTime(day(10));
		const verify = { appointmentId: visible.appointmentId, start: day(5) };
		const check = (hiddenStaffIds = [otherStaff]) => admin.query(api.services.admin.nextAppointment, { from, hiddenStaffIds, verify });
		expect((await admin.query(api.services.admin.nextAppointment, { from, hiddenStaffIds: [otherStaff] })).appointment?._id).toBe(visible.appointmentId);
		expect((await check()).appointment?._id).toBe(visible.appointmentId);
		expect((await check([staffId])).appointment).toBeNull();
		await t.run(ctx => ctx.db.patch(visible.appointmentId, { start: day(6) }));
		expect((await check()).appointment).toBeNull();
		await t.run(ctx => ctx.db.delete(visible.appointmentId));
		expect((await check()).appointment).toBeNull();
	});

	it('D14: an in-window match behind many older name matches is still found, and a capped candidate read is reported', async () => {
		const { t, admin, booking } = await setup();
		const current = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, guestName: 'Lena Park', start: localDateTimeUtc(addDays(date, 2), '10:00') });
		const copyOld = (count: number, offset: number) => t.run(async (ctx) => {
			const row = Object.fromEntries(Object.entries((await ctx.db.get(current.appointmentId))!).filter(([key]) => !key.startsWith('_'))) as WithoutSystemFields<Doc<'appointments'>>;
			const old = row.start - 3 * 365 * 86_400_000;
			for (let i = 0; i < count; i++) {
				await ctx.db.insert('appointments', { ...row, start: old - (offset + i) * 86_400_000, end: old - (offset + i) * 86_400_000 + 3_600_000, blockedUntil: old - (offset + i) * 86_400_000 + 3_600_000, confirmationCode: `SPA-OLD-${offset + i}` });
			}
		});
		await copyOld(120, 0);
		const found = await admin.query(api.services.admin.searchAppointments, { query: 'lena' });
		expect(found).toMatchObject({ sampled: false, results: [{ _id: current.appointmentId }] });
		await copyOld(140, 120);
		expect((await admin.query(api.services.admin.searchAppointments, { query: 'lena' })).sampled).toBe(true);
		// Seed the in-window match last because convex-test paginates search results in insertion order.
		const inWindow = await t.run(async (ctx) => {
			const row = Object.fromEntries(Object.entries((await ctx.db.get(current.appointmentId))!).filter(([key]) => !key.startsWith('_'))) as WithoutSystemFields<Doc<'appointments'>>;
			await ctx.db.delete(current.appointmentId);
			return ctx.db.insert('appointments', { ...row, guestName: 'Lenara Park' });
		});
		const lookup = (cursor: string | null) => admin.query(api.services.admin.searchAppointments, { query: 'lena', cursor });
		let page = await lookup(null);
		let pages = 1;
		while (page.continueCursor && pages < 15) {
			expect(page.results).toEqual([]);
			page = await lookup(page.continueCursor);
			pages++;
		}
		expect(pages).toBe(14);
		expect(page.results.map(row => row._id)).toEqual([inWindow]);
		expect(page.continueCursor).toBeNull();
		expect((await admin.query(api.services.admin.searchAppointments, { query: current.confirmationCode.toLowerCase(), cursor: null })).results.map(row => row._id)).toEqual([inWindow]);
	});

	it('excludes an orphan appointment from search when its calendar link cannot resolve', async () => {
		const { t, admin, booking } = await setup();
		const { appointmentId, staffId, confirmationCode } = await admin.mutation(api.services.commands.createAppointment.createAppointment, {
			...booking, guestName: 'Unlinked Fixture', start: at('10:00'),
		});
		const search = (query: string) => admin.query(api.services.admin.searchAppointments, { query });
		expect((await search(confirmationCode)).results.map(row => row._id)).toEqual([appointmentId]);

		await t.run(async (ctx) => { await ctx.db.delete(staffId); });
		expect(await admin.query(api.services.admin.resolveCalendarAppointment, { appointmentId })).toBeNull();
		expect((await search(confirmationCode)).results).toEqual([]);
		expect((await search('Unlinked Fixture')).results).toEqual([]);
	});

	it('D20: finds the next open time across later dates for the same choices, within a bounded window', async () => {
		const { t, admin, serviceId, staffId } = await setup();
		const day = (offset: number, time: string) => localDateTimeUtc(addDays(date, offset), time);
		// Off for the next two days; the first later opening is the morning after.
		await admin.mutation(api.services.commands.addTimeOff.addTimeOff, { staffId, start: day(1, '00:00'), end: day(3, '00:00'), label: 'Leave' });
		expect(await admin.query(api.services.admin.findNextOpenSlot, { serviceId, afterDate: date, staffId })).toEqual({
			slot: { date: addDays(date, 3), start: day(3, '09:00') }, from: addDays(date, 1), through: addDays(date, 14),
		});
		// No match in the window: the searched range is returned, nothing invented.
		await t.run(async (ctx) => { await ctx.db.patch(serviceId, { status: 'archived' }); });
		expect(await admin.query(api.services.admin.findNextOpenSlot, { serviceId, afterDate: date })).toEqual({ slot: null, from: addDays(date, 1), through: addDays(date, 14) });
		await expect(t.query(api.services.admin.findNextOpenSlot, { serviceId, afterDate: date })).rejects.toThrow('Not authenticated');
	});

	it('warns how many upcoming appointments stay booked when a service is archived', async () => {
		const { admin, booking, serviceId, staffId } = await setup();
		const kept = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		const cancelled = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('14:00') });
		await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: cancelled.appointmentId, expectedRevision: 0 });
		expect(await admin.query(api.services.admin.countUpcomingAppointments, { serviceId })).toBe(1);
		expect(await admin.query(api.services.admin.countUpcomingAppointments, { staffId })).toBe(1);
		// D23: the archive guard's Open calendar lands on the earliest still-blocking appointment (cancelled ones excluded).
		expect(await admin.query(api.services.admin.firstUpcomingAppointment, { staffId })).toEqual({ appointmentId: kept.appointmentId, start: at('09:00') });
		expect(await admin.mutation(api.services.commands.archiveService.archiveService, { serviceId })).toEqual({ upcomingAppointments: 1 });
		const schedule = await admin.query(api.services.admin.listSchedule, { from: at('00:00'), to: at('23:00') });
		expect(schedule.appointments.find((a) => a._id === kept.appointmentId)).toMatchObject({ status: 'booked' });
	});

	it('keeps showing appointments of archived staff on the schedule', async () => {
		const { admin, booking, staffId } = await setup();
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		await admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, status: 'completed' });
		vi.setSystemTime(at('12:00'));
		await admin.mutation(api.services.commands.archiveStaff.archiveStaff, { staffId });
		const range = { from: at('00:00'), to: at('23:00') };
		const schedule = await admin.query(api.services.admin.listSchedule, range);
		expect(schedule.staff).toMatchObject([{ _id: staffId, status: 'archived' }]);
		expect((await admin.query(api.services.admin.listSchedule, { ...range, lists: false })).staff).toEqual(schedule.staff);
		expect(schedule.appointments.map((a) => a._id)).toEqual([appointmentId]);
		const summary = await admin.query(api.services.admin.listSchedule, { ...range, appointmentsOnly: true });
		expect(summary.appointments).toEqual(schedule.appointments);
		// Archived staff with nothing in range stay hidden.
		const nextDay = at('00:00') + 86_400_000;
		expect((await admin.query(api.services.admin.listSchedule, { from: nextDay, to: nextDay + 86_400_000 })).staff).toEqual([]);
	});

	it('edits time off with the same checks as adding it, over a booking too', async () => {
		const { admin, booking, staffId } = await setup();
		const timeOffId = (await admin.mutation(api.services.commands.addTimeOff.addTimeOff, { staffId, start: at('09:00'), end: at('11:00'), label: 'Doctor' }))[0].timeOffId!;
		await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('14:00') });
		await admin.mutation(api.services.commands.updateTimeOff.updateTimeOff, { timeOffId, start: at('10:00'), end: at('12:00'), label: ' Dentist ' });
		expect((await admin.query(api.services.admin.listTimeOffPage, { staffId, range: 'upcoming', paginationOpts: { numItems: 100, cursor: null } })).page).toMatchObject([{ _id: timeOffId, start: at('10:00'), end: at('12:00'), label: 'Dentist' }]);
		await expect(admin.mutation(api.services.commands.updateTimeOff.updateTimeOff, { key: 'time-off-save-1', timeOffId, start: at('13:00'), end: at('15:00'), label: 'Dentist' })).resolves.toMatchObject([{ timeOffId, staffId, conflicts: [{ start: at('14:00') }] }]);
		await expect(admin.mutation(api.services.commands.updateTimeOff.updateTimeOff, { timeOffId, start: at('10:00'), end: at('10:00') + maxTimeOff + 1, label: 'Leave' })).rejects.toThrow(`${MAX_TIME_OFF_DAYS} days`);
		await expect(admin.mutation(api.services.commands.updateTimeOff.updateTimeOff, { timeOffId, start: at('10:00'), end: at('09:00'), label: 'Leave' })).rejects.toThrow('must be positive');
		await expect(admin.mutation(api.services.commands.updateTimeOff.updateTimeOff, { timeOffId, start: at('10:00'), end: at('11:00'), label: ' ' })).rejects.toThrow('Label is required');
		// Removing it from a screen that still shows the older hours: its Undo would put those back.
		const seen = { start: at('13:00'), end: at('15:00'), label: 'Dentist' };
		await expect(admin.mutation(api.services.commands.removeTimeOff.removeTimeOff, { timeOffId, expected: { ...seen, end: at('14:00') } })).rejects.toThrow('changed since you opened it');
		vi.setSystemTime(at('15:30'));
		expect((await admin.query(api.services.admin.listTimeOffPage, { staffId, range: 'upcoming', paginationOpts: { numItems: 100, cursor: null } })).page).toEqual([]); // ended
		await admin.mutation(api.services.commands.removeTimeOff.removeTimeOff, { timeOffId, expected: seen });
	});

	it('edits appointment details, changes service and records refunds', async () => {
		const { admin, booking, staffId, revision } = await setup();
		const facialId = await admin.mutation(api.services.commands.createService.createService, {
			slug: 'facial', name: 'Facial', description: '', category: 'Wellness',
			durationMin: 90, bufferMin: 0, price: 300000, currency: 'THB', staffIds: [staffId]
		});
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('10:00') });
		const find = async () => (await admin.query(api.services.admin.listSchedule, { from: at('00:00'), to: at('23:00') })).appointments.find((a) => a._id === appointmentId);
		const edit = async (fields: { guestName: string; guestPhone: string; guestEmail?: string; notes?: string; serviceId?: Id<'services'> }, id = appointmentId) =>
			await admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId: id, expectedRevision: await revision(id), ...fields });

		await edit({ guestName: ' Ann ', guestPhone: '+66111', guestEmail: 'ann@example.com', notes: ' Allergic to lavender ' });
		expect(await find()).toMatchObject({ guestName: 'Ann', guestPhone: '+66111', guestEmail: 'ann@example.com', notes: 'Allergic to lavender' });
		await edit({ guestName: 'Ann', guestPhone: '+66111', guestEmail: '', notes: '' });
		const cleared = await find();
		expect(cleared?.guestEmail).toBeUndefined();
		expect(cleared?.notes).toBeUndefined();
		await edit({ guestName: ' ', guestPhone: '+66111' });
		expect(await find()).toMatchObject({ guestName: '', guestPhone: '+66111' });
		await expect(edit({ guestName: 'Ann', guestPhone: '+66111', guestEmail: 'nope' })).rejects.toThrow();

		await edit({ guestName: 'Ann', guestPhone: '+66111', serviceId: facialId });
		expect(await find()).toMatchObject({ serviceId: facialId, end: at('11:30'), blockedUntil: at('11:30'), price: 300000 });
		// 13:00 massage, then 14:15 massage: a 90-minute facial at 13:00 would overlap the second one.
		const later = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('13:00') });
		await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('14:15') });
		await expect(edit({ guestName: 'Guest', guestPhone: '+66000000000', serviceId: facialId }, later.appointmentId)).rejects.toThrow("Mali isn't free");
		const otherId = await admin.mutation(api.services.commands.createStaff.createStaff, {
			name: 'Nok', role: 'Therapist', color: '#def', workingHours: weekdays.map((weekday) => ({ weekday, start: '09:00', end: '18:00' })), breaks: []
		});
		const nailsId = await admin.mutation(api.services.commands.createService.createService, {
			slug: 'nails', name: 'Nails', description: '', category: 'Beauty',
			durationMin: 30, bufferMin: 0, price: 50000, currency: 'THB', staffIds: [otherId]
		});
		await expect(edit({ guestName: 'Ann', guestPhone: '+66111', serviceId: nailsId })).rejects.toThrow("Mali doesn't perform Nails");

		await expect(admin.mutation(api.services.commands.refundAppointment.refundAppointment, { appointmentId })).rejects.toThrow('Only paid appointments');
		await admin.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId });
		await expect(edit({ guestName: 'Ann', guestPhone: '+66111', serviceId: booking.serviceId })).rejects.toThrow('Paid appointments cannot change service');
		await admin.mutation(api.services.commands.refundAppointment.refundAppointment, { appointmentId });
		expect(await find()).toMatchObject({ paymentStatus: 'refunded', refundedAt: Date.now() });
		await expect(admin.mutation(api.services.commands.refundAppointment.refundAppointment, { appointmentId })).rejects.toThrow('Only paid appointments');
	});

	it('requires an admin for the new appointment and time-off mutations', async () => {
		const { t, admin, booking, staffId } = await setup();
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('10:00') });
		const timeOffId = (await admin.mutation(api.services.commands.addTimeOff.addTimeOff, { staffId, start: at('15:00'), end: at('16:00'), label: 'Off' }))[0].timeOffId!;
		await expect(t.mutation(api.services.commands.updateTimeOff.updateTimeOff, { timeOffId, start: at('15:00'), end: at('17:00'), label: 'Off' })).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: 0, guestName: 'X', guestPhone: '1', serviceId: booking.serviceId })).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.services.commands.refundAppointment.refundAppointment, { appointmentId })).rejects.toThrow('Not authenticated');
		await expect(t.query(api.services.admin.listTimeOffPage, { staffId, range: 'upcoming', paginationOpts: { numItems: 100, cursor: null } })).rejects.toThrow('Not authenticated');
		await expect(t.query(api.services.admin.countUpcomingAppointments, { staffId })).rejects.toThrow('Not authenticated');
		await expect(t.query(api.services.admin.firstUpcomingAppointment, { staffId })).rejects.toThrow('Not authenticated');
		await expect(t.query(api.services.admin.searchAppointments, { query: 'guest' })).rejects.toThrow('Not authenticated');
		await expect(t.query(api.services.admin.nextAppointment, { from: at('00:00') })).rejects.toThrow('Not authenticated');
	});

	it('adds time off for several staff at once, also for one with booked appointments, and says whose', async () => {
		const { t, admin, booking, staffId } = await setup();
		const hours = weekdays.map((weekday) => ({ weekday, start: '09:00', end: '18:00' }));
		const nokId = await admin.mutation(api.services.commands.createStaff.createStaff, { name: 'Nok', role: 'Therapist', color: '#def', workingHours: hours, breaks: [] });
		const pimId = await admin.mutation(api.services.commands.createStaff.createStaff, { name: 'Pim', role: 'Therapist', color: '#fed', workingHours: hours, breaks: [] });
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('10:00') });
		const range = { start: at('00:00'), end: at('00:00') + 86_400_000, label: ' Training ' };

		const results = await admin.mutation(api.services.commands.addTimeOff.addTimeOff, { key: 'time-off-save-1', ...range, staffIds: [staffId, nokId, pimId, nokId] });
		expect(results).toMatchObject([
			{ staffId, name: 'Mali', timeOffId: expect.any(String), conflicts: [{ appointmentId, start: at('10:00') }] },
			{ staffId: nokId, name: 'Nok', timeOffId: expect.any(String), conflicts: [] },
			{ staffId: pimId, name: 'Pim', timeOffId: expect.any(String), conflicts: [] }
		]);
		expect((await admin.query(api.services.admin.listTimeOffPage, { staffId, range: 'upcoming', paginationOpts: { numItems: 100, cursor: null } })).page).toHaveLength(1);
		expect((await admin.query(api.services.admin.listTimeOffPage, { staffId: nokId, range: 'upcoming', paginationOpts: { numItems: 100, cursor: null } })).page).toMatchObject([{ label: 'Training', start: range.start, end: range.end }]);
		expect((await admin.query(api.services.admin.listTimeOffPage, { staffId: pimId, range: 'upcoming', paginationOpts: { numItems: 100, cursor: null } })).page).toHaveLength(1);

		// Whole-batch validation still throws and saves nothing.
		await expect(admin.mutation(api.services.commands.addTimeOff.addTimeOff, { ...range, staffIds: [] })).rejects.toThrow('at least one staff member');
		await expect(admin.mutation(api.services.commands.addTimeOff.addTimeOff, { ...range, staffIds: [pimId], label: ' ' })).rejects.toThrow('Label is required');
		await expect(admin.mutation(api.services.commands.addTimeOff.addTimeOff, { ...range, staffIds: [pimId], end: range.start })).rejects.toThrow('must be positive');
		expect((await admin.query(api.services.admin.listTimeOffPage, { staffId: pimId, range: 'upcoming', paginationOpts: { numItems: 100, cursor: null } })).page).toHaveLength(1);
		await expect(t.mutation(api.services.commands.addTimeOff.addTimeOff, { ...range, staffIds: [pimId] })).rejects.toThrow('Not authenticated');
	});

	it('saves the services × staff matrix in one batch', async () => {
		const { t, admin, staffId, serviceId } = await setup();
		const hours = weekdays.map((weekday) => ({ weekday, start: '09:00', end: '18:00' }));
		const nokId = await admin.mutation(api.services.commands.createStaff.createStaff, { name: 'Nok', role: 'Therapist', color: '#def', workingHours: hours, breaks: [] });
		const nailsId = await admin.mutation(api.services.commands.createService.createService, {
			slug: 'nails', name: 'Nails', description: '', category: 'Beauty', durationMin: 30, bufferMin: 0, price: 50000, currency: 'THB', staffIds: [staffId]
		});
		const staffOf = async () => Object.fromEntries((await admin.query(api.services.admin.listServices, { includeArchived: true })).map((s) => [s.name, s.staffIds]));

		expect(await admin.mutation(api.services.commands.setServiceStaffMatrix.setServiceStaffMatrix, { assignments: [
			{ serviceId, staffIds: [staffId, nokId] },
			{ serviceId: nailsId, staffIds: [staffId] } // unchanged
		] })).toEqual({ updated: 1 });
		expect(await staffOf()).toEqual({ 'Thai massage': [staffId, nokId], Nails: [staffId] });

		// Leaving an active service with no one refuses the whole batch.
		await expect(admin.mutation(api.services.commands.setServiceStaffMatrix.setServiceStaffMatrix, { assignments: [
			{ serviceId, staffIds: [nokId] },
			{ serviceId: nailsId, staffIds: [] }
		] })).rejects.toThrow('Nails would have no staff');
		expect(await staffOf()).toEqual({ 'Thai massage': [staffId, nokId], Nails: [staffId] });

		await expect(admin.mutation(api.services.commands.setServiceStaffMatrix.setServiceStaffMatrix, { assignments: [{ serviceId, staffIds: [nokId, nokId] }] })).rejects.toThrow('distinct');
		await expect(admin.mutation(api.services.commands.setServiceStaffMatrix.setServiceStaffMatrix, { assignments: [{ serviceId, staffIds: [nokId] }, { serviceId, staffIds: [staffId] }] })).rejects.toThrow('only once');
		await admin.mutation(api.services.commands.archiveStaff.archiveStaff, { staffId: nokId });
		await expect(admin.mutation(api.services.commands.setServiceStaffMatrix.setServiceStaffMatrix, { assignments: [{ serviceId, staffIds: [nokId] }] })).rejects.toThrow('Nok is archived');

		// Archived services may be emptied.
		await admin.mutation(api.services.commands.archiveService.archiveService, { serviceId: nailsId });
		expect(await admin.mutation(api.services.commands.setServiceStaffMatrix.setServiceStaffMatrix, { assignments: [{ serviceId: nailsId, staffIds: [] }] })).toEqual({ updated: 1 });
		await expect(t.mutation(api.services.commands.setServiceStaffMatrix.setServiceStaffMatrix, { assignments: [] })).rejects.toThrow('Not authenticated');
	});

	it('previews the least-busy staff member for each open slot, matching auto-assignment', async () => {
		const { admin, booking, staffId, serviceId } = await setup();
		const hours = weekdays.map((weekday) => ({ weekday, start: '09:00', end: '18:00' }));
		const nokId = await admin.mutation(api.services.commands.createStaff.createStaff, { name: 'Nok', role: 'Therapist', color: '#def', workingHours: hours, breaks: [] });
		await admin.mutation(api.services.commands.updateService.updateService, { serviceId, staffIds: [staffId, nokId] });
		const slotAt = async (time: string) => (await admin.query(api.services.admin.findOpenSlots, { serviceId, date })).find((slot) => slot.start === at(time));

		// Tie on load: alphabetical, so Mali.
		expect(await slotAt('15:00')).toMatchObject({ autoStaffId: staffId });
		await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, start: at('09:00') });
		// Mali now has one appointment that day, so Nok is previewed and actually assigned.
		expect(await slotAt('15:00')).toMatchObject({ autoStaffId: nokId });
		const { staffId: assigned } = await admin.mutation(api.services.commands.createAppointment.createAppointment, { ...booking, staffId: undefined, start: at('15:00') });
		expect(assigned).toBe(nokId);
		// Only Nok is free at 12:00 (Mali's lunch).
		expect(await slotAt('12:00')).toMatchObject({ staffIds: [nokId], autoStaffId: nokId });
	});
});

it('switches the default duration between Range and Fixed while preserving its sibling options', async () => {
	const { t, admin, serviceId } = await setup();
	const update = api.services.commands.updateService.updateService;
	const range = { minimum: 100000, maximum: 120000, deposit: 30000, conditions: 'Extra materials' };
	const sibling = { ...durationOptions[1], price: range.minimum, rangedPrice: range };
	const options = [durationOptions[0], sibling, durationOptions[2]];
	const read = () => t.run(ctx => ctx.db.get(serviceId));
	await admin.mutation(update, { serviceId, options, defaultDurationMin: 60 });
	await admin.mutation(update, { serviceId, rangedPrice: range });
	const ranged = [{ ...options[0], price: range.minimum, rangedPrice: range }, ...options.slice(1)];
	expect(await read()).toMatchObject({ durationMin: 60, rangedPrice: range, options: ranged });
	await expect(admin.mutation(update, { serviceId, rangedPrice: { ...range, deposit: NaN } }))
		.rejects.toThrow('positive deposit');
	expect((await read())?.options).toEqual(ranged);
	await admin.mutation(update, { serviceId, rangedPrice: null, price: 0 });
	const fixed = await read();
	expect(fixed?.rangedPrice).toBeUndefined();
	expect(fixed?.options).toEqual([{ durationMin: 60, price: 0 }, ...options.slice(1)]);
});

describe('changing add-ons on an appointment', () => {
	const addOn = (name: string, durationMin: number, price: number) => ({ name, durationMin, price, categories: ['Wellness'], serviceIds: [] });

	it('re-checks the extra minutes, keeps archived add-ons as sold and records the change', async () => {
		const { admin, booking, appointment, revision } = await setup();
		const create = api.services.commands.createAppointment.createAppointment;
		const [aroma, hot, herbal] = await Promise.all([addOn('Aroma oil upgrade', 0, 20000), addOn('Hot stones', 15, 40000), addOn('Herbal compress', 10, 25000)]
			.map(args => admin.mutation(api.services.addOns.createAddOn, args)));
		const { appointmentId } = await admin.mutation(create, { ...booking, start: at('09:00') });
		await admin.mutation(create, { ...booking, start: at('10:30') });
		const change = async (addOnIds: typeof aroma[]) => admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, {
			appointmentId, expectedRevision: await revision(appointmentId), guestName: 'Guest', guestPhone: '+66000000000', addOnIds,
		});
		await change([aroma]);
		expect(await appointment(appointmentId)).toMatchObject({ end: at('10:00'), blockedUntil: at('10:15'), serviceDurationMin: 60, price: 200000, addOns: [{ addOnId: aroma, minutes: 0, price: 20000 }] });
		await change([aroma, hot]);
		expect(await appointment(appointmentId)).toMatchObject({ end: at('10:15'), blockedUntil: at('10:30') });
		// The next booking starts at 10:30: ten more minutes don't fit.
		await expect(change([aroma, hot, herbal])).rejects.toThrow('Mali isn’t free for the extra 10 minutes');
		const history = (await admin.query(api.services.admin.listAppointmentHistoryPage, { appointmentId, paginationOpts: { numItems: 10, cursor: null } })).page;
		expect(history[0]).toMatchObject({ kind: 'addons', changes: expect.arrayContaining([
			{ field: 'end', from: at('10:00'), to: at('10:15') },
			{ field: 'addOns', from: 'Aroma oil upgrade', to: 'Aroma oil upgrade, Hot stones' },
			{ field: 'addOnsMinutes', from: 0, to: 15 },
			{ field: 'addOnsPrice', from: 20000, to: 60000 },
		]) });
		// Archived after it was sold: it stays at its sold price, but can't be added again once removed.
		await admin.mutation(api.services.addOns.updateAddOn, { addOnId: aroma, price: 99000 });
		await admin.mutation(api.services.addOns.archiveAddOn, { addOnId: aroma });
		await change([aroma]);
		expect(await appointment(appointmentId)).toMatchObject({ end: at('10:00'), addOns: [{ addOnId: aroma, price: 20000 }] });
		await change([]);
		expect((await appointment(appointmentId)).addOns).toBeUndefined();
		await expect(change([aroma])).rejects.toThrow('Aroma oil upgrade is archived');
	});

	it('locks add-ons with the service: paid, completed and range-priced appointments refuse', async () => {
		const { t, admin, booking, serviceId, revision } = await setup();
		const create = api.services.commands.createAppointment.createAppointment;
		const hot = await admin.mutation(api.services.addOns.createAddOn, addOn('Hot stones', 15, 40000));
		const [paid, completed, ranged] = await Promise.all(['09:00', '13:00', '15:00'].map(time => admin.mutation(create, { ...booking, start: at(time) })));
		await t.run(async ctx => {
			await ctx.db.patch(paid.appointmentId, { paymentStatus: 'paid' });
			await ctx.db.patch(completed.appointmentId, { status: 'completed' });
		});
		const change = async (appointmentId: typeof paid.appointmentId) => admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, {
			appointmentId, expectedRevision: await revision(appointmentId), guestName: 'Guest', guestPhone: '+66000000000', addOnIds: [hot],
		});
		await expect(change(paid.appointmentId)).rejects.toThrow('Paid appointments cannot change add-ons');
		await expect(change(completed.appointmentId)).rejects.toThrow('Only booked or arrived appointments can change add-ons');
		await admin.mutation(api.services.commands.updateService.updateService, {
			serviceId, options: [{ durationMin: 60, price: 90000, rangedPrice: { minimum: 90000, maximum: 120000, deposit: 30000, conditions: 'Oil selection' } }], defaultDurationMin: 60,
		});
		await expect(change(ranged.appointmentId)).rejects.toThrow('Thai massage can’t take add-ons: it has a price range.');
	});
});

describe('appointments that already have add-ons', () => {
	const hotStones = { name: 'Hot stones', durationMin: 15, price: 40000, categories: ['Wellness'], serviceIds: [] };
	const details = { guestName: 'Guest', guestPhone: '+66000000000' };
	const update = api.services.commands.updateAppointmentDetails.updateAppointmentDetails;
	const create = api.services.commands.createAppointment.createAppointment;

	async function withHotStones() {
		const s = await setup();
		const hot = await s.admin.mutation(api.services.addOns.createAddOn, hotStones);
		const service = (category: string, name: string) => s.admin.mutation(api.services.commands.createService.createService, {
			slug: name.toLowerCase(), name, description: name, category, durationMin: 45, bufferMin: 10, price: 150000, currency: 'THB', staffIds: [s.staffId],
		});
		const stretch = await service('Wellness', 'Stretch');
		const facial = await service('Face', 'Facial');
		const { appointmentId } = await s.admin.mutation(create, { ...s.booking, start: at('09:00'), addOnIds: [hot] });
		const terms = (durationMin: number, price: number, bufferMin = 15) => ({ durationMin, bufferMin, price, currency: 'THB' });
		return { ...s, hot, stretch, facial, appointmentId, terms };
	}

	it('keeps the add-ons as sold through a longer length and a service they still go with, and drops only on request', async () => {
		const { admin, serviceId, hot, stretch, facial, appointmentId, appointment, revision, terms } = await withHotStones();
		await admin.mutation(api.services.commands.updateService.updateService, {
			serviceId, options: [{ durationMin: 60, price: 200000 }, { durationMin: 90, price: 260000 }], defaultDurationMin: 60,
		});
		await admin.mutation(api.services.addOns.updateAddOn, { addOnId: hot, price: 50000 });
		const change = async (args: Partial<FunctionArgs<typeof update>>) => admin.mutation(update, { appointmentId, expectedRevision: await revision(appointmentId), ...details, ...args });
		// Reviewed at the new catalogue price, but the booked add-on keeps the price it was sold at.
		await expect(change({ serviceId, durationMin: 90, expectedService: terms(90, 260000), expectedAddOns: { minutes: 15, price: 50000 } }))
			.rejects.toThrow('The add-ons changed since you reviewed them');
		await change({ serviceId, durationMin: 90, expectedService: terms(90, 260000), expectedAddOns: { minutes: 15, price: 40000 } });
		expect(await appointment(appointmentId)).toMatchObject({ serviceDurationMin: 90, end: at('10:45'), blockedUntil: at('11:00'), price: 260000, addOns: [{ addOnId: hot, price: 40000 }] });
		// Stretch is Wellness too: Hot stones stays as sold.
		await change({ serviceId: stretch, expectedService: terms(45, 150000, 10) });
		expect(await appointment(appointmentId)).toMatchObject({ serviceId: stretch, end: at('10:00'), blockedUntil: at('10:10'), addOns: [{ addOnId: hot, price: 40000 }] });
		// Facial doesn't take it: refused unless the add-ons named leave it out.
		await expect(change({ serviceId: facial, expectedService: terms(45, 150000, 10) })).rejects.toThrow('Hot stones doesn’t go with Facial');
		await change({ serviceId: facial, expectedService: terms(45, 150000, 10), addOnIds: [], expectedAddOns: { minutes: 0, price: 0 } });
		const row = await appointment(appointmentId);
		expect(row).toMatchObject({ serviceId: facial, end: at('09:45'), blockedUntil: at('09:55') });
		expect(row.addOns).toBeUndefined();
	});

	it('refuses a length that would pass one day with the add-ons kept as sold', async () => {
		const { admin, serviceId, hot, appointmentId, revision, terms } = await withHotStones();
		// Archived, Hot stones no longer limits the service, but this booking keeps it as sold.
		await admin.mutation(api.services.addOns.archiveAddOn, { addOnId: hot });
		await admin.mutation(api.services.commands.updateService.updateService, {
			serviceId, options: [{ durationMin: 60, price: 200000 }, { durationMin: 1425, price: 900000 }], defaultDurationMin: 60,
		});
		await expect(admin.mutation(update, {
			appointmentId, expectedRevision: await revision(appointmentId), ...details, serviceId, durationMin: 1425, expectedService: terms(1425, 900000),
		})).rejects.toThrow('Too long for one day');
	});

	it('lets staff trim add-ons once the service is priced as a range, but not add or keep them on a range', async () => {
		const { admin, serviceId, appointmentId, appointment, revision } = await withHotStones();
		await admin.mutation(api.services.commands.updateService.updateService, {
			serviceId, options: [{ durationMin: 60, price: 90000, rangedPrice: { minimum: 90000, maximum: 120000, deposit: 30000, conditions: 'Oil selection' } }], defaultDurationMin: 60,
		});
		await admin.mutation(update, { appointmentId, expectedRevision: await revision(appointmentId), ...details, addOnIds: [] });
		expect((await appointment(appointmentId)).addOns).toBeUndefined();
	});

	it('locks Change add-ons in every state the service is locked, including an open order', async () => {
		const { t, admin, serviceId, staffId, hot, booking, appointment, revision } = await withHotStones();
		// One a day, at 10:30 on each of the next eight days.
		const day = (index: number, time: string) => localDateTimeUtc(addDays(date, index + 1), time);
		const ids = [];
		for (let index = 0; index < 8; index++) ids.push((await admin.mutation(create, { ...booking, start: day(index, '10:30') })).appointmentId);
		const [inService, cancelled, noShow, refunded, deposit, checkout, onOrder, fresh] = ids;
		await t.run(async (ctx) => {
			await ctx.db.patch(inService, { status: 'in_service' });
			await ctx.db.patch(cancelled, { status: 'cancelled' });
			await ctx.db.patch(noShow, { status: 'no_show' });
			await ctx.db.patch(refunded, { paymentStatus: 'refunded' });
			await ctx.db.patch(deposit, { amountPaid: 30000 });
			await ctx.db.patch(checkout, { stripeCheckoutExpiresAt: Date.now() + 600_000 });
			const now = Date.now();
			const orderId = await ctx.db.insert('orders', {
				status: 'draft', orderNumber: 77, currency: 'THB', itemCount: 1, total: 200000, due: 200000, hasItems: true, revision: 0, createdBy: 'admin@example.com', createdAt: now, updatedAt: now,
			});
			await ctx.db.insert('orderLines', {
				orderId, kind: 'appointment', appointmentId: onOrder, serviceId, staffId, startAt: day(6, '10:30'), durationMin: 60, name: 'Thai massage',
				unitPrice: 200000, catalogUnitPrice: 200000, currency: 'THB', qty: 1, createdAt: now,
			});
		});
		const change = async (id: typeof fresh, args: Partial<FunctionArgs<typeof update>> = {}) =>
			admin.mutation(update, { appointmentId: id, expectedRevision: await revision(id), ...details, addOnIds: [hot], ...args });
		for (const id of [inService, cancelled, noShow]) await expect(change(id)).rejects.toThrow('Only booked or arrived appointments can change add-ons');
		await expect(change(refunded)).rejects.toThrow('Paid appointments cannot change add-ons');
		await expect(change(deposit)).rejects.toThrow('An appointment with a deposit or active checkout cannot change add-ons');
		await expect(change(checkout)).rejects.toThrow('An appointment with a deposit or active checkout cannot change add-ons');
		await expect(change(onOrder)).rejects.toThrow('This appointment is on Order #77, which is still open');
		expect((await admin.query(api.services.admin.getAppointmentFinancials, { appointmentId: onOrder })).openOrderNumber).toBe(77);
		expect((await admin.query(api.services.admin.getAppointmentFinancials, { appointmentId: fresh })).openOrderNumber).toBeNull();
		// A stale sheet and stale prices are refused; the reviewed ones save.
		await expect(change(fresh, { expectedRevision: (await revision(fresh)) - 1 })).rejects.toThrow('This appointment changed since you opened it');
		await expect(change(fresh, { expectedAddOns: { minutes: 15, price: 30000 } })).rejects.toThrow('The add-ons changed since you reviewed them');
		await change(fresh, { expectedAddOns: { minutes: 15, price: 40000 } });
		expect(await appointment(fresh)).toMatchObject({ end: day(7, '11:45'), addOns: [{ addOnId: hot }] });
	});

	it('moves and re-times an appointment with its add-on minutes', async () => {
		const { admin, staffId, serviceId, booking, appointmentId, appointment, revision } = await withHotStones();
		// 09:00 Thai massage 60 + Hot stones 15 holds Mali until 10:30. Another booking starts at 15:00.
		await admin.mutation(create, { ...booking, start: at('15:00') });
		const options = await admin.query(api.services.admin.rescheduleOptions, { appointmentId, date });
		const starts = options.slots.map((slot) => slot.start);
		expect(starts).toContain(at('13:30'));
		expect(starts).not.toContain(at('13:45'));
		const preview = (start: number) => admin.query(api.services.admin.previewAppointmentTime, { serviceId, staffId, start, appointmentId });
		expect((await preview(at('13:30'))).problem).toBeNull();
		expect((await preview(at('13:45'))).problem).toContain('not available for the full service and turnaround');
		await admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId, expectedRevision: await revision(appointmentId), staffId, start: at('13:30') });
		expect(await appointment(appointmentId)).toMatchObject({ start: at('13:30'), end: at('14:45'), blockedUntil: at('15:00'), serviceDurationMin: 60, addOns: [{ minutes: 15 }] });
		expect(await admin.query(api.services.admin.previewAppointmentTurnaround, { appointmentId, turnaroundMin: 30 })).toMatchObject({ problem: null, maxMin: 15 });
		await expect(admin.mutation(api.services.commands.updateAppointmentTurnaround.updateAppointmentTurnaround, { appointmentId, expectedRevision: await revision(appointmentId), turnaroundMin: 30 }))
			.rejects.toThrow('isn\'t free for the longer turnaround');
		await admin.mutation(api.services.commands.updateAppointmentTurnaround.updateAppointmentTurnaround, { appointmentId, expectedRevision: await revision(appointmentId), turnaroundMin: 0 });
		expect(await appointment(appointmentId)).toMatchObject({ end: at('14:45'), blockedUntil: at('14:45'), serviceDurationMin: 60 });
	});
});
