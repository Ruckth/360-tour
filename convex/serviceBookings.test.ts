import { asTestOwner } from './testing/staff.test-support';
import { generateTestReply } from './testing/turn.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { sendingOn } from './testing/appointments.test-support';
// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { findOpenSlots } from './services/admin';
import { prepareChatServiceBooking } from './services/serviceBookings';
import { fixtureGuestToken, fixtureGuestTokenHash } from "./testing/fixtures.test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { createAppointmentRecord, localDateTimeUtc } from './services/model';
import schema from './schema';
import type { IntakePlacements, IntakePreferences } from './shared/intakeCatalog';
import { serviceProposalIdentity } from './shared/serviceChatContact';

const modules = import.meta.glob('./**/*.ts');
const date = '2026-09-25';
const at = (time: string) => localDateTimeUtc(date, time);
const days = [0, 1, 2, 3, 4, 5, 6];

async function setup(channel: 'whatsapp' | 'facebook' | 'web' = 'whatsapp', secondStaff = false) {
	const t = convexTest(schema, modules);
	const { sessionId, staffId, serviceId } = await t.run(async (ctx) => {
		const staffId = await ctx.db.insert('staff', {
			name: 'Mali Chen', role: 'Therapist', color: '#abc', status: 'active',
			workingHours: days.map((weekday) => ({ weekday, start: '09:00', end: '18:00' })),
			breaks: days.map((weekday) => ({ weekday, start: '12:00', end: '13:00', label: 'Lunch' })),
			createdAt: Date.now(), updatedAt: Date.now()
		});
		const otherId = secondStaff ? await ctx.db.insert('staff', {
			name: 'Nok Chan', role: 'Therapist', color: '#def', status: 'active',
			workingHours: days.map((weekday) => ({ weekday, start: '09:00', end: '18:00' })),
			breaks: [], createdAt: Date.now(), updatedAt: Date.now()
		}) : undefined;
		const serviceId = await ctx.db.insert('services', {
			slug: 'thai-massage', name: 'Thai massage', description: 'One hour massage', category: 'Wellness',
			durationMin: 60, bufferMin: 15, price: 200000, currency: 'THB', staffIds: otherId ? [staffId, otherId] : [staffId],
			status: 'active', createdAt: Date.now(), updatedAt: Date.now()
		});
		const sessionId = await ctx.db.insert('conversations', { guestTokenHash: fixtureGuestTokenHash,
			channel, visitorId: 'guest', ...(channel === 'whatsapp' ? { visitorPhone: '66956823432', visitorName: 'Rugby' } : {}),
			createdAt: Date.now()
		});
		return { sessionId, staffId, serviceId };
	});
	return { t, sessionId, staffId, serviceId };
}

const request = { serviceSlug: 'thai-massage', date, time: '14:00', guestName: 'Rugby' };
type Fixture = Awaited<ReturnType<typeof setup>>;
const prepare = (fixture: Fixture, extra = {}) =>
	fixture.t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, { sessionId: fixture.sessionId, ...request, ...extra });
