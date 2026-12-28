// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { spa } from '../testing/appointments.test-support';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';
import { both, onWhatsapp, whatsappResort, yes } from '../testing/whatsapp.test-support';

/** A guest writes back to a booking message on WhatsApp: the answer to our flight question is for staff, anything else is the chat's. */
beforeEach(openResort);
afterEach(closeResort);

/** An AI that answers everything it is asked, and what it was told. */
const heard: string[] = [];
function aiOn() {
	heard.length = 0;
	vi.stubEnv('AI_API_KEY', 'test-only');
	const before = globalThis.fetch;
	vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
		if (!String(url).endsWith('/chat/completions')) return await before(url, init);
		const { messages } = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
		heard.push(messages[0].content);
		return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Happy to help. [[ANSWERED]]' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
	});
}

type World = Pick<Awaited<ReturnType<typeof whatsappResort>>, 't' | 'admin'>;
/** Each guest line: whether the AI is to answer it, and what staff read below it. */
const chat = async ({ t, admin }: World) => {
	const { events, session, seen } = await t.run(async (ctx) => {
		const conversation = await ctx.db.query('conversations').first();
		return { events: await ctx.db.query('channelEvents').collect(), session: conversation, seen: conversation?.inboxState ?? null };
	});
	const { page } = await admin.query(api.messaging.adminChat.listTranscriptMessages, { sessionId: session!._id, paginationOpts: { numItems: 50, cursor: null } });
	const lines = await t.query(internal.messaging.chat.getRecentMessages, { sessionId: session!._id, limit: 50 });
	return {
		seen,
		/** Alerts to staff that went out or are about to. */
		alerts: (await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).filter((job) => job.name.includes('sendStaffAlert')).map((job) => (job.args[0] as { lastMessage: string }).lastMessage),
		lines: [...page].reverse().filter((line) => line.role === 'user').map((line) => ({ says: line.content, to: events.find((event) => event.userMessageId === line._id)?.status === 'ignored' ? 'staff' : 'AI', about: line.about })),
		/** What the AI is told of them. */
		told: lines.filter((line) => line.about).map((line) => [line.content, line.about?.message]),
	};
};
/** A stay whose "Before they fly" went out at 09:00 on day 3 and asked for the flight. */
const asked = async () => {
	const world = await whatsappResort();
	aiOn();
	await world.book({ status: 'confirmed', whatsappUpdates: yes });
	await world.until(at(3, '09:00'));
	expect(world.texts()).toEqual(['3 09:00 stay_trip_pickup_v1 en']);
	await world.receipt(0, 'delivered');
	return world;
};
const STAY = { name: 'Villa Sample', checkIn: day(10), checkOut: day(13) };
const ABOUT = { message: 'trip', at: at(3, '09:00'), asked: 'flight', booking: STAY };

