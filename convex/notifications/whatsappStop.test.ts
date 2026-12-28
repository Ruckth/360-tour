// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';
import { both, onWhatsapp, whatsappResort, yes } from '../testing/whatsapp.test-support';
import { whatsappStop, whatsappStopSignal } from './model';

/** A guest says stop: on every way it can reach us, nothing more goes to them on WhatsApp, and email takes over. */
beforeEach(openResort);
afterEach(closeResort);

type World = Awaited<ReturnType<typeof whatsappResort>>;
const MAIL = 'Before your trip to Villa Sample', DONE = 'Done. You will get no more booking updates from us on WhatsApp.';
/** What the chat still has to answer, and what it keeps. */
const chat = ({ t }: World) => t.run(async (ctx) => ({
	open: (await ctx.db.query('channelEvents').collect()).filter((event) => event.status !== 'ignored').length,
	lines: (await ctx.db.query('messages').collect()).map((message) => `${message.role}: ${message.content}`),
	waiting: (await ctx.db.query('conversations').collect()).map((session) => session.inboxState ?? null),
}));
const jobFor = async ({ t }: World): Promise<Id<'notificationJobs'>> => {
	vi.setSystemTime(at(3, '09:00'));
	await t.mutation(internal.notifications.run.tick, {});
	return (await t.run((ctx) => ctx.db.query('notificationJobs').first()))!._id;
};

describe('a message that is nothing but stop', () => {
	it.each(['STOP', 'stop', 'Stop.', ' STOP! ', '"Stop"', 'Stop?', 'stop 🙏', 'unsubscribe', 'Stopp', 'Arrêt', 'หยุด', '停止', 'стоп'])('%s: noted, answered once, left alone by the chat, and email takes over', async (word) => {
		const world = await whatsappResort(), { book, says, stops, words, until, texts, sentMail, states } = world;
		await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(1, '12:00'));
		await says(word);
		expect((await stops()).map(({ app, address, at: time }) => [app, address, time])).toEqual([['whatsapp', '66810000001', at(1, '12:00')]]);
		expect(words()).toHaveLength(1);
		const { open, lines } = await chat(world);
		expect([open, lines]).toEqual([0, [`user: ${word.trim()}`, `assistant: ${words()[0]}`]]);
		await until(at(3, '09:00'));
		expect([texts(), sentMail(), await states()]).toEqual([[], [`3 09:00 ${MAIL}`], ['trip sent whatsapp:guest_stopped email:sent']]);
	});

	it.each(['The taxi can stop at the gate', 'please dont stop', 'Can we stop by at 5?', 'Where is the bus stop', 'stop the airport pickup please', 'Hello'])('"%s" is an ordinary message: the chat gets it, and updates go on', async (line) => {
		const world = await whatsappResort(), { book, says, stops, words, until, texts } = world;
		await book({ status: 'confirmed', whatsappUpdates: yes });
		await says(line);
		expect([await stops(), words().filter((text) => text.startsWith(DONE))]).toEqual([[], []]);
		expect((await chat(world)).lines[0]).toBe(`user: ${line}`);
		expect(await world.t.run(async (ctx) => (await ctx.db.query('channelEvents').collect())[0])).not.toMatchObject({ status: 'ignored' });
		await until(at(3, '09:00'));
		expect(texts()).toEqual(['3 09:00 stay_trip_pickup_v1 en']);
	});

	it('is answered in the language of the word, or for "STOP" that of our last message', async () => {
		const { book, says, until, words } = await whatsappResort();
		await book({ status: 'confirmed', whatsappUpdates: yes, guestLocale: 'fr' });
		await until(at(3, '09:00'));
		await says('STOP');
		expect(words()[0]).toMatch(/WhatsApp/);
		expect(words()[0]).not.toContain('Done.');
		await says('หยุด', '66810000003');
		expect(words()[1]).toMatch(/[\u0E00-\u0E7F]/);
	});

	it('twice, and Meta telling us twice: one answer', async () => {
		const { says, words, stops, webhook } = await whatsappResort();
		await says('STOP');
		await says('STOP');
		const again = { contacts: [{ wa_id: '66810000001', profile: { name: 'Sample Guest' } }], messages: [{ from: '66810000001', id: 'wamid.in2', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'STOP' } }] };
		await webhook('messages', again);
		expect([words().length, (await stops()).length]).toEqual([1, 1]);
	});

	it('in a chat staff have taken over: the same, and nothing new for staff to answer', async () => {
		const world = await whatsappResort(), { t, says, stops, words } = world;
		await says('Hello, I have a question');
		await t.run(async (ctx) => { const session = (await ctx.db.query('conversations').first())!; await ctx.db.patch(session._id, { aiPaused: true }); });
		const before = await chat(world), earlier = words().length;
		await says('stop');
		expect(await stops()).toHaveLength(1);
		expect(words().slice(earlier)).toEqual([expect.stringContaining(DONE)]);
		const after = await chat(world);
		expect([after.open, after.waiting]).toEqual([before.open, before.waiting]);
	});

	it('Meta doesn’t take our answer: the stop holds, and staff have nothing to do', async () => {
		const world = await whatsappResort(), { says, stops, meta } = world;
		meta.does = { code: 131047 };
		await says('STOP');
		expect(await stops()).toHaveLength(1);
		expect((await chat(world)).lines).toEqual(['user: STOP']);
	});

	it('comes between the engine’s try and the send: nothing goes', async () => {
		const world = await whatsappResort(), { t, book, until, texts, states } = world;
		await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(3, '08:30'), []);
		await t.mutation(internal.notifications.run.step, { jobId: await jobFor(world) });
		expect(await t.run((ctx) => whatsappStop(ctx, { text: 'STOP', phone: '+66810000001' }))).toMatchObject({ reply: expect.stringContaining(DONE) });
		await until(at(3, '09:01'), []);
		expect([texts(), await states()]).toEqual([[], ['trip sent whatsapp:guest_stopped email:sent']]);
	});

	it('comes after a message is on its way without an answer yet: only the email follows', async () => {
		const { book, says, until, texts, sentMail } = await whatsappResort();
		await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(3, '09:00'));
		await says('STOP');
		await until(at(8, '12:00'));
		expect(texts()).toHaveLength(1);
		expect(sentMail().map((line) => line.slice(0, 7))).toEqual(['3 09:30', '7 09:00']);
	});
});