const appointments = (t: Awaited<ReturnType<typeof setup>>['t']) =>
	t.run(async (ctx) => await ctx.db.query('appointments').take(20));

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-09-24T00:00:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function mockAi(calls: Array<{ name: string; args?: Record<string, unknown> }>, results: string[]) {
	vi.stubEnv('AI_API_KEY', 'test-key');
	vi.stubEnv('AI_API_BASE_URL', 'https://ai.example.test/v1');
	let round = 0;
	vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body ?? '{}')) as { messages: Array<{ role: string; content: string }> };
		const last = body.messages[body.messages.length - 1];
		if (last?.role === 'tool') results.push(last.content);
		return new Response(JSON.stringify({ choices: [{ message: round++ === 0
			? { content: null, tool_calls: calls.map((call, index) => ({ id: `call-${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) } })) }
			: { content: 'Done' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
	}));
}

describe('notifications for chat bookings', () => {
	it('asks to confirm a chat booking once, and says nothing when it is cancelled before that went', async () => {
		const s = await setup();
		const told = await sendingOn(s.t);
		await prepare(s);
		expect(await told()).toEqual([]);
		const confirm = () => s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		await confirm();
		await confirm();
		expect(await told()).toEqual([`booked due ${at('14:00')}`]);
		const [row] = await appointments(s.t);
		const cancel = () => s.t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, { sessionId: s.sessionId, reference: row.confirmationCode, turnStartedAt: Date.now() + 1 });
		await cancel();
		vi.advanceTimersByTime(2);
		await cancel();
		expect((await appointments(s.t))[0].status).toBe('cancelled');
		expect(await told({ waited: true })).toEqual([`booked skipped ${at('14:00')}`]);
	});
});

describe('service intake', () => {
	const route = { party: 2, pickup: 'Villa reception', drop: 'Samui airport', airport: false };
	const transfer: IntakePreferences = { party: 'required', pickup: 'required', drop: 'required', airport: 'required', flight: 'optional', seat: 'optional' };
	const asDesk = (t: Fixture['t']) => asTestOwner(t, { email: 'desk@example.com', emailVerified: true });
	async function enableIntake(admin: Awaited<ReturnType<typeof asDesk>>, serviceId: Fixture['serviceId'], preferences: IntakePreferences, placements: IntakePlacements = {}) {
		const endpoints = api.settings.intakeProfiles;
		const profile = await admin.query(endpoints.getServiceProfile, { serviceId });
		if (!profile) throw new Error('Expected service profile');
		await admin.mutation(endpoints.publishServiceProfile, { serviceId, expectedRevision: profile.revision, preferences, placements });
	}

	it('rejects missing and hidden transfer fields at the desk and saves a valid drop-off atomically', async () => {
		const s = await setup();
		const admin = await asDesk(s.t);
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { slug: 'airport-transfer' }));
		await enableIntake(await asDesk(s.t), s.serviceId, transfer);
		const input = { serviceId: s.serviceId, start: at('14:00'), guestName: 'Rugby', guestPhone: '0812345678' };
		const create = api.services.commands.createAppointment.createAppointment;
		await expect(admin.mutation(create, { ...input, intakeAnswers: { party: 2, drop: route.drop, airport: false } })).rejects.toThrow(/Pickup point/);
		await expect(admin.mutation(create, { ...input, intakeAnswers: { ...route, flight: 'PG123' } })).rejects.toThrow(/do not apply/);
		expect(await appointments(s.t)).toEqual([]);
		const { appointmentId } = await admin.mutation(create, { ...input, intakeAnswers: route });
		const details = await admin.query(api.services.intake.appointmentDetails, { appointmentId });
		expect(details?.bookingAnswers).toEqual(route);
		expect((await appointments(s.t))[0].intakeRevision).toBe(details?.snapshot.revision);
	});

	it('uses contact only until a preset is published and asks for a new quote after publication', async () => {
		const s = await setup();
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { slug: 'airport-transfer' }));
		const service = { serviceSlug: 'airport-transfer' };
		await expect(prepare(s, service)).resolves.toMatchObject({ guestName: 'Rugby' });
		await enableIntake(await asDesk(s.t), s.serviceId, transfer);
		const confirm = internal.services.serviceBookings.confirmChatServiceBooking;
		await expect(s.t.mutation(confirm, { sessionId: s.sessionId }))
			.resolves.toMatchObject({ error: expect.stringContaining('service details changed') });
		expect(await appointments(s.t)).toEqual([]);
	});

	it('requires pickup in chat and returns the same answer record on repeated confirmation', async () => {
		const s = await setup();
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { slug: 'airport-transfer' }));
		await enableIntake(await asDesk(s.t), s.serviceId, transfer);
		const serviceSlug = 'airport-transfer';
		const confirm = () => s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		await expect(prepare(s, { serviceSlug, intakeAnswers: { party: 2, drop: route.drop, airport: false } })).resolves.toMatchObject({ error: expect.stringContaining('Pickup point') });
		await expect(confirm()).rejects.toThrow('No prepared service booking');
		const proposal = await prepare(s, { serviceSlug, intakeAnswers: route });
		expect(proposal).toMatchObject({ bookedQuestions: expect.arrayContaining([{ label: 'Pickup point', value: route.pickup }]) });
		const booked = await confirm();
		if (!('appointmentId' in booked) || !booked.appointmentId) throw new Error('Expected confirmation');
		await expect(confirm()).resolves.toMatchObject({ appointmentId: booked.appointmentId, alreadyConfirmed: true });
		const rows = await s.t.run(ctx => ctx.db.query('appointmentIntakeAnswers').take(10));
		expect(rows).toMatchObject([{ appointmentId: booked.appointmentId, bookingAnswers: route }]);
	});

	it.each([false, true])('checks legacy quotes against effective intake (published profile: %s)', async enabled => {
		const s = await setup();
		await prepare(s);
		await s.t.run(async ctx => {
			const quote = (await ctx.db.get(s.sessionId))?.pendingServiceQuotes?.items[0];
			if (!quote) throw new Error('Expected a prepared quote');
			const { intakeRevision, intakeProposalId, ...historical } = quote;
			void intakeRevision;
			void intakeProposalId;
			await ctx.db.patch(s.serviceId, { slug: 'airport-transfer' });
			// A legacy single quote, stored before lists existed.
			await ctx.db.patch(s.sessionId, { pendingServiceQuotes: undefined, pendingServiceQuote: { ...historical, serviceSlug: 'airport-transfer' } });
		});
		const confirm = internal.services.serviceBookings.confirmChatServiceBooking;
		if (enabled) {
			await enableIntake(await asDesk(s.t), s.serviceId, transfer);
			await expect(s.t.mutation(confirm, { sessionId: s.sessionId }))
				.resolves.toMatchObject({ error: expect.stringContaining('service details changed') });
			expect(await appointments(s.t)).toEqual([]);
			return;
		}
		await expect(s.t.mutation(confirm, { sessionId: s.sessionId })).resolves.toMatchObject({ alreadyConfirmed: false });
		const [appointment] = await appointments(s.t);
		expect(appointment.intakeRevision).toBeUndefined();
		expect(await s.t.run(ctx => ctx.db.query('appointmentIntakeAnswers').take(10))).toEqual([]);
	});

	it('reuses the agreed chat contact and keeps transfer and dinner answers distinct', async () => {
		const s = await setup('facebook');
		const chefId = await s.t.run(async ctx => {
			const service = await ctx.db.get(s.serviceId);
			if (!service) throw new Error('Missing fixture service');
			const { _id, _creationTime, ...copy } = service;
			void _id;
			void _creationTime;
			await ctx.db.patch(s.serviceId, { slug: 'airport-transfer', name: 'Airport transfer' });
			return ctx.db.insert('services', { ...copy, slug: 'private-chef-dinner', name: 'Private chef dinner',
				options: [{ durationMin: 60, price: 200000 }, { durationMin: 90, price: 280000 }],
			});
		});
		const admin = await asDesk(s.t);
		await enableIntake(admin, s.serviceId, transfer);
		await enableIntake(admin, chefId, { diners: 'required', villa: 'required' });
		const confirm = () => s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		await prepare(s, { serviceSlug: 'airport-transfer', guestPhone: '0812345678', intakeAnswers: route });
		await confirm();
		// A confirmed quote stored before this field was introduced still retains its contact
		// when the concierge invalidates the quote before asking for a new duration.
		await s.t.run(ctx => ctx.db.patch(s.sessionId, { confirmedServiceContact: undefined }));
		await s.t.mutation(internal.bookings.bookings.invalidateChatProposal, { sessionId: s.sessionId, kind: 'service' });
		const chef = { serviceSlug: 'private-chef-dinner', time: '16:00' };
		await expect(prepare(s, chef)).resolves.toMatchObject({ needsDuration: true });
		await expect(prepare(s, { ...chef, durationMin: 60, guestName: 'Different guest' }))
			.resolves.toMatchObject({ error: expect.stringContaining('phone number') });
		await expect(prepare(s, { ...chef, durationMin: 60, intakeAnswers: { diners: 5 } }))
			.resolves.toMatchObject({ error: expect.stringContaining('Villa or meeting location') });
		const dinner = { diners: 5, villa: 'Pool villa' };
		await expect(prepare(s, { ...chef, durationMin: 60, intakeAnswers: dinner }))
			.resolves.toMatchObject({ guestPhone: '0812345678' });
		await confirm();
		const rows = await s.t.run(ctx => ctx.db.query('appointmentIntakeAnswers').take(10));
		expect(rows.map(row => row.bookingAnswers)).toEqual([route, dinner]);
	});

	it('limits the fulfillment projection to the currently assigned account', async () => {
		const s = await setup('whatsapp', true);
		const admin = await asDesk(s.t);
		const employee = await asTestOwner(s.t, { email: 'driver@example.com', emailVerified: true });
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { slug: 'airport-transfer' }));
		await enableIntake(admin, s.serviceId, { ...transfer, seat: 'required' }, { seat: 'deskBeforeService' });
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, {
			serviceId: s.serviceId, staffId: s.staffId, start: at('14:00'), guestName: 'Rugby', guestPhone: '0812345678', intakeAnswers: route,
		});
		const assigned = api.services.intake.assignedFulfillment;
		await admin.mutation(api.services.intake.setFulfillmentAccount, { staffId: s.staffId, email: 'driver@example.com' });
		expect(await admin.query(assigned, { appointmentId })).toBeNull();
		const details = await employee.query(assigned, { appointmentId });
		expect(details?.answers).toContainEqual({ key: 'pickup', label: 'Pickup point', value: route.pickup });
		expect(details).not.toHaveProperty('guestPhone');
		const list = api.services.intake.listAssignedFulfillment;
		expect(await admin.query(list, {})).toBeNull();
		await expect(employee.query(list, {})).resolves.toMatchObject([{ id: appointmentId, status: 'booked' }]);
		expect(details?.pending).not.toContain('Child seat request');
		const status = api.services.commands.updateAppointmentStatus.updateAppointmentStatus;
		await expect(admin.mutation(status, { appointmentId, status: 'completed' })).rejects.toThrow('Child seat request');
		await admin.mutation(status, { appointmentId, status: 'arrived' });
		await expect(employee.query(list, {})).resolves.toMatchObject([{ id: appointmentId, status: 'arrived' }]);
		expect(await employee.query(assigned, { appointmentId })).not.toBeNull();
		await expect(admin.mutation(status, { appointmentId, status: 'in_service' })).rejects.toThrow('Child seat request');
		const correct = api.services.commands.correctAppointmentStatus.correctAppointmentStatus;
		await expect(admin.mutation(correct, { appointmentId, expectedRevision: 1, status: 'completed', effectiveAt: Date.now() })).rejects.toThrow('Child seat request');
		await admin.mutation(api.services.intake.saveBeforeServiceAnswers, { appointmentId, expectedRevision: 1, answers: { seat: 'Booster' } });
		expect((await admin.query(api.services.intake.appointmentDetails, { appointmentId }))?.beforeServiceAnswers).toEqual({ seat: 'Booster' });
		expect((await employee.query(assigned, { appointmentId }))?.answers.some(field => field.key === 'seat')).toBe(false);
		await admin.mutation(status, { appointmentId, status: 'in_service' });
		await expect(employee.query(list, {})).resolves.toMatchObject([{ id: appointmentId, status: 'in_service' }]);
		expect(await employee.query(assigned, { appointmentId })).not.toBeNull();
		await admin.mutation(api.services.intake.setFulfillmentAccount, { staffId: s.staffId, email: null });
		expect(await employee.query(assigned, { appointmentId })).toBeNull();
		expect(await employee.query(list, {})).toBeNull();
		await admin.mutation(status, { appointmentId, status: 'completed' });
		expect(await s.t.run(ctx => ctx.db.get(appointmentId))).toMatchObject({ status: 'completed' });
	});

	it('blocks in-place service switches when either activity has intake', async () => {
		const s = await setup();
		const admin = await asDesk(s.t);
		const targetId = await s.t.run(async ctx => {
			const other = await ctx.db.get(s.serviceId);
			if (!other) throw new Error('Missing service fixture');
			const { _id, _creationTime, ...copy } = other;
			void _id;
			void _creationTime;
			return ctx.db.insert('services', { ...copy, slug: 'airport-transfer', name: 'Airport transfer' });
		});
		const create = api.services.commands.createAppointment.createAppointment;
		const update = api.services.commands.updateAppointmentDetails.updateAppointmentDetails;
		const contact = { guestName: 'Rugby', guestPhone: '0812345678' };
		const { appointmentId } = await admin.mutation(create, { serviceId: s.serviceId, start: at('14:00'), ...contact });
		await enableIntake(admin, targetId, transfer);
		await expect(admin.mutation(update, { appointmentId, expectedRevision: 0, serviceId: targetId, ...contact })).rejects.toThrow('Cancel this appointment');
		const booked = await admin.mutation(create, { serviceId: targetId, start: at('16:00'), intakeAnswers: route, ...contact });
		await enableIntake(admin, targetId, {});
		await expect(admin.mutation(update, { appointmentId: booked.appointmentId, expectedRevision: 0, serviceId: s.serviceId, ...contact })).rejects.toThrow('Cancel this appointment');
		await expect(admin.query(api.services.intake.appointmentDetails, { appointmentId: booked.appointmentId }))
			.resolves.toMatchObject({ bookingAnswers: route });
	});

	it('lists and cancels only the web session’s own services when another session uses the same phone', async () => {
		const s = await setup('web');
		const guestPhone = '0812345678';
		const secondSession = await s.t.run(async ctx => {
			await ctx.db.patch(s.sessionId, { visitorPhone: guestPhone });
			return ctx.db.insert('conversations', { channel: 'web', visitorId: 'another', visitorPhone: guestPhone, createdAt: Date.now() });
		});
		const service = internal.services.serviceBookings;
		await prepare(s, { guestPhone });
		const first = await s.t.mutation(service.confirmChatServiceBooking, { sessionId: s.sessionId });
		if (!('confirmationCode' in first) || !first.confirmationCode) throw new Error('Expected confirmation');
		await s.t.mutation(service.prepareChatServiceBooking, { ...request, time: '16:00', guestPhone, sessionId: secondSession });
		const second = await s.t.mutation(service.confirmChatServiceBooking, { sessionId: secondSession });
		if (!('appointmentId' in second) || !second.appointmentId) throw new Error('Expected confirmation');
		// Fixture IDs end in their table name, so set a distinct public reference.
		const foreignReference = 'SVC-2026-SECOND';
		await s.t.run(ctx => ctx.db.patch(second.appointmentId, { confirmationCode: foreignReference }));
		const visible = await s.t.query(service.listChatGuestServiceBookings, { sessionId: s.sessionId });
		expect(visible).toMatchObject([{ reference: first.confirmationCode }]);
		await expect(s.t.mutation(service.cancelChatServiceBooking, {
			sessionId: s.sessionId, reference: foreignReference, turnStartedAt: Date.now(),
		})).rejects.toThrow('No service booking with that reference');
	});

	it('books existing massage contact from web chat and collects pressure privately before treatment', async () => {
		const s = await setup('web');
		const admin = await asDesk(s.t);
		await enableIntake(admin, s.serviceId, { pressure: 'required' });
		await s.t.run(ctx => ctx.db.patch(s.sessionId, { visitorName: 'Rugby', visitorPhone: '0812345678' }));
		mockAi([{ name: 'prepare_service_booking', args: request }], []);
		const reply = await generateTestReply(s.t, { sessionId: s.sessionId, userMessage: 'Book Thai massage at 14:00 tomorrow', channel: 'web' });
		expect(reply.response).toContain('2,000');
		expect(reply.response).toContain('privately with the resort desk');
		mockAi([{ name: 'confirm_service_booking' }], []);
		await generateTestReply(s.t, { sessionId: s.sessionId, userMessage: 'yes', channel: 'web' });
		const [appointment] = await appointments(s.t);
		expect(appointment.guestPhone).toBe('0812345678');
		const detail = api.services.intake.appointmentDetails;
		const args = { appointmentId: appointment._id };
		expect(await admin.query(detail, args)).toMatchObject({ bookingAnswers: {}, revision: 1 });
		const save = api.services.intake.saveBeforeServiceAnswers;
		await admin.mutation(save, { ...args, expectedRevision: 1, answers: { pressure: 'Firm' } });
		await expect(admin.mutation(save, { ...args, expectedRevision: 1, answers: { pressure: 'Gentle' } })).rejects.toThrow('changed');
		expect(await admin.query(detail, args)).toMatchObject({ beforeServiceAnswers: { pressure: 'Firm' }, revision: 2 });
	});
});

describe('AI service booking', () => {
	it.each([false, true])('returns available choices for a removed duration (multiple options: %s)', async multipleOptions => {
		const s = await setup();
		const standard = { durationMin: 60, price: 200000 };
		const removed = { durationMin: 90, price: 260000 };
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { options: [standard, removed] }));
		expect(await prepare(s, { durationMin: 90 })).toMatchObject(removed);
		const options = multipleOptions ? [standard, { durationMin: 120, price: 320000 }] : [standard];
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { options }));
		const { serviceSlug, date, time } = request;
		const choice = { needsDuration: true, service: 'Thai massage', serviceSlug, currency: 'THB', options };
		expect(await s.t.query(internal.services.serviceBookings.checkServiceAvailability, { serviceSlug, date, time, durationMin: 90 })).toEqual(choice);
		expect(await prepare(s, { durationMin: 90 })).toEqual(choice);
		const session = await s.t.run(ctx => ctx.db.get(s.sessionId));
		expect(session?.pendingServiceQuotes).toBeUndefined();
	});

	it('asks for a duration, then quotes and confirms the chosen option', async () => {
		const s = await setup();
		const options = [{ durationMin: 60, price: 200000 }, { durationMin: 90, price: 260000 }];
		await prepare(s);
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { options }));
		const check = internal.services.serviceBookings.checkServiceAvailability;
		const time = { serviceSlug: request.serviceSlug, date, time: '10:45' };
		expect(await s.t.query(check, time)).toMatchObject({ needsDuration: true, options, currency: 'THB' });
		expect(await s.t.query(check, { ...time, durationMin: 90 })).toMatchObject({ available: false });
		expect(await prepare(s)).toMatchObject({ needsDuration: true, options });
		const confirm = internal.services.serviceBookings.confirmChatServiceBooking;
		await expect(s.t.mutation(confirm, { sessionId: s.sessionId })).rejects.toThrow('No prepared service booking');

		expect(await prepare(s, { durationMin: 90 })).toMatchObject({ durationMin: 90, price: 260000 });
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { options: [options[0], { durationMin: 90, price: 270000 }] }));
		expect(await s.t.mutation(confirm, { sessionId: s.sessionId })).toMatchObject({ error: expect.stringContaining('service details changed') });
		expect(await appointments(s.t)).toEqual([]);

		expect(await prepare(s, { durationMin: 90 })).toMatchObject({ durationMin: 90, price: 270000 });
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { options: [options[0]] }));
		expect(await s.t.mutation(confirm, { sessionId: s.sessionId })).toMatchObject({ error: expect.stringContaining('service details changed') });
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { options, durationMin: 90, price: 260000 }));
		await prepare(s, { durationMin: 90 });
		// Moving the default back leaves the quoted option valid.
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { durationMin: 60, price: 200000 }));
		expect(await s.t.mutation(confirm, { sessionId: s.sessionId })).toMatchObject({ durationMin: 90, price: 260000, alreadyConfirmed: false });
		expect(await s.t.mutation(confirm, { sessionId: s.sessionId })).toMatchObject({ durationMin: 90, alreadyConfirmed: true });
		expect(await appointments(s.t)).toMatchObject([{ start: at('14:00'), end: at('15:30'), blockedUntil: at('15:45'), price: 260000 }]);
	});

	it('passes the selected duration through the concierge and localizes quote and confirmation text', async () => {
		const s = await setup();
		await s.t.run(ctx => ctx.db.patch(s.serviceId, {
			options: [{ durationMin: 60, price: 200000 }, { durationMin: 90, price: 260000 }],
		}));
		const turn = (userMessage: string) => generateTestReply(s.t, {
			sessionId: s.sessionId, userMessage, channel: 'whatsapp', bookingFlow: true,
		});
		mockAi([{ name: 'check_service_availability', args: { serviceSlug: request.serviceSlug, date, time: request.time } }], []);
		const choice = await turn('ขอจองนวดไทย');
		expect(choice.response).toContain('สะดวกเลือกบริการกี่นาทีครับ');
		expect(choice.response).toContain('90 นาที · ฿2,600');

		mockAi([{ name: 'prepare_service_booking', args: { ...request, durationMin: 90 } }], []);
		const quote = await turn('ขอจองนวดไทย 90 นาที');
		expect(quote.response).toContain('90 นาที');
		expect(quote.response).toContain('฿2,600');
		vi.advanceTimersByTime(1000);
		mockAi([{ name: 'confirm_service_booking' }], []);
		const booked = await turn('ใช่');
		expect(booked.response).toContain('90 นาที');
		expect(booked.response).toContain('฿2,600');
		expect(await appointments(s.t)).toHaveLength(1);
	});

	it('reads one selected therapist and reuses the eligible roster when preparing a quote', async () => {
		const { t, staffId, serviceId, sessionId } = await setup();
		const staffIds = await t.run(async ctx => {
			const ids = [staffId];
			for (let i = 1; i < 20; i++) {
				ids.push(await ctx.db.insert('staff', {
					name: `Therapist ${i}`, role: 'Therapist', color: '#abc', status: 'active',
					workingHours: days.map(weekday => ({ weekday, start: '09:00', end: '18:00' })),
					breaks: [], createdAt: Date.now(), updatedAt: Date.now()
				}));
			}
			await ctx.db.patch(serviceId, { staffIds: ids });
			return ids;
		});
		const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com' });
		const slotsFunction = api.services.admin.findOpenSlots;
		const readSlots: (ctx: QueryCtx, args: FunctionArgs<typeof slotsFunction>) => Promise<FunctionReturnType<typeof slotsFunction>> = Reflect.get(findOpenSlots, '_handler');
		const measureSlots = (args: FunctionArgs<typeof slotsFunction>) => admin.run(async ctx => {
			const gets = vi.spyOn(ctx.db, 'get');
			const slots = await readSlots(ctx, args);
			const staffReads = gets.mock.calls.map(call => call[call.length - 1]).filter(id => staffIds.some(staff => staff === id));
			gets.mockRestore();
			return { slots, staffReads };
		});
		const all = await measureSlots({ serviceId, date });
		const selected = await measureSlots({ serviceId, date, staffId });
		expect(all.staffReads).toHaveLength(20);
		expect(selected.staffReads).toEqual([staffId]);
		expect(selected.slots).toEqual(all.slots
			.filter(slot => slot.staffIds.includes(staffId))
			.map(slot => ({ start: slot.start, staffIds: [staffId], autoStaffId: staffId })));

		const quoteFunction = internal.services.serviceBookings.prepareChatServiceBooking;
		const prepareQuote: (ctx: MutationCtx, args: FunctionArgs<typeof quoteFunction>) => Promise<FunctionReturnType<typeof quoteFunction>> = Reflect.get(prepareChatServiceBooking, '_handler');
		await t.run(async ctx => {
			const gets = vi.spyOn(ctx.db, 'get');
			const quote = await prepareQuote(ctx, { sessionId, ...request, staffPreference: 'Mali' });
			const staffReads = gets.mock.calls.map(call => call[call.length - 1]).filter(id => staffIds.some(staff => staff === id));
			gets.mockRestore();
			expect(quote).toMatchObject({ staff: 'Mali', time: '14:00' });
			expect(staffReads).toEqual(staffIds);
		});
	});

	it('never matches an anonymous admin appointment through an empty guest phone', async () => {
		const s = await setup();
		await s.t.run((ctx) => createAppointmentRecord(ctx, { serviceId: s.serviceId, staffId: s.staffId, start: at('09:00'), source: 'admin', guestName: '', guestPhone: '' }));
		expect(await s.t.query(internal.services.serviceBookings.listChatGuestServiceBookings, { sessionId: s.sessionId })).toEqual([]);
		await s.t.run((ctx) => ctx.db.patch(s.sessionId, { visitorPhone: ' ' }));
		expect(await s.t.query(internal.services.serviceBookings.listChatGuestServiceBookings, { sessionId: s.sessionId })).toEqual([]);
	});
	it('lists open local times, then prepares without creating an appointment', async () => {
		const s = await setup();
		const open = await s.t.query(internal.services.serviceBookings.checkServiceAvailability, { serviceSlug: request.serviceSlug, date, time: '14:00' });
		expect(open).toMatchObject({ available: true });
		const summary = await prepare(s);
		expect(summary).toMatchObject({ service: 'Thai massage', date, time: '14:00', price: 200000, staff: 'any available therapist/staff' });
		expect((await s.t.run(async (ctx) => ctx.db.get(s.sessionId)))?.pendingServiceQuotes?.items).toMatchObject([{ start: at('14:00'), guestPhone: '66956823432' }]);
		expect(await appointments(s.t)).toHaveLength(0);
	});

	it('says "not scheduled yet" rather than fully booked when nobody is rostered', async () => {
		const s = await setup();
		await s.t.run(async (ctx) => {
			await ctx.db.insert('staffDays', { staffId: s.staffId, date, shifts: [], breaks: [], updatedAt: Date.now() });
		});
		const unscheduled = await s.t.query(internal.services.serviceBookings.checkServiceAvailability, { serviceSlug: request.serviceSlug, date, time: '14:00' });
		expect(unscheduled).toMatchObject({ available: false, openTimes: [], scheduled: false, note: expect.stringContaining('not set yet') });
		expect(await prepare(s)).toMatchObject({ error: expect.stringContaining('not fully booked') });
		// Rostered but every slot taken is still "fully booked": no scheduled flag.
		await s.t.run(async (ctx) => {
			const row = await ctx.db.query('staffDays').first();
			await ctx.db.patch(row!._id, { shifts: [{ start: '09:00', end: '10:00' }] });
		});
		await s.t.run(async (ctx) => {
			await insertFixture(ctx, 'appointments', {
				serviceId: s.serviceId, staffId: s.staffId, start: at('09:00'), end: at('10:00'), blockedUntil: at('10:00'),
				guestName: 'A', guestPhone: '1', source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 100, currency: 'THB',
				confirmationCode: 'SVC-1', accessToken: 'x', createdAt: Date.now()
			});
		});
		const full = await s.t.query(internal.services.serviceBookings.checkServiceAvailability, { serviceSlug: request.serviceSlug, date });
		expect(full).toEqual({ service: 'Thai massage', date, openTimes: [] });
		expect(await prepare(s)).toMatchObject({ error: expect.stringContaining('just taken') });
	});

	it('distinguishes a day off for the requested therapist from an unrostered service', async () => {
		const s = await setup('whatsapp', true);
		await s.t.run(ctx => ctx.db.insert('staffDays', { staffId: s.staffId, date, shifts: [], breaks: [], updatedAt: Date.now() }));
		expect(await prepare(s, { staffPreference: 'Mali' })).toEqual({ error: expect.stringContaining('just taken'), alternatives: [] });
	});

	it('requires a fresh quote and confirms idempotently', async () => {
		const s = await setup();
		await expect(s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId })).rejects.toThrow('No prepared service booking');
		await prepare(s);
		await s.t.run(async (ctx) => {
			const session = await ctx.db.get(s.sessionId);
			const items = session!.pendingServiceQuotes!.items.map(item => ({ ...item, createdAt: Date.now() - 16 * 60_000 }));
			await ctx.db.patch(s.sessionId, { pendingServiceQuotes: { items } });
		});
		await expect(s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId })).rejects.toThrow('expired');
		expect(await appointments(s.t)).toHaveLength(0);
		await prepare(s);
		const first = await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		const second = await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		if (!('appointmentId' in first) || !('appointmentId' in second)) throw new Error('Expected confirmation');
		expect(second).toMatchObject({ appointmentId: first.appointmentId, alreadyConfirmed: true });
		expect(first.confirmationCode).toMatch(/^SVC-/);
		expect(await appointments(s.t)).toMatchObject([{ status: 'booked', paymentStatus: 'unpaid', source: 'whatsapp', staffId: s.staffId }]);
	});

	it('returns alternatives if a prepared slot was taken and creates nothing else', async () => {
		const s = await setup();
		await prepare(s);
		await s.t.run(async (ctx) => {
			await insertFixture(ctx, 'appointments', {
				serviceId: s.serviceId, staffId: s.staffId, start: at('14:00'), end: at('15:00'), blockedUntil: at('15:15'),
				guestName: 'Other', guestPhone: '000', source: 'admin', status: 'booked', paymentStatus: 'unpaid',
				price: 200000, currency: 'THB', confirmationCode: 'SVC-OTHER', accessToken: 'token', createdAt: Date.now()
			});
		});
		const result = await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		expect(result).toMatchObject({ error: expect.stringContaining('just taken'), alternatives: expect.any(Array) });
		if (!('error' in result)) throw new Error('Expected a conflict');
		expect(result.alternatives).toHaveLength(3);
		expect(await appointments(s.t)).toHaveLength(1);
	});

	it('blocks the staff member on a second booking', async () => {
		const s = await setup();
		await prepare(s);
		await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		const secondSession = await s.t.run(async (ctx) => ctx.db.insert('conversations', { guestTokenHash: fixtureGuestTokenHash,
			channel: 'whatsapp', visitorPhone: '66999999999', visitorId: 'second', createdAt: Date.now()
		}));
		const result = await s.t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, { sessionId: secondSession, ...request });
		expect(result).toMatchObject({ error: expect.stringContaining('just taken') });
		expect(await appointments(s.t)).toHaveLength(1);
	});

	it.each([['whatsapp', '66956823432'], ['whatsapp', '+66956823432'], ['web', '66956823432'], ['facebook', '66956823432']] as const)('only links a matching stay for a verified sender (%s, %s)', async (channel, guestPhone) => {
		const s = await setup(channel);
		const bookingId = await s.t.run(async (ctx) => {
			const propertyId = await ctx.db.insert('properties', {
				slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 100000, currency: 'THB', maxGuests: 2,
				bedrooms: 1, bathrooms: 1, area: 80, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
			});
			return await insertFixture(ctx, 'bookings', {
				propertyId, guestName: 'Rugby', guestPhone, checkIn: date, checkOut: '2026-09-27',
				guests: 1, nights: 2, subtotal: 200000, discountAmount: 0, total: 200000, currency: 'THB',
				paymentStatus: 'paid', status: 'confirmed', createdAt: Date.now()
			});
		});
		const summary = await prepare(s, { guestPhone: channel === 'whatsapp' ? 'ignored' : '66956823432' });
		expect(summary).toMatchObject({ guestPhone: '66956823432' });
		await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		const [booked] = await appointments(s.t);
		expect(booked.guestPhone).toBe('66956823432');
		expect(booked.bookingId).toBe(channel === 'whatsapp' ? bookingId : undefined);
	});

	it('lists upcoming service appointments and cancels only after a later turn, freeing the slot', async () => {
		const s = await setup();
		await prepare(s);
		const booked = await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		if (!('confirmationCode' in booked)) throw new Error('Expected confirmation');
		const listed = await s.t.query(internal.services.serviceBookings.listChatGuestServiceBookings, { sessionId: s.sessionId });
		expect(listed).toMatchObject([{ reference: booked.confirmationCode, service: 'Thai massage', date, time: '14:00', status: 'booked' }]);
		const args = { sessionId: s.sessionId, reference: booked.confirmationCode!, turnStartedAt: Date.now() };
		expect(await s.t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, args)).toMatchObject({ state: 'needs_confirmation' });
		expect(await s.t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, args)).toMatchObject({ state: 'needs_confirmation' });
		vi.advanceTimersByTime(1000);
		expect(await s.t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, { ...args, turnStartedAt: Date.now() })).toMatchObject({ state: 'cancelled' });
		const [cancelled] = await appointments(s.t);
		expect(cancelled).toMatchObject({ status: 'cancelled', cancelledBy: 'guest', cancelledAt: Date.now(), paymentStatus: 'unpaid', revision: 1 });
		const history = await s.t.run(async (ctx) => (await ctx.db.query('recordChanges').take(10)).flatMap(row => row.appointmentAudit ? [row.appointmentAudit] : []));
		expect(history).toHaveLength(2);
		expect(history[0]).toMatchObject({ appointmentId: cancelled._id, actor: 'system:whatsapp', changes: expect.arrayContaining([
			{ field: 'created', from: null, to: booked.confirmationCode }
		]) });
		expect(history[1]).toMatchObject({ appointmentId: cancelled._id, actor: 'guest', kind: 'cancelled', changes: expect.arrayContaining([
			{ field: 'status', from: 'booked', to: 'cancelled' },
			{ field: 'cancelledBy', from: null, to: 'guest' },
			{ field: 'cancelledAt', from: null, to: Date.now() }
		]) });
		expect(await s.t.query(internal.services.serviceBookings.checkServiceAvailability, { serviceSlug: request.serviceSlug, date, time: '14:00' })).toMatchObject({ available: true });
	});

	it('asks the guest to reconfirm cancellation after an admin reschedules the appointment', async () => {
		const s = await setup();
		await prepare(s);
		const booked = await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		if (!('confirmationCode' in booked)) throw new Error('Expected confirmation');
		const args = { sessionId: s.sessionId, reference: booked.confirmationCode!, turnStartedAt: Date.now() };
		expect(await s.t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, args)).toMatchObject({ state: 'needs_confirmation', time: '14:00' });
		const admin = await asTestOwner(s.t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
		const [appointment] = await appointments(s.t);
		await admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: appointment._id, expectedRevision: 0, staffId: s.staffId, start: at('16:00') });
		vi.advanceTimersByTime(1000);
		expect(await s.t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, { ...args, turnStartedAt: Date.now() })).toMatchObject({ state: 'needs_confirmation', time: '16:00' });
		expect((await appointments(s.t))[0]).toMatchObject({ status: 'booked', start: at('16:00') });
		vi.advanceTimersByTime(1000);
		expect(await s.t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, { ...args, turnStartedAt: Date.now() })).toMatchObject({ state: 'cancelled', time: '16:00' });
	});

	it('honours an active first-name preference and reports an unknown one', async () => {
		const s = await setup('facebook', true);
		const preferred = await prepare(s, { guestPhone: '0812345678', staffPreference: 'nOk' });
		expect(preferred).toMatchObject({ staff: 'Nok' });
		const confirmed = await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		expect(confirmed).toMatchObject({ staff: 'Nok' });
		// They asked for Nok by name: that is kept on the booking.
		const [kept] = await appointments(s.t);
		expect(kept).toMatchObject({ source: 'messenger', staffNameSnapshot: 'Nok Chan', askedStaffId: kept.staffId });
		const ignored = await prepare(s, { guestPhone: '0812345678', time: '16:00', staffPreference: 'Unknown' });
		expect(ignored).toMatchObject({ staff: 'any available therapist/staff', staffPreferenceIgnored: expect.stringContaining('Unknown') });
		// Nobody they could have: whoever it is with then was not asked for.
		await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		expect((await appointments(s.t)).map(one => one.askedStaffId)).toEqual([kept.staffId, undefined]);
	});

	it('prevents prepare and confirm in one AI turn, and get_my_bookings shows the service', async () => {
		const s = await setup();
		const results: string[] = [];
		mockAi([{ name: 'prepare_service_booking', args: request }, { name: 'confirm_service_booking' }], results);
		const proposal = await generateTestReply(s.t, { sessionId: s.sessionId, userMessage: 'Book Thai massage', channel: 'whatsapp', bookingFlow: true });
		expect(proposal.response).toContain('not confirmed yet');
		expect(proposal.response).toContain('Reply yes');
		expect(await appointments(s.t)).toHaveLength(0);
		await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		vi.unstubAllGlobals();
		const listing: string[] = [];
		mockAi([{ name: 'get_my_bookings' }], listing);
		const bookingList = await generateTestReply(s.t, { sessionId: s.sessionId, userMessage: 'What are my bookings?', channel: 'whatsapp', bookingFlow: true });
		expect(bookingList.response).toContain('status: booked');
		expect(bookingList.response).toContain('SVC-');
		const reference = (await appointments(s.t))[0].confirmationCode;
		vi.unstubAllGlobals();
		const firstCancel: string[] = [];
		mockAi([{ name: 'cancel_booking', args: { reference } }], firstCancel);
		const cancellationProposal = await generateTestReply(s.t, { sessionId: s.sessionId, userMessage: `Cancel ${reference}`, channel: 'whatsapp', bookingFlow: true });
		expect(cancellationProposal.response).toContain('not been cancelled yet');
		expect(cancellationProposal.response).toContain(reference);
		vi.advanceTimersByTime(1000);
		vi.unstubAllGlobals();
		const confirmedCancel: string[] = [];
		mockAi([{ name: 'cancel_booking', args: { reference } }], confirmedCancel);
		const cancelledReply = await generateTestReply(s.t, { sessionId: s.sessionId, userMessage: 'Yes, cancel it', channel: 'whatsapp', bookingFlow: true });
		expect(cancelledReply.response).toContain(`Booking cancelled.\n${reference}`);
		expect((await appointments(s.t))[0].status).toBe('cancelled');
	});

	it('clears the previous quote when a changed request fails', async () => {
		const s = await setup();
		await prepare(s);
		expect(await prepare(s, { time: '12:00' })).toMatchObject({ error: expect.any(String) });
		expect((await s.t.run(async (ctx) => ctx.db.get(s.sessionId)))?.pendingServiceQuotes).toBeUndefined();
		await expect(s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId })).rejects.toThrow(/No prepared/);
	});

	it('only links a villa stay that covers the service date', async () => {
		const s = await setup();
		await s.t.run(async (ctx) => {
			const propertyId = await ctx.db.insert('properties', {
				slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 100, currency: 'THB', maxGuests: 2,
				bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
			});
			await insertFixture(ctx, 'bookings', {
				propertyId, guestName: 'Rugby', guestPhone: '66956823432', checkIn: '2026-10-01', checkOut: '2026-10-05', guests: 2, nights: 4,
				subtotal: 100, discountAmount: 0, total: 100, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: Date.now()
			});
		});
		await prepare(s);
		await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		expect((await appointments(s.t))[0].bookingId).toBeUndefined();
	});

	it('refuses to cancel a paid service in chat', async () => {
		const s = await setup();
		await prepare(s);
		const confirmed = await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId });
		if (!('confirmationCode' in confirmed) || !confirmed.appointmentId) throw new Error('Expected a confirmed appointment');
		const { confirmationCode, appointmentId } = confirmed;
		await s.t.run(async (ctx) => ctx.db.patch(appointmentId, { paymentStatus: 'paid' }));
		await expect(s.t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, {
			sessionId: s.sessionId, reference: confirmationCode, turnStartedAt: Date.now()
		})).rejects.toThrow(/Paid services/);
	});

	it('does not let public callers mint or relabel messaging sessions', async () => {
		const s = await setup();
		await expect(s.t.mutation(api.messaging.chat.createSession, { channel: 'whatsapp' } as unknown as import('convex/server').FunctionArgs<typeof api.messaging.chat.createSession>)).rejects.toThrow();
		await expect(s.t.mutation(api.messaging.chat.identifyVisitor, { guestToken: fixtureGuestToken, sessionId: s.sessionId, phone: '66000000000', contactApp: 'whatsapp' })).rejects.toThrow(/INVALID_GUEST_TOKEN/);
	});
});


it('cannot confirm a service proposal that was replaced while the yes turn was running', async () => {
	const s = await setup(); await prepare(s);
	const expectedProposal = serviceProposalIdentity((await s.t.run(ctx => ctx.db.get(s.sessionId)))!);
	await prepare(s, { time: '15:00' });
	await expect(s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId, expectedProposal })).rejects.toThrow('proposal changed');
	expect(await appointments(s.t)).toHaveLength(0);
});

describe('verified web service attendance', () => {
	async function linkedGuest(s: Fixture, name: string, email: string) {
		const identity = { issuer: 'https://clerk.test', tokenIdentifier: `https://clerk.test|${email}`, subject: email, email, emailVerified: true };
		const guest = s.t.withIdentity(identity);
		const id = await s.t.run(ctx => ctx.db.insert('customers', {
			name, email, emailNormalized: email, phone: '0812345678',
			revision: 0, createdBy: 'test', createdAt: Date.now(), updatedAt: Date.now(),
		}));
		const account = await guest.mutation(api.pos.guestAccount.claim, {});
		expect(account.status).toBe('linked');
		if (account.status !== 'linked') throw new Error('Expected linked guest');
		return { guest, id, identity, serviceForMe: { email, linkedAt: account.linkedAt } };
	}

	async function proposed(s: Fixture) {
		const credentials = await s.t.mutation(api.messaging.chat.createSession, { channel: 'web' });
		const prepared = await s.t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, {
			...request, sessionId: credentials.sessionId, guestPhone: '0812345678',
		});
		expect(prepared).toMatchObject({ service: 'Thai massage' });
		const expectedProposal = serviceProposalIdentity((await s.t.run(ctx => ctx.db.get(credentials.sessionId)))!);
		expect(expectedProposal).toBeTruthy();
		return { credentials, expectedProposal };
	}

	async function turn(s: Fixture, credentials: Awaited<ReturnType<typeof proposed>>['credentials'], sender: Pick<Fixture['t'], 'mutation'>, serviceForMe?: { email: string; linkedAt: number }) {
		const { eventId } = await sender.mutation(api.messaging.chat.sendMessage, {
			...credentials, clientMessageId: 'attendee-confirm-0001', content: 'Yes, book the massage', serviceForMe,
		});
		const claimToken = 'service-attendee-test';
		expect(await s.t.mutation(internal.messaging.worker.claim, { eventId, token: claimToken })).toMatchObject({ claimToken });
		return { eventId, claimToken, key: 'service-confirm', name: 'confirm_service_booking' };
	}

	it('puts the self-confirmed booking in the linked guest’s service history', async () => {
		const s = await setup('web');
		const self = await linkedGuest(s, 'Rugby', 'guest@example.com');
		const other = await linkedGuest(s, 'Other Guest', 'other@example.com');
		const { credentials, expectedProposal } = await proposed(s);
		expect(await s.t.query(api.messaging.chat.getSession, credentials)).toMatchObject({ pendingServiceConfirmation: true });
		const durableTool = await turn(s, credentials, self.guest, self.serviceForMe);
		const confirmed = await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: credentials.sessionId, expectedProposal, durableTool });
		expect(confirmed).toHaveProperty('appointmentId');
		expect(await s.t.query(api.messaging.chat.getSession, credentials)).toMatchObject({ pendingServiceConfirmation: false });
		const [stored] = await appointments(s.t);
		expect(stored).toMatchObject({ attendeeId: self.id, guestPhone: '0812345678', source: 'web' });
		const key = `service:${stored._id}`;
		expect(await self.guest.query(api.pos.guestAccount.booking, { key })).toMatchObject({ row: { title: 'Thai massage' } });
		expect(await other.guest.query(api.pos.guestAccount.booking, { key })).toBeNull();
		const replay = await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: credentials.sessionId, expectedProposal, durableTool });
		expect(replay).toEqual(confirmed);
		expect(await appointments(s.t)).toHaveLength(1);
	});

	it('links the verified guest only to the family item booked under their own name', async () => {
		const s = await setup('web', true);
		const self = await linkedGuest(s, 'Rugby', 'guest@example.com');
		const credentials = await s.t.mutation(api.messaging.chat.createSession, { channel: 'web' });
		await s.t.run(ctx => ctx.db.patch(credentials.sessionId, { visitorName: 'Rugby' }));
		const add = (guestName: string) => s.t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, { ...request, guestName, sessionId: credentials.sessionId, guestPhone: '0812345678' });
		await add(' rugby ');
		expect(await add('Kid')).toMatchObject({ items: [{}, { guestName: 'Kid' }] });
		const expectedProposal = serviceProposalIdentity((await s.t.run(ctx => ctx.db.get(credentials.sessionId)))!);
		const durableTool = await turn(s, credentials, self.guest, self.serviceForMe);
		expect(await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: credentials.sessionId, expectedProposal, durableTool }))
			.toMatchObject({ items: [{ guestName: 'rugby' }, { guestName: 'Kid' }] });
		const rows = await appointments(s.t);
		expect(rows.find(row => row.guestName === 'rugby')?.attendeeId).toBe(self.id);
		expect(rows.find(row => row.guestName === 'Kid')?.attendeeId).toBeUndefined();
	});

	it.each(['no consent', 'anonymous', 'unverified', 'wrong account', 'revoked before commit'] as const)(
		'keeps the booking available without linking history for %s',
		async (mode) => {
			const s = await setup('web');
			const self = await linkedGuest(s, 'Rugby', 'guest@example.com');
			const other = await linkedGuest(s, 'Other Guest', 'other@example.com');
			const { credentials, expectedProposal } = await proposed(s);
			await s.t.mutation(api.messaging.chat.identifyVisitor, { ...credentials, email: self.serviceForMe.email, phone: '0812345678' });
			const sender = mode === 'anonymous' ? s.t : mode === 'unverified' ? s.t.withIdentity({ ...self.identity, emailVerified: false }) : mode === 'wrong account' ? other.guest : self.guest;
			const durableTool = await turn(s, credentials, sender, mode === 'no consent' ? undefined : self.serviceForMe);
			if (mode === 'revoked before commit') {
				await s.t.run(async ctx => {
					const binding = await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', self.id)).unique();
					if (binding) await ctx.db.delete(binding._id);
				});
			}
			await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: credentials.sessionId, expectedProposal, durableTool });
			const [stored] = await appointments(s.t);
			expect(stored).toMatchObject({ guestEmail: self.serviceForMe.email, guestPhone: '0812345678', source: 'web' });
			expect(stored.attendeeId).toBeUndefined();
			expect(await self.guest.query(api.pos.guestAccount.booking, { key: `service:${stored._id}` })).toBeNull();
		},
	);

	it('requires staff evidence for existing bookings and revokes the former guest’s account access on reassignment', async () => {
		const s = await setup();
		const self = await linkedGuest(s, 'Rugby', 'guest@example.com');
		const other = await linkedGuest(s, 'Other Guest', 'other@example.com');
		const admin = await asTestOwner(s.t, { email: 'desk@example.com', emailVerified: true });
		const { appointmentId } = await admin.mutation(api.services.commands.createAppointment.createAppointment, {
			serviceId: s.serviceId, start: at('14:00'), guestName: 'Rugby', guestPhone: '0812345678', guestEmail: self.serviceForMe.email,
		});
		const key = `service:${appointmentId}`;
		await s.t.run(ctx => ctx.db.patch(appointmentId, { reportCustomerId: self.id }));
		expect(await self.guest.query(api.pos.guestAccount.booking, { key })).toBeNull();
		const link = api.services.commands.setAppointmentAttendee.setAppointmentAttendee;
		const selected = { appointmentId, expectedRevision: 0, customerId: self.id, reason: 'Verified attendee at the resort desk' };
		await expect(self.guest.mutation(link, selected)).rejects.toThrow('Not authorized');
		await expect(admin.mutation(link, { ...selected, reason: ' ' })).rejects.toThrow('Record how you verified');
		await admin.mutation(link, selected);
		expect(await self.guest.query(api.pos.guestAccount.booking, { key })).not.toBeNull();
		await expect(admin.mutation(link, { ...selected, customerId: other.id })).rejects.toThrow('appointment changed');
		await admin.mutation(link, { ...selected, expectedRevision: 1, customerId: other.id, reason: 'Confirmed actual attendee after checking resort record' });
		expect(await self.guest.query(api.pos.guestAccount.booking, { key })).toBeNull();
		expect(await self.guest.query(api.pos.guestBookingActions.bookingActions, { key })).toBeNull();
		expect(await other.guest.query(api.pos.guestAccount.booking, { key })).not.toBeNull();
		await admin.mutation(link, { ...selected, expectedRevision: 2, customerId: null, reason: 'Removed disputed attendee link' });
		expect(await other.guest.query(api.pos.guestAccount.booking, { key })).toBeNull();
		await s.t.run(ctx => ctx.db.patch(appointmentId, { restoredCoverageAt: Date.now() }));
		await expect(admin.mutation(link, { ...selected, expectedRevision: 3 })).rejects.toThrow('package session in Checkout');
		const history = await s.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', appointmentId)).take(10));
		expect(history).toEqual(expect.arrayContaining([
			expect.objectContaining({ reason: selected.reason, after: { attendeeId: self.id } }),
		]));
	});
});

