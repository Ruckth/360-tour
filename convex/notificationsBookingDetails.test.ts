// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { whatsappReady } from './notifications/private/whatsappReady';
import schema from './schema';
import { resortDateTime } from './shared/time';
import { fixtureGuestToken, fixtureGuestTokenHash } from './testing/fixtures.test-support';
import { asTestOwner } from './testing/staff.test-support';

vi.mock('./notifications/private/whatsappReady', () => ({ whatsappReady: vi.fn(async () => false) }));

const modules = import.meta.glob('./**/*.ts');
const now = Date.parse('2026-11-09T03:00:00Z');
const email = 'desk@example.com';
const phone = '+66810000001';
const otherPhone = '+66810000002';
const stay = { propertySlug: 'pool-villa', checkIn: '2026-12-10', checkOut: '2026-12-12', guests: 2 };
const web = { ...stay, guestName: 'Example Guest', guestEmail: 'guest@example.com', guestPhone: phone };
const desk = { ...stay, guestName: 'Example Guest', guestPhone: phone };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); vi.mocked(whatsappReady).mockResolvedValue(false); });
afterEach(() => { vi.useRealTimers(); });
const ready = () => vi.mocked(whatsappReady).mockResolvedValue(true);

async function setup() {
	const t = convexTest(schema, modules);
	const days = [0, 1, 2, 3, 4, 5, 6];
	const ids = await t.run(async (ctx) => {
		await ctx.db.insert('properties', { slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 100000, currency: 'THB', maxGuests: 4, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
		const staffId = await ctx.db.insert('staff', { name: 'Example Therapist', role: 'Therapist', color: '#abc', status: 'active',
			workingHours: days.map((weekday) => ({ weekday, start: '09:00', end: '18:00' })), breaks: [], createdAt: now, updatedAt: now });
		const serviceId = await ctx.db.insert('services', { slug: 'thai-massage', name: 'Thai massage', description: 'One hour', category: 'Wellness',
			durationMin: 60, bufferMin: 15, price: 200000, currency: 'THB', staffIds: [staffId], status: 'active', createdAt: now, updatedAt: now });
		return { staffId, serviceId };
	});
	const admin = await asTestOwner(t, { emailVerified: true, email, tokenIdentifier: 'desk' });
	const chat = (extra: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert('conversations', { guestTokenHash: fixtureGuestTokenHash, channel: 'web', visitorId: 'guest', createdAt: now, ...extra }));
	const says = (sessionId: Id<'conversations'>, content: string) => t.run((ctx) => ctx.db.insert('messages', { sessionId, role: 'user', content, timestamp: now }));
	const booking = (id: Id<'bookings'>) => t.run(async (ctx) => (await ctx.db.get(id))!);
	const appointment = (id: Id<'appointments'>) => t.run(async (ctx) => (await ctx.db.get(id))!);
	const bookings = () => t.run((ctx) => ctx.db.query('bookings').take(10));
	const visit = (extra: Record<string, unknown> = {}) => admin.mutation(api.services.commands.createAppointment.createAppointment, {
		serviceId: ids.serviceId, staffId: ids.staffId, start: resortDateTime('2026-11-20', '10:00'), guestName: 'Example Guest', guestPhone: phone, ...extra,
	});
	return { t, admin, chat, says, booking, appointment, bookings, visit, ...ids };
}

describe('the online stay form', () => {
	it('saves the zone and the site language, and no WhatsApp yes while it is not ready', async () => {
		const s = await setup();
		const made = await s.t.mutation(api.bookings.bookings.create, { ...web, acceptedTerms: await terms(s, 'de'), guestTimeZone: 'Europe/Berlin', whatsappUpdates: true });
		const row = await s.booking(made.bookingId);
		expect(row).toMatchObject({ guestTimeZone: 'Europe/Berlin', guestLocale: 'de' });
		expect(row.whatsappUpdates).toBeUndefined();
	});

	it('saves a ticked yes once WhatsApp is ready, without touching marketing consents', async () => {
		ready();
		const s = await setup();
		const made = await s.t.mutation(api.bookings.bookings.create, { ...web, whatsappUpdates: true });
		expect((await s.booking(made.bookingId)).whatsappUpdates).toEqual({ at: now, wording: 'whatsapp-updates-v1', by: 'guest' });
		expect(await s.t.run((ctx) => ctx.db.query('customerConsents').take(1))).toEqual([]);
	});

	it('drops an unknown zone, and accepts a page that sends neither', async () => {
		const s = await setup();
		const unknown = await s.t.mutation(api.bookings.bookings.create, { ...web, guestTimeZone: 'Mars/Olympus' });
		expect((await s.booking(unknown.bookingId)).guestTimeZone).toBeUndefined();
		const old = await s.t.mutation(api.bookings.bookings.create, { ...web, checkIn: '2026-12-20', checkOut: '2026-12-22' });
		const row = await s.booking(old.bookingId);
		expect(row).not.toHaveProperty('guestTimeZone');
		expect(row).not.toHaveProperty('whatsappUpdates');
	});

	it('answers the public readiness question', async () => {
		const s = await setup();
		expect(await s.t.query(api.notifications.booking.whatsappUpdatesReady, {})).toBe(false);
	});
});

async function terms(s: Awaited<ReturnType<typeof setup>>, locale: string) {
	const current = await s.t.query(api.bookings.bookings.getBookingTerms, {});
	return { version: current!.version, locale };
}

describe('stays confirmed from a chat', () => {
	it('takes the chat language and zone', async () => {
		const s = await setup();
		const sessionId = await s.chat({ timeZone: 'Europe/Paris', currentPath: '/fr/chat' });
		await s.says(sessionId, 'yes please');
		await s.t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay, guestName: 'Example Guest', guestPhone: phone });
		await s.t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		expect((await s.bookings())[0]).toMatchObject({ guestLocale: 'fr', guestTimeZone: 'Europe/Paris' });
	});

	it('takes what the proposal page sends', async () => {
		ready();
		const s = await setup();
		const sessionId = await s.chat({ timeZone: 'Europe/Paris' });
		const prepared = await s.t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay, guestName: 'Example Guest', guestPhone: phone });
		if (!('confirmToken' in prepared)) throw new Error('expected a proposal');
		await s.t.mutation(api.bookings.bookings.confirmProposal, { token: prepared.confirmToken!, acceptedTerms: await terms(s, 'it'), guestTimeZone: 'Europe/Rome', whatsappUpdates: true });
		const [row] = await s.bookings();
		expect(row).toMatchObject({ guestLocale: 'it', guestTimeZone: 'Europe/Rome', whatsappUpdates: { by: 'guest' } });
	});

	it('adds the proposal page details to a stay already confirmed by "yes", keeping the chat language', async () => {
		ready();
		const s = await setup();
		const sessionId = await s.chat({});
		await s.says(sessionId, 'สวัสดีค่ะ');
		const prepared = await s.t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay, guestName: 'Example Guest', guestPhone: phone });
		await s.t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		await s.t.mutation(api.bookings.bookings.confirmProposal, { token: (prepared as { confirmToken: string }).confirmToken, acceptedTerms: await terms(s, 'en'), guestTimeZone: 'Asia/Tokyo', whatsappUpdates: true });
		const rows = await s.bookings();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ guestLocale: 'th', guestTimeZone: 'Asia/Tokyo', whatsappUpdates: { by: 'guest' } });
	});
});