describe('a stop we can’t read a number from', () => {
	it.each([['Mexico', '+525512345678', '5215512345678'], ['Argentina', '+5491123456789', '541123456789'], ['Brazil', '+5511912345678', '551112345678'], ['Brazil, the other way', '+551112345678', '5511912345678']])(
		'%s: WhatsApp writes the number another way than the booking, and we never wrote to them yet', async (_name, guestPhone, from) => {
			const { book, until, says, words, texts, states } = await whatsappResort();
			await book({ status: 'confirmed', whatsappUpdates: yes, guestPhone });
			await says('STOP', from);
			await until(at(3, '09:00'));
			expect([words().length, texts(), await states()]).toEqual([1, [], ['trip sent whatsapp:guest_stopped email:sent']]);
		});

	it('a guest shown only by WhatsApp’s own id is matched through the messages we sent them', async () => {
		const { book, until, receipt, says, stops, texts, states } = await whatsappResort();
		await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(3, '09:00'));
		await receipt(0, 'delivered', { recipient_user_id: 'TH.123456' });
		await says('STOP', 'TH.123456', { from: undefined, from_user_id: 'TH.123456' });
		expect((await stops()).map((stop) => stop.address)).toContain('66810000001');
		await until(at(8, '12:00'));
		expect(texts()).toHaveLength(1);
		expect(await states()).toContain('before sent whatsapp:guest_stopped email:sent');
	});

	it('or later, once a receipt names both', async () => {
		const { t, receipt, book, until, stops } = await whatsappResort();
		await t.run((ctx) => whatsappStopSignal(ctx, { userId: 'TH.777' }, Date.now()));
		expect((await stops()).map((stop) => stop.address)).toEqual(['id:TH.777']);
		await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(3, '09:00'));
		await receipt(0, 'delivered', { recipient_user_id: 'TH.777' });
		expect((await stops()).map((stop) => stop.address).sort()).toEqual(['66810000001', 'id:TH.777']);
	});
});