describe('we asked for the flight', () => {
	it('the answer goes to staff with the usual alert, the message, its time and the booking; the AI writes nothing', async () => {
		const world = await asked(), { says, until, words } = world;
		await until(at(4, '11:00'));
		await says('XX 123, 14:20');
		expect(await chat(world)).toMatchObject({ seen: 'needs_staff', alerts: ['XX 123, 14:20'], lines: [{ says: 'XX 123, 14:20', to: 'staff', about: ABOUT }] });
		await until(at(4, '11:30'));
		expect(words()).toEqual([]);
	});

	it.each(['Thanks! I will send it when I have my ticket', '👍', 'Do you have a gym, and can we bring our dog?', 'Can we have dinner at 19:00?'])('"%s" is the chat’s, which knows what we asked; the flight hours later still goes to staff', async (first) => {
		const world = await asked(), { says, until, words } = world;
		await says(first);
		expect(await chat(world)).toMatchObject({ alerts: [], lines: [{ says: first, to: 'AI', about: ABOUT }], told: [[first, 'trip']] });
		expect([words(), heard.length]).toEqual([['Happy to help.'], 1]);
		expect(heard[0]).toContain('It asked for their flight number and when they land.');
		await until(at(3, '15:00'));
		await says('We land at 14:20');
		expect((await chat(world)).alerts).toEqual(['We land at 14:20']);
		await until(at(4, '15:00'));
		await says('XX 123');
		await says('Is there a gym?');
		expect((await chat(world)).lines.slice(1)).toEqual([
			{ says: 'We land at 14:20', to: 'staff', about: ABOUT }, { says: 'XX 123', to: 'staff', about: ABOUT }, { says: 'Is there a gym?', to: 'AI', about: undefined },
		]);
	});

	it.each([['almost three days later', at(6, '08:59'), 'staff', 1], ['more than three days later', at(6, '09:01'), 'AI', 0]] as const)('%s', async (_name, time, to, told) => {
		const world = await asked(), { says, until } = world;
		await says('Thanks!');
		await until(time);
		await says('XX 123, 14:20');
		const { lines, told: known } = await chat(world);
		expect([lines[1].to, Math.min(known.length, 1)]).toEqual([to, told]);
	});

	describe('the AI asked something itself', () => {
		/** "Shall I cancel it?" or a booking to say yes to, asked that many minutes ago. */
		const pending = async (minutes: number) => {
			const world = await asked();
			await world.says('Hello');
			await world.t.run(async (ctx) => {
				const session = (await ctx.db.query('conversations').first())!, bookingId = (await ctx.db.query('bookings').first())!._id;
				await ctx.db.patch(session._id, { pendingCancellation: { bookingId, createdAt: Date.now() - minutes * 60_000 } });
			});
			return world;
		};
		it.each([['Yes', 'AI'], ['Yes, 15:00 is fine', 'AI'], ['XX 123', 'staff'], ['We land at 14:20', 'staff']])('"%s" goes to %s', async (line, to) => {
			const world = await pending(5);
			await world.says(line);
			expect((await chat(world)).lines[1]).toMatchObject({ says: line, to });
		});
		it('long ago: a time is the answer to ours', async () => {
			const world = await pending(90);
			await world.says('14:20');
			expect((await chat(world)).lines[1]).toMatchObject({ to: 'staff' });
		});
	});

	it('staff have the chat, so its AI is off: all is as without our message, but for the note', async () => {
		const run = async (send: boolean) => {
			const world = send ? await asked() : await whatsappResort();
			if (!send) aiOn();
			await world.until(at(3, '09:00'));
			await world.says('Hello');
			await world.t.run(async (ctx) => { await ctx.db.patch((await ctx.db.query('conversations').first())!._id, { aiPaused: true }); });
			await world.says('XX 123, 14:20');
			const { lines, ...rest } = await chat(world), session = (await world.t.run((ctx) => ctx.db.query('conversations').first()))!;
			const events = (await world.t.run((ctx) => ctx.db.query('channelEvents').collect())).map(({ status, replyMode, attempts }) => ({ status, replyMode, attempts }));
			const { inboxState, inboxReason, inboxHandoff, staffAttentionMessageId, lastStaffAlertAt, aiPaused } = session;
			closeResort(); openResort();
			return { note: lines[1].about, rest: { seen: rest.seen, alerts: rest.alerts }, to: lines.map((line) => line.to), events, session: { inboxState, inboxReason, inboxHandoff, staffAttentionMessageId, lastStaffAlertAt, aiPaused } };
		};
		const { note, ...withOurs } = await run(true), { note: none, ...without } = await run(false);
		expect(withOurs).toEqual(without);
		expect([note, none]).toEqual([ABOUT, undefined]);
	});

	it('a guest shown only by WhatsApp’s own id', async () => {
		const world = await asked(), { says, receipt } = world;
		await receipt(0, 'read', { recipient_user_id: 'TH.123456' });
		await says('XX 123', 'TH.123456', { from: undefined, from_user_id: 'TH.123456' });
		expect((await chat(world)).lines).toEqual([{ says: 'XX 123', to: 'staff', about: ABOUT }]);
	});

	it('someone else’s message is not the answer', async () => {
		const world = await asked();
		await world.says('Do you have a pool?', '66810000009');
		expect((await chat(world)).lines).toEqual([{ says: 'Do you have a pool?', to: 'AI', about: undefined }]);
	});

	it('STOP is still a stop, and the flight after it goes to staff', async () => {
		const world = await asked(), { says, stops, words } = world;
		await says('STOP');
		expect([(await stops()).length, words().length]).toEqual([1, 1]);
		await says('XX 123');
		expect((await chat(world)).lines).toEqual([{ says: 'STOP', to: 'staff', about: undefined }, { says: 'XX 123', to: 'staff', about: ABOUT }]);
	});

	it('a message that never went out is not a question', async () => {
		const world = await whatsappResort(), { meta, book, until, says } = world;
		meta.does = { code: 131026 };
		await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(3, '09:30'));
		await says('XX 123');
		expect((await chat(world)).lines).toEqual([{ says: 'XX 123', to: 'AI', about: undefined }]);
	});

	it('about a ride at the desk: the service and its time', async () => {
		const world = await onWhatsapp(await spa({ config: both() })), { t, service, desk, gathered, texts, says } = world;
		const appointmentId = await desk(2, '14:00', { serviceId: await service('airport-transfer', 'Airport transfer', { price: 80_000 }) });
		await t.run(async (ctx) => {
			await ctx.db.patch(appointmentId, { whatsappUpdates: { ...yes, by: 'staff' } });
			await ctx.db.insert('appointmentIntakeAnswers', { appointmentId, subject: 'activity', revision: 1, bookingAnswers: { airport: true } as never, snapshot: { revision: 'sample', fields: [] } as never });
		});
		await gathered();
		expect(texts().map((text) => text.split(' ')[2])).toEqual(['appointment_booked_flight_v1']);
		await says('XX 123');
		expect((await chat(world)).lines).toMatchObject([{ to: 'staff', about: { message: 'booked', asked: 'flight', booking: { name: 'Airport transfer', start: at(2, '14:00') } } }]);
	});
});