describe('appointments booked in web chat', () => {
	const prepare = (s: Awaited<ReturnType<typeof setup>>, sessionId: Id<'conversations'>) => s.t.mutation(internal.services.serviceBookings.prepareChatServiceBooking,
		{ sessionId, serviceSlug: 'thai-massage', date: '2026-11-20', time: '14:00', guestName: 'Example Guest', guestPhone: phone });

	it('saves the chat language, zone and the tick', async () => {
		ready();
		const s = await setup();
		const sessionId = await s.chat({ timeZone: 'Asia/Tokyo', browserLanguage: 'ja-JP, ja' });
		await prepare(s, sessionId);
		await s.t.mutation(api.messaging.chat.setServiceWhatsapp, { sessionId, guestToken: fixtureGuestToken, on: true });
		expect(await s.t.query(api.messaging.chat.getSession, { sessionId, guestToken: fixtureGuestToken })).toMatchObject({ whatsappUpdates: true });
		await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId });
		const [row] = await s.t.run((ctx) => ctx.db.query('appointments').take(2));
		expect(row).toMatchObject({ guestLocale: 'ja', guestTimeZone: 'Asia/Tokyo', whatsappUpdates: { by: 'guest' } });
		expect((await s.t.run((ctx) => ctx.db.get(sessionId)))!.serviceWhatsapp).toBeUndefined();
	});

	it('keeps nothing ticked while WhatsApp is not ready', async () => {
		const s = await setup();
		const sessionId = await s.chat();
		await prepare(s, sessionId);
		await s.t.mutation(api.messaging.chat.setServiceWhatsapp, { sessionId, guestToken: fixtureGuestToken, on: true });
		await s.t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId });
		expect((await s.t.run((ctx) => ctx.db.query('appointments').take(2)))[0]).not.toHaveProperty('whatsappUpdates');
	});
});