describe('WhatsApp’s own stop button', () => {
	const told = (value: string, seconds = Math.floor(Date.now() / 1000)) => ({ contacts: [{ wa_id: '66810000001' }], user_preferences: [{ wa_id: '66810000001', category: 'marketing_messages', value, detail: 'User requested', timestamp: seconds }] });
	it('stops our updates without an answer; "resume" there is not a yes to us', async () => {
		const world = await whatsappResort(), { book, until, webhook, stops, words, texts, states } = world;
		await book({ status: 'confirmed', whatsappUpdates: yes });
		expect((await webhook('user_preferences', told('stop'))).status).toBe(200);
		expect([(await stops()).length, words()]).toEqual([1, []]);
		await webhook('user_preferences', told('resume', Math.floor(Date.now() / 1000) + 60));
		await until(at(3, '09:00'));
		expect([texts(), await states()]).toEqual([[], ['trip sent whatsapp:guest_stopped email:sent']]);
		expect((await chat(world)).lines).toEqual([]);
	});

	it('an unsigned one changes nothing', async () => {
		const { t, stops } = await whatsappResort();
		const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'user_preferences', value: told('stop') }] }] });
		expect((await t.fetch('/whatsapp/webhook', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` } })).status).toBe(401);
		expect(await stops()).toEqual([]);
	});
});

describe('a new yes', () => {
	it('ends the stop for the booking it is given on, also when staff record it; the older booking stays stopped', async () => {
		const { admin, book, says, until, receipt, texts, states, read } = await whatsappResort();
		const first = await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(1, '12:00'));
		await says('STOP');
		const said = () => admin.query(api.notifications.booking.whatsappSaid, { record: { bookingId: first } });
		expect(await said()).toEqual({ is: 'stopped', at: at(1, '12:00'), byGuest: false, ofStay: false });
		await until(at(1, '13:00'));
		const second = await book({ status: 'confirmed', checkIn: day(20), checkOut: day(22), whatsappUpdates: { ...yes, at: Date.now() } });
		await until(at(3, '09:00'));
		expect([texts(), await states()]).toEqual([[], ['trip sent whatsapp:guest_stopped email:sent']]);
		await admin.mutation(api.bookings.commands.setWhatsappUpdates.setWhatsappUpdates, { bookingId: first, on: true });
		expect([(await read(first)).whatsappUpdates?.at, await said()]).toEqual([at(3, '09:00'), { is: 'yes', at: at(3, '09:00'), byGuest: false, ofStay: false }]);
		await until(at(7, '09:00'));
		await receipt(0, 'delivered');
		await until(at(13, '09:00'));
		expect(texts()).toEqual(['7 09:00 stay_before_pickup_v1 en', '10 09:00 stay_arrive_v1 en', '12 18:00 stay_leave_late_v1 en', '13 09:00 stay_trip_pickup_v1 en']);
		expect((await read(second)).whatsappUpdates?.at).toBe(at(1, '13:00'));
	});

	it('recording a yes that still counts changes nothing', async () => {
		const { admin, book, read } = await whatsappResort();
		const bookingId = await book({ status: 'confirmed', whatsappUpdates: yes });
		await admin.mutation(api.bookings.commands.setWhatsappUpdates.setWhatsappUpdates, { bookingId, on: true });
		expect([(await read(bookingId)).whatsappUpdates, (await read(bookingId)).revision]).toEqual([yes, undefined]);
	});

	it('only someone at the bookings desk learns what a guest said', async () => {
		const { t, staff, book, says } = await whatsappResort();
		const bookingId = await book({ status: 'confirmed', whatsappUpdates: yes }), ask = { record: { bookingId } };
		await says('STOP');
		expect(await (await staff('manager')).query(api.notifications.booking.whatsappSaid, ask)).toMatchObject({ is: 'stopped', at: Date.now() });
		await expect((await staff('cashier', undefined, 'shop')).query(api.notifications.booking.whatsappSaid, ask)).rejects.toThrow();
		await expect(t.query(api.notifications.booking.whatsappSaid, ask)).rejects.toThrow();
	});
});

describe('while booking updates aren’t on WhatsApp, a "STOP" is an ordinary chat message', () => {
	it.each([
		['no settings', undefined, 0],
		['WhatsApp not turned on', { config: config() }, 1],
		['sending not started', { on: false, config: both() }, 1],
	] as const)('%s: today’s chat gets it, and no answer of ours goes', async (_name, row, noted) => {
		const world = await onWhatsapp(await resort(row)), { says, stops, words } = world;
		await says('STOP');
		const { lines } = await chat(world);
		expect(lines[0]).toBe('user: STOP');
		expect(words().filter((text) => text.startsWith(DONE))).toEqual([]);
		expect(await world.t.run(async (ctx) => (await ctx.db.query('channelEvents').collect())[0])).not.toMatchObject({ status: 'ignored' });
		// Written down quietly once the owner has settings, so that turning WhatsApp on later doesn't write to them.
		expect(await stops()).toHaveLength(noted);
	});
});