describe('family service lists', () => {
	const confirm = (s: Fixture, extra = {}) => s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId: s.sessionId, ...extra });
	const listOf = async (s: Fixture) => (await s.t.run(ctx => ctx.db.get(s.sessionId)))?.pendingServiceQuotes;
	const block = (s: Fixture, staffId: Fixture['staffId'], time: string, code: string) => s.t.run(ctx => insertFixture(ctx, 'appointments', {
		serviceId: s.serviceId, staffId, start: at(time), end: at(time) + 60 * 60_000, blockedUntil: at(time) + 75 * 60_000,
		guestName: 'Other', guestPhone: '000', source: 'admin', status: 'booked', paymentStatus: 'unpaid',
		price: 200000, currency: 'THB', confirmationCode: code, accessToken: code, createdAt: Date.now()
	}));
	const otherStaff = (s: Fixture) => s.t.run(async ctx => (await ctx.db.get(s.serviceId))!.staffIds.find(id => id !== s.staffId)!);

	it('reads back every item with the total and books all of them with one yes', async () => {
		const s = await setup('whatsapp', true);
		await prepare(s, { guestName: 'Mom' });
		await prepare(s, { guestName: 'Dad' });
		const summary = await prepare(s, { guestName: 'Kid', time: '15:30' });
		expect(summary).toMatchObject({
			items: [{ item: 1, guestName: 'Mom', time: '14:00' }, { item: 2, guestName: 'Dad', time: '14:00' }, { item: 3, guestName: 'Kid', time: '15:30' }],
			guestPhone: '66956823432', currency: 'THB', total: 600000
		});
		expect(await appointments(s.t)).toHaveLength(0);
		const booked = await confirm(s);
		if (!('items' in booked)) throw new Error('Expected a list confirmation');
		expect(booked).toMatchObject({ total: 600000, alreadyConfirmed: false });
		expect(booked.items.map(item => item.confirmationCode)).toEqual([expect.stringMatching(/^SVC-/), expect.stringMatching(/^SVC-/), expect.stringMatching(/^SVC-/)]);
		const rows = await appointments(s.t);
		expect(rows).toHaveLength(3);
		const [mom, dad] = rows.filter(row => row.start === at('14:00'));
		// Overlapping items get different staff.
		expect(mom.staffId).not.toBe(dad.staffId);
		// Not attached to a stay: one order per appointment.
		const orders = await s.t.run(ctx => ctx.db.query('orders').take(10));
		expect(orders.map(order => order.appointmentId).sort()).toEqual(rows.map(row => row._id).sort());
		const replay = await confirm(s);
		expect(replay).toMatchObject({ alreadyConfirmed: true, items: booked.items.map(({ appointmentId }) => ({ appointmentId })) });
		expect(await appointments(s.t)).toHaveLength(3);
	});

	it('books nothing when one item was taken and offers alternatives for that item only', async () => {
		const s = await setup('whatsapp', true);
		await prepare(s, { guestName: 'Mom' });
		await prepare(s, { guestName: 'Dad' });
		await prepare(s, { guestName: 'Kid', time: '16:00' });
		await block(s, s.staffId, '16:00', 'SVC-A');
		await block(s, await otherStaff(s), '16:00', 'SVC-B');
		const result = await confirm(s);
		expect(result).toMatchObject({ error: expect.stringContaining('just taken'), failedItem: 3, guestName: 'Kid', nothingBooked: true, alternatives: expect.any(Array) });
		if (!('alternatives' in result)) throw new Error('Expected alternatives');
		expect(result.alternatives.length).toBeGreaterThan(0);
		expect(result.alternatives).not.toContain('16:00');
		expect((await appointments(s.t)).map(row => row.confirmationCode).sort()).toEqual(['SVC-A', 'SVC-B']);
		// The earlier items' rate-limit counts and orders rolled back with them.
		expect((await s.t.run(ctx => ctx.db.query('rateLimits').take(10))).filter(row => row.key.startsWith('service-booking'))).toEqual([]);
		expect(await s.t.run(ctx => ctx.db.query('orders').take(10))).toEqual([]);
		expect((await listOf(s))?.items).toHaveLength(3);
		// Fixing only the failed item lets the same list book.
		expect(await prepare(s, { action: 'change', item: 3, guestName: 'Kid', time: result.alternatives[0] })).toMatchObject({ items: [{}, {}, { guestName: 'Kid', time: result.alternatives[0] }] });
		expect(await confirm(s)).toMatchObject({ items: [{}, {}, {}], alreadyConfirmed: false });
	});

	it('refuses the whole list when overlapping items have only one qualified person', async () => {
		const s = await setup();
		await prepare(s, { guestName: 'Mom' });
		expect(await prepare(s, { guestName: 'Dad' })).toMatchObject({ items: [{ guestName: 'Mom' }, { guestName: 'Dad' }] });
		expect(await confirm(s)).toMatchObject({ error: expect.stringContaining('just taken'), failedItem: 2, guestName: 'Dad', nothingBooked: true });
		expect(await appointments(s.t)).toEqual([]);
	});

	it('books an item with a preferred person before an overlapping item anyone can take', async () => {
		const s = await setup('whatsapp', true);
		// Listed first, Mom would take Mali (the least busy, first by name) and leave Dad's preferred Mali taken.
		await prepare(s, { guestName: 'Mom' });
		expect(await prepare(s, { guestName: 'Dad', staffPreference: 'Mali' })).toMatchObject({ items: [{ staff: 'any available therapist/staff' }, { staff: 'Mali' }] });
		expect(await confirm(s)).toMatchObject({ items: [{ item: 1, guestName: 'Mom', staff: 'Nok' }, { item: 2, guestName: 'Dad', staff: 'Mali' }], alreadyConfirmed: false });
	});

	it('starts a new list instead of reviving an expired one', async () => {
		const s = await setup();
		await prepare(s, { guestName: 'Mom' });
		await s.t.run(async ctx => {
			const items = (await ctx.db.get(s.sessionId))!.pendingServiceQuotes!.items.map(item => ({ ...item, createdAt: Date.now() - 16 * 60_000 }));
			await ctx.db.patch(s.sessionId, { pendingServiceQuotes: { items } });
		});
		const fresh = await prepare(s, { guestName: 'Dad', time: '16:00' });
		expect(fresh).toMatchObject({ guestName: 'Dad', time: '16:00' });
		expect(fresh).not.toHaveProperty('items');
		expect((await listOf(s))?.items).toMatchObject([{ guestName: 'Dad' }]);
		expect(await prepare(s, { action: 'remove', item: 2 })).toMatchObject({ error: 'Choose an item number from 1 to 1.' });
	});

	it('changes, removes and reviews items, and refuses a yes after the list changed unseen', async () => {
		const s = await setup('whatsapp', true);
		await prepare(s, { guestName: 'Mom' });
		await prepare(s, { guestName: 'Dad', time: '15:00' });
		expect(await prepare(s, { action: 'change', item: 2, guestName: 'Dad', time: '16:00' })).toMatchObject({ items: [{ guestName: 'Mom' }, { guestName: 'Dad', time: '16:00' }] });
		expect(await prepare(s, { action: 'change', item: 3 })).toMatchObject({ error: 'Choose an item number from 1 to 2.' });
		// A failed change marks the list for review instead of discarding it.
		expect(await listOf(s)).toMatchObject({ reviewRequired: true });
		await expect(confirm(s)).rejects.toThrow('action "review"');
		expect(await prepare(s, { action: 'review' })).toMatchObject({ items: [{ guestName: 'Mom' }, { guestName: 'Dad' }] });
		// Removing down to one item reads exactly like a single booking.
		const single = await prepare(s, { action: 'remove', item: 1 });
		expect(single).toMatchObject({ service: 'Thai massage', guestName: 'Dad', time: '16:00', price: 200000 });
		expect(single).not.toHaveProperty('items');
		await s.t.mutation(internal.bookings.bookings.invalidateChatProposal, { sessionId: s.sessionId, kind: 'service' });
		await expect(confirm(s)).rejects.toThrow('action "review"');
		expect(await prepare(s, { action: 'remove', item: 1 })).toMatchObject({ items: [] });
		expect(await listOf(s)).toBeUndefined();
		await expect(confirm(s)).rejects.toThrow('No prepared service booking');
	});

	it('keeps a single booking changing in place when the same guest prepares the same service again', async () => {
		const s = await setup();
		await prepare(s);
		const moved = await prepare(s, { time: '15:00' });
		expect(moved).toMatchObject({ service: 'Thai massage', time: '15:00', guestName: 'Rugby', guestPhone: '66956823432' });
		expect(moved).not.toHaveProperty('items');
		expect((await listOf(s))?.items).toHaveLength(1);
		expect(await confirm(s)).toMatchObject({ service: 'Thai massage', time: '15:00', alreadyConfirmed: false });
	});

	it('still confirms a legacy single quote stored before lists', async () => {
		const s = await setup();
		await prepare(s);
		await s.t.run(async ctx => {
			const [quote] = (await ctx.db.get(s.sessionId))!.pendingServiceQuotes!.items;
			await ctx.db.patch(s.sessionId, { pendingServiceQuotes: undefined, pendingServiceQuote: quote });
		});
		const expectedProposal = serviceProposalIdentity((await s.t.run(ctx => ctx.db.get(s.sessionId)))!);
		const booked = await confirm(s, { expectedProposal });
		expect(booked).toMatchObject({ service: 'Thai massage', time: '14:00', alreadyConfirmed: false });
		const session = await s.t.run(ctx => ctx.db.get(s.sessionId));
		expect(session?.pendingServiceQuote).toBeUndefined();
		expect(session?.pendingServiceQuotes?.items).toMatchObject([{ appointmentId: expect.any(String) }]);
		expect(await confirm(s)).toMatchObject({ alreadyConfirmed: true });
		expect(await appointments(s.t)).toHaveLength(1);
	});

	it('allows at most six items', async () => {
		const s = await setup('whatsapp', true);
		const times = ['09:00', '09:00', '10:30', '10:30', '13:00', '13:00'];
		for (const [index, time] of times.entries()) await prepare(s, { guestName: `Guest ${index + 1}`, time });
		expect(await prepare(s, { guestName: 'Guest 7', time: '15:00' })).toMatchObject({ error: expect.stringContaining('At most 6') });
		expect((await listOf(s))?.items).toHaveLength(6);
		expect(await prepare(s, { action: 'review' })).toMatchObject({ items: times.map(time => ({ time })), total: 1200000 });
		// Six appointments fit the default service budget (20 per guest an hour).
		expect(await confirm(s)).toMatchObject({ items: times.map(time => ({ time })), total: 1200000, alreadyConfirmed: false });
		expect(await appointments(s.t)).toHaveLength(6);
	});

	it('refuses a whole list that exceeds the guest\'s hourly service budget and creates nothing', async () => {
		const s = await setup('whatsapp', true);
		const admin = await asTestOwner(s.t, { email: 'desk@example.com', emailVerified: true });
		await admin.mutation(api.settings.settings.update, { bookingRules: { guestBookingsPerHour: 3 } });
		for (const [index, time] of ['09:00', '09:00', '10:30', '10:30'].entries()) await prepare(s, { guestName: `Guest ${index + 1}`, time });
		// Each appointment spends one booking: the fourth is refused, and the first three roll back with it.
		await expect(confirm(s)).rejects.toThrow('Too many requests');
		expect(await appointments(s.t)).toEqual([]);
		expect(await s.t.run(ctx => ctx.db.query('orders').take(10))).toEqual([]);
		expect((await s.t.run(ctx => ctx.db.query('rateLimits').take(10))).filter(row => row.key.startsWith('service-booking'))).toEqual([]);
		// Dropping one item brings the list within the budget.
		await prepare(s, { action: 'remove', item: 4 });
		expect(await confirm(s)).toMatchObject({ items: [{}, {}, {}], alreadyConfirmed: false });
	});
});