describe('stays made and edited by staff', () => {
	const edit = async (s: Awaited<ReturnType<typeof setup>>, id: Id<'bookings'>, extra: Record<string, unknown>) => {
		const row = await s.booking(id);
		await s.admin.mutation(api.bookings.commands.editBooking.editBooking, {
			bookingId: id, propertyId: row.propertyId, checkIn: row.checkIn, checkOut: row.checkOut, guests: row.guests,
			guestName: row.guestName, guestPhone: row.guestPhone, expectedRevision: row.revision, notifyGuest: false, ...extra,
		});
	};

	it('saves the chosen language, or none for an older screen', async () => {
		const s = await setup();
		const chosen = await s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...desk, guestLocale: 'ru' });
		expect((await s.booking(chosen)).guestLocale).toBe('ru');
		const old = await s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...desk, checkIn: '2026-12-20', checkOut: '2026-12-22' });
		expect(await s.booking(old)).not.toHaveProperty('guestLocale');
	});

	it('keeps the details through an edit and writes a language change in the history', async () => {
		const s = await setup();
		ready();
		const made = await s.t.mutation(api.bookings.bookings.create, { ...web, guestTimeZone: 'Europe/London', whatsappUpdates: true });
		await edit(s, made.bookingId, { guests: 3, guestEmail: web.guestEmail, guestPhone: '081 000 0001' });
		expect(await s.booking(made.bookingId)).toMatchObject({ guestTimeZone: 'Europe/London', whatsappUpdates: { by: 'guest' } });
		await edit(s, made.bookingId, { guestLocale: 'es' });
		expect((await s.booking(made.bookingId)).guestLocale).toBe('es');
		const rows = await s.t.run((ctx) => ctx.db.query('recordChanges').take(10));
		expect(rows[rows.length - 1]).toMatchObject({ before: { guestLocale: null }, after: { guestLocale: 'es' } });
	});

	it('drops a WhatsApp yes when the number becomes another one', async () => {
		ready();
		const s = await setup();
		const made = await s.t.mutation(api.bookings.bookings.create, { ...web, guestTimeZone: 'Europe/London', whatsappUpdates: true });
		await edit(s, made.bookingId, { guestPhone: otherPhone, guestEmail: web.guestEmail });
		const row = await s.booking(made.bookingId);
		expect(row.whatsappUpdates).toBeUndefined();
		expect(row.guestTimeZone).toBe('Europe/London');
	});

	it('lets staff record and remove a yes only when ready', async () => {
		const s = await setup();
		const id = await s.admin.mutation(api.bookings.commands.createBooking.createBooking, desk);
		const set = (on: boolean) => s.admin.mutation(api.bookings.commands.setWhatsappUpdates.setWhatsappUpdates, { bookingId: id, on });
		await expect(set(true)).rejects.toThrow('not set up yet');
		ready();
		await set(true);
		expect((await s.booking(id)).whatsappUpdates).toMatchObject({ by: email });
		expect((await s.admin.query(api.bookings.admin.getForAdmin, { bookingId: id }))?.whatsappUpdates).toMatchObject({ by: email });
		await set(false);
		expect((await s.booking(id)).whatsappUpdates).toBeUndefined();
		await expect(s.t.mutation(api.bookings.commands.setWhatsappUpdates.setWhatsappUpdates, { bookingId: id, on: true })).rejects.toThrow();
	});
});