describe('another booking message', () => {
	/** "Arrival day" went out at 09:00 on day 10 and asked nothing. */
	const told = async () => {
		const world = await whatsappResort({ config: both({ trip: { on: false, times: [] }, before: { on: false, times: [] } }) });
		await world.book({ status: 'confirmed', whatsappUpdates: yes });
		await world.until(at(10, '09:00'));
		expect(world.texts()).toEqual(['10 09:00 stay_arrive_v1 en']);
		await world.receipt(0, 'delivered');
		return world;
	};

	it('the AI answers and is told which one it was, for two days; its words are not kept', async () => {
		const world = await told(), { says, until } = world;
		await says('Can we come earlier?');
		expect(await chat(world)).toMatchObject({ lines: [{ to: 'AI', about: { message: 'arrive', at: at(10, '09:00'), booking: STAY } }], told: [['Can we come earlier?', 'arrive']] });
		expect(Object.keys((await world.t.run((ctx) => ctx.db.query('messages').first()))!.about!).sort()).toEqual(['at', 'message', 'subjectId', 'subjectType']);
		await until(at(12, '08:59'));
		expect((await chat(world)).told).toHaveLength(1);
		await until(at(12, '09:01'));
		expect((await chat(world)).told).toEqual([]);
	});

	it('more than two days later: the chat as always', async () => {
		const world = await told();
		await world.until(at(12, '09:01'));
		await world.says('Hello');
		expect((await chat(world)).lines).toEqual([{ says: 'Hello', to: 'AI', about: undefined }]);
	});
});

describe('the chat is as always', () => {
	it.each([['sending is stopped', { on: false }], ['WhatsApp is turned off', { config: config() }]] as const)('once %s, also for a question asked before', async (_name, change) => {
		const world = await asked();
		await world.t.run(async (ctx) => { await ctx.db.patch((await ctx.db.query('notificationSettings').first())!._id, change); });
		await world.says('XX 123');
		expect(await chat(world)).toMatchObject({ lines: [{ to: 'AI', about: undefined }], told: [] });
	});

	it.each([['with no settings', undefined], ['when nothing was sent', { config: both() }]] as const)('%s', async (_name, row) => {
		const world = await onWhatsapp(await resort(row));
		await world.says('XX 123');
		expect(await chat(world)).toMatchObject({ lines: [{ to: 'AI', about: undefined }], told: [] });
	});
});
