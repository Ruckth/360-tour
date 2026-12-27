// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api, internal } from '../_generated/api';
import { spa } from '../testing/appointments.test-support';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';
import { both, onWhatsapp, whatsappResort, yes } from '../testing/whatsapp.test-support';

/** A guest writes back to a booking message on WhatsApp: the answer to our flight question is for staff, anything else is the chat's. */
beforeEach(openResort);
afterEach(closeResort);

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
		lines: [...page].reverse().filter((line) => line.role === 'user').map((line) => ({ says: line.content, to: events.find((event) => event.userMessageId === line._id)?.status === 'ignored' ? 'staff' : 'AI', about: line.about })),
		/** What the AI is told of them. */
		told: lines.filter((line) => line.about).map((line) => [line.content, line.about?.message]),
	};
};
/** A stay whose "Before they fly" went out at 09:00 on day 3 and asked for the flight. */
const asked = async () => {
	const world = await whatsappResort();
	await world.book({ status: 'confirmed', whatsappUpdates: yes });
	await world.until(at(3, '09:00'));
	expect(world.texts()).toEqual(['3 09:00 stay_trip_pickup_v1 en']);
	await world.receipt(0, 'delivered');
	return world;
};
const STAY = { name: 'Villa Sample', checkIn: day(10), checkOut: day(13) };
const ABOUT = { message: 'trip', at: at(3, '09:00'), asked: 'flight', booking: STAY };

describe('we asked for the flight', () => {
	it('the answer goes to staff with the message, its time and the booking; the AI writes nothing', async () => {
		const world = await asked(), { says, until, words } = world;
		await until(at(4, '11:00'));
		await says('XX 123, 14:20');
		expect(await chat(world)).toMatchObject({ seen: 'needs_staff', lines: [{ says: 'XX 123, 14:20', to: 'staff', about: ABOUT }] });
		await until(at(4, '11:30'));
		expect(words()).toEqual([]);
	});

	it('an answer in two lines goes to staff whole; what they write later is the chat’s again', async () => {
		const world = await asked(), { says, until } = world;
		await says('XX 123');
		await until(at(3, '09:01'));
		await says('We land at 14:20');
		await until(at(3, '09:10'));
		await says('Is there a gym?');
		expect((await chat(world)).lines).toEqual([
			{ says: 'XX 123', to: 'staff', about: ABOUT }, { says: 'We land at 14:20', to: 'staff', about: undefined }, { says: 'Is there a gym?', to: 'AI', about: undefined },
		]);
	});

	it.each([['almost three days later', at(6, '08:59'), 'staff'], ['more than three days later', at(6, '09:01'), 'AI']] as const)('%s', async (_name, time, to) => {
		const world = await asked(), { says, until } = world;
		await until(time);
		await says('XX 123, 14:20');
		expect((await chat(world)).lines.map((line) => line.to)).toEqual([to]);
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

	it('STOP is still a stop, and doesn’t use the question up', async () => {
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