describe('appointments made and edited by staff', () => {
	it('keeps the language and yes through a move, an edit and a rebooking', async () => {
		ready();
		const s = await setup();
		const made = await s.visit({ guestLocale: 'ko' });
		const id = made.appointmentId;
		await s.admin.mutation(api.services.commands.setAppointmentWhatsapp.setAppointmentWhatsapp, { appointmentId: id, on: true });
		await s.admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: id, expectedRevision: 1, staffId: s.staffId, start: resortDateTime('2026-11-20', '15:00') });
		await s.admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId: id, expectedRevision: 2, guestName: 'Example Guest', guestPhone: phone });
		expect(await s.appointment(id)).toMatchObject({ guestLocale: 'ko', whatsappUpdates: { by: email } });
		await s.admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: id, expectedRevision: 2 });
		const again = await s.visit({ rebookedFromId: id });
		expect(await s.appointment(again.appointmentId)).toMatchObject({ guestLocale: 'ko', whatsappUpdates: { by: email } });
		const other = await s.visit({ rebookedFromId: id, guestPhone: otherPhone, guestLocale: 'en', start: resortDateTime('2026-11-21', '10:00') });
		const row = await s.appointment(other.appointmentId);
		expect(row.guestLocale).toBe('en');
		expect(row.whatsappUpdates).toBeUndefined();
	});

	it('keeps a yes staff took away through a rebooking, for the same number only', async () => {
		ready();
		const s = await setup();
		const { appointmentId: id } = await s.visit();
		const set = (on: boolean) => s.admin.mutation(api.services.commands.setAppointmentWhatsapp.setAppointmentWhatsapp, { appointmentId: id, on });
		await set(true);
		await set(false);
		expect(await s.appointment(id)).toMatchObject({ whatsappRefused: { by: email } });
		await s.admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: id, expectedRevision: (await s.appointment(id)).revision ?? 0 });
		expect(await s.appointment((await s.visit({ rebookedFromId: id })).appointmentId)).toMatchObject({ whatsappRefused: { by: email } });
		const other = await s.visit({ rebookedFromId: id, guestPhone: otherPhone, start: resortDateTime('2026-11-21', '10:00') });
		expect((await s.appointment(other.appointmentId)).whatsappRefused).toBeUndefined();
	});

	it('writes a language change and a dropped yes in the history', async () => {
		ready();
		const s = await setup();
		const { appointmentId } = await s.visit();
		await s.admin.mutation(api.services.commands.setAppointmentWhatsapp.setAppointmentWhatsapp, { appointmentId, on: true });
		await s.admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId, expectedRevision: 1, guestName: 'Example Guest', guestPhone: otherPhone, guestLocale: 'de' });
		expect((await s.appointment(appointmentId)).whatsappUpdates).toBeUndefined();
		const rows = await s.t.run((ctx) => ctx.db.query('recordChanges').take(20));
		expect(rows[rows.length - 1]!.appointmentAudit!.changes).toEqual(expect.arrayContaining([
			{ field: 'guestLocale', from: null, to: 'de' }, { field: 'whatsappUpdates', from: 'Yes', to: null },
		]));
	});
});

describe('the saved message language', () => {
	it('is found by a whole email or phone of one customer', async () => {
		const s = await setup();
		await s.admin.mutation(api.pos.customers.createCustomer, { name: 'Example Guest', phone });
		const [customer] = await s.t.run((ctx) => ctx.db.query('customers').take(1));
		await s.t.run((ctx) => ctx.db.insert('guestStayPreferences', { customerId: customer._id, messageLanguage: 'fr', revision: 1, updatedAt: now, updatedBy: 'guest' }));
		const saved = (args: { phone?: string; email?: string }) => s.admin.query(api.pos.guestProfileOptions.savedMessageLanguage, args);
		expect(await saved({ phone })).toBe('fr');
		expect(await saved({ phone: otherPhone, email: 'nobody@example.com' })).toBeNull();
		await expect(s.t.query(api.pos.guestProfileOptions.savedMessageLanguage, { phone })).rejects.toThrow();
	});
});
