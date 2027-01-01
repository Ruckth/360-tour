// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { issueTripLink } from '../bookings/model';
import { insertRow } from '../../tests/support/schema-rows';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';
import { spa } from '../testing/appointments.test-support';
import type { MessageId, MessageSetting, NotificationConfig } from '../shared/notifications/types';

beforeEach(() => {
	openResort();
	vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'line_test_only');
	vi.stubEnv('LINE_CHANNEL_SECRET', 'secret_test_only');
});
afterEach(closeResort);

type World = Awaited<ReturnType<typeof resort>>;
/** `text`: what the message says in words; a card brings them beside it. */
type Push = { to: string; text: string; key: string; card?: { hero: { url: string }; footer: { contents: { action: { uri: string } }[] } } };
type LineDoes = 'accept' | 'lost' | 'taken' | 'refuse' | 'used_up';

/** A fake LINE in front of the fake mail provider: it only writes down what it is asked. */
function fakeLine() {
	const pushes: Push[] = [], replies: string[] = [];
	const line = { does: [] as LineDoes[], limit: 300, used: 0 };
	const mail = globalThis.fetch;
	vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
		if (!url.startsWith('https://api.line.me/')) return await mail(input, init);
		if (url.endsWith('/quota')) return answer(200, { type: 'limited', value: line.limit });
		if (url.endsWith('/consumption')) return answer(200, { totalUsage: line.used });
		const body = JSON.parse(String(init?.body)) as { to?: string; messages: { text: string; altText?: string; contents?: Push['card'] }[] };
		if (url.endsWith('/reply')) { replies.push(body.messages[0].text); return answer(200); }
		const [message] = body.messages;
		expect(body.messages).toHaveLength(1);
		pushes.push({ to: body.to!, text: message.altText ?? message.text, ...(message.contents ? { card: message.contents } : {}), key: new Headers(init?.headers).get('x-line-retry-key') ?? '' });
		const does = line.does.shift() ?? 'accept';
		if (does === 'lost') throw new TypeError('fetch failed');
		if (does === 'used_up') return answer(429, { message: 'You have reached your monthly limit.' });
		return answer(does === 'refuse' ? 400 : does === 'taken' ? 409 : 200);
	}));
	return { pushes, replies, line };
}

/** LINE allowed and first, for every message. */
function lineFirst(messages: Partial<Record<MessageId, MessageSetting>> = {}, change: Partial<NotificationConfig> = {}) {
	const usual = config();
	return config({ confirmed: { on: true }, cancelled: { on: true }, ...messages }, {
		allowed: { whatsapp: false, email: true, line: true },
		usual: { ...usual.usual, guest: { order: ['line', 'email', 'whatsapp'], use: { line: 'turn', email: 'turn', whatsapp: 'turn' } } },
		...change,
	});
}

/** Works on the plain resort and on the one with a spa. */
function guests(world: Pick<World, 't' | 'settle' | 'admin' | 'book'>) {
	const { t, settle } = world;
	let stays = 0, sent = 0;
	const says = async (lineUserId: string, text: string, extra: { sourceType?: string; key?: string } = {}) => {
		const key = extra.key ?? `event-${++sent}`;
		await t.mutation(internal.messaging.ingress.accept, { channel: 'line', events: [{ eventKey: key, eventType: 'message', recipient: lineUserId, replyToken: `reply-${key}`, messageText: text, sourceType: extra.sourceType ?? 'user', eventTimestamp: Date.now() }] });
		await settle();
	};
	/** A signed webhook, as LINE sends an event that is no message. */
	const event = async (type: 'follow' | 'unfollow', userId: string) => {
		const body = JSON.stringify({ destination: 'Uaccount', events: [{ type, timestamp: Date.now(), webhookEventId: `${type}-${userId}-${Date.now()}`, source: { type: 'user', userId } }] });
		const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('secret_test_only'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
		const signature = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))));
		expect((await t.fetch('/line/webhook', { method: 'POST', headers: { 'x-line-signature': signature }, body })).status).toBe(200);
		await settle();
	};
	const stay = async (fields: Partial<Doc<'bookings'>> = {}) => {
		const accessToken = `access-${++stays}`;
		const id = await world.book({ accessToken, guestName: 'Emma Sample', ...fields });
		return { id, page: { bookingId: id as string, accessToken } };
	};
	type Page = { bookingId: string; accessToken: string } | { token: string };
	const offer = (page: Page) => t.query(api.notifications.lineGuest.offer, { page });
	const code = async (page: Page, locale: 'en' | 'de' = 'en') => (await t.mutation(api.notifications.lineGuest.makeCode, { page, locale })).code;
	const link = async (page: Page, lineUserId: string, locale: 'en' | 'de' = 'en') => await says(lineUserId, await code(page, locale));
	const links = async () => (await t.run((ctx) => ctx.db.query('lineLinks').collect())).filter((row) => row.endedAt === undefined).map((row) => `${row.ownerId} ${row.lineUserId}`);
	/** A stay booked in our LINE chat, without an email address. */
	const chatStay = async (lineUserId: string, fields: Partial<Doc<'bookings'>> = {}) => {
		const chatSessionId = await t.run((ctx) => ctx.db.insert('conversations', { channel: 'line', visitorId: `line:${lineUserId}`, channelRecipientId: lineUserId, lastSeenAt: Date.now(), createdAt: Date.now(), messageCount: 0 }));
		return { ...await stay({ source: 'line', chatSessionId, guestEmail: undefined, ...fields }), chatSessionId };
	};
	const confirm = async (bookingId: Id<'bookings'>) => {
		await world.admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'confirm' });
		await settle();
	};
	return { says, event, stay, chatStay, offer, code, link, links, confirm };
}

/** Past the wait for proof and every retry. */
const later = (world: Pick<World, 'until'>, minutes = 45) => world.until(Date.now() + minutes * 60_000, []);

async function setup(row: Parameters<typeof resort>[0] = { config: lineFirst() }) {
	const world = await resort(row), line = fakeLine();
	return { ...world, ...line, ...guests(world) };
}

describe('off is today', () => {
	const usualOnly = Object.fromEntries(Object.entries(lineFirst().messages).map(([id, message]) => [id, { ...message, plan: undefined }])) as NotificationConfig['messages'];
	const never = { ...lineFirst(), messages: usualOnly, usual: { ...lineFirst().usual, guest: { order: ['email', 'whatsapp', 'line'] as ['email', 'whatsapp', 'line'], use: { email: 'turn' as const, whatsapp: 'turn' as const, line: 'never' as const } } } };
	const cases: [string, Parameters<typeof resort>[0]][] = [
		['no settings row', undefined],
		['sending off', { on: false, config: lineFirst() }],
		['LINE not allowed', { config: config() }],
		['LINE in no guest order', { config: never }],
	];

	it.each(cases)('%s: no button, nothing on LINE, and the chat takes “stop” as any line', async (_name, row) => {
		// No row at all is not the default of `setup`.
		const base = await resort(row), world = { ...base, ...fakeLine(), ...guests(base) }, { t, stay, chatStay, offer, pushes, replies, event } = world;
		const web = await stay(), chat = await chatStay('Uchat', { checkIn: day(20), checkOut: day(23) });
		expect(await offer(web.page)).toBeNull();
		await expect(t.mutation(api.notifications.lineGuest.makeCode, { page: web.page, locale: 'en' })).rejects.toThrow('not available');
		await world.confirm(chat.id);
		await world.confirm(web.id);
		await later(world);
		await t.mutation(internal.messaging.ingress.accept, { channel: 'line', events: [{ eventKey: 's', eventType: 'message', recipient: 'Uchat', replyToken: 'r', messageText: 'STOP', sourceType: 'user' }] });
		const kept = await t.run(async (ctx) => ({
			event: (await ctx.db.query('channelEvents').collect()).map((item) => [item.status, item.replyMode ?? null]),
			lines: (await ctx.db.query('messages').collect()).map((item) => [item.role, item.content]),
		}));
		expect(kept).toEqual({ event: [['received', null]], lines: [['user', 'STOP']] });
		await world.lose();
		const stops = () => t.run((ctx) => ctx.db.query('notificationStops').collect());
		// A “stop” is noted only once the owner has saved settings.
		expect(await stops()).toHaveLength(row ? 1 : 0);
		await event('unfollow', 'Uchat');
		expect([pushes, replies]).toEqual([[], []]);
		const written = await t.run(async (ctx) => [await ctx.db.query('lineLinkCodes').collect(), await ctx.db.query('staffSends').collect()]);
		expect(written).toEqual([[], []]);
		// The one exception to “off is today”: that they blocked us is noted even with no settings row, for after Start.
		expect((await stops()).map((stop) => [stop.app, stop.address, stop.why])).toEqual([['line', 'Uchat', 'asked']]);
	}, 60_000);

	it('needs the webhook of the same account, and the resort’s LINE ID', async () => {
		const world = await setup(), { stay, offer } = world;
		const web = await stay();
		expect(await offer(web.page)).toMatchObject({ linked: false });
		vi.stubEnv('LINE_CHANNEL_SECRET', '');
		expect(await offer(web.page)).toBeNull();
		vi.stubEnv('LINE_CHANNEL_SECRET', 'secret_test_only');
		await world.t.run(async (ctx) => { const site = (await ctx.db.query('siteSettings').first())!; await ctx.db.patch(site._id, { lineId: '' }); });
		expect(await offer(web.page)).toBeNull();
	});
});

describe('Get updates on LINE', () => {
	it('a code links one booking once, is answered without a word about the booking, and is not chat', async () => {
		const world = await setup(), { t, stay, code, says, links, replies } = world;
		const mine = await stay(), other = await stay({ guestName: 'Ben Sample', guestEmail: 'ben@example.com' });
		const text = await code(mine.page);
		expect(text).toMatch(/^LINK-[A-Z2-9]{10}$/);
		await says('Ua', text);
		await says('Ub', text);
		expect(await links()).toEqual([`${mine.id} Ua`]);
		expect(await links()).not.toContain(`${other.id} Ua`);
		expect(replies[0]).toBe('Done. Updates about your booking will come to this LINE chat. Send STOP to end them.');
		expect(replies[1]).toContain('doesn’t work');
		expect(replies.join(' ')).not.toMatch(/Emma|Villa|2026|\d{3}/);
		const kept = await t.run(async (ctx) => ({ lines: await ctx.db.query('messages').collect(), chats: await ctx.db.query('conversations').collect(), events: await ctx.db.query('channelEvents').collect(), codes: await ctx.db.query('lineLinkCodes').collect() }));
		expect([kept.lines, kept.chats]).toEqual([[], []]);
		expect(JSON.stringify([kept.events, kept.codes])).not.toContain(text.slice(5));
	});

	it('a second LINE replaces the first; old, replaced and group codes link nobody, in the page’s language', async () => {
		const world = await setup(), { stay, code, says, link, links, replies, offer } = world;
		const mine = await stay();
		await link(mine.page, 'Ua');
		expect(await offer(mine.page)).toMatchObject({ linked: true });
		await link(mine.page, 'Ub');
		expect(await links()).toEqual([`${mine.id} Ub`]);
		const first = await code(mine.page, 'de'), second = await code(mine.page, 'de');
		await says('Uc', first);
		expect(replies[replies.length - 1]).toContain('Dieser Code funktioniert nicht');
		await says('Uc', second, { sourceType: 'group' });
		await says('Uc', second);
		const third = await code(mine.page);
		await world.until(Date.now() + 25 * 3_600_000, []);
		await says('Uc', third);
		expect(await links()).toEqual([`${mine.id} Ub`]);
	});

	it('only from the booking’s own page: a right access token or a live My trip link', async () => {
		const world = await setup(), { t, stay, offer, link, links, confirm } = world;
		const mine = await stay();
		await confirm(mine.id);
		expect(await offer({ ...mine.page, accessToken: 'guess' })).toBeNull();
		expect(await offer({ token: 'guess' })).toBeNull();
		const issued = await t.run((ctx) => issueTripLink(ctx, { bookingId: mine.id, scope: 'trip_view', actor: 'test' }));
		await link({ token: issued!.token }, 'Ua');
		expect(await links()).toEqual([`${mine.id} Ua`]);
		await expect(t.mutation(api.notifications.lineGuest.makeCode, { page: { token: 'guess' }, locale: 'en' })).rejects.toThrow('not available');
	});

	it('stops making codes after a few in an hour', async () => {
		const world = await setup(), { stay, code } = world;
		const mine = await stay();
		for (let made = 0; made < 6; made++) await code(mine.page);
		await expect(code(mine.page)).rejects.toThrow('Too many requests');
		await world.until(Date.now() + 61 * 60_000, []);
		await code(mine.page);
	});

	it('gives nothing to an old page or an old code once the booking has another email and phone', async () => {
		const world = await setup(), { t, stay, code, says, offer, links, confirm } = world;
		const mine = await stay();
		await confirm(mine.id);
		const waiting = await code(mine.page);
		const issued = await t.run((ctx) => issueTripLink(ctx, { bookingId: mine.id, scope: 'trip_view', actor: 'test' }));
		vi.advanceTimersByTime(1000);
		await world.edit(mine.id, { checkIn: day(10), checkOut: day(13), guestEmail: 'ben@example.com', guestPhone: '+66810000009' });
		await says('Ua', waiting);
		expect([await links(), await offer(mine.page), await offer({ token: issued!.token })]).toEqual([[], null, null]);
	});

	it('gives nothing to a My trip link made for another contact than the stay has now', async () => {
		const { t, stay, offer } = await setup();
		const mine = await stay();
		const issued = await t.run((ctx) => issueTripLink(ctx, { bookingId: mine.id, scope: 'trip_view', actor: 'test' }));
		expect(await offer({ token: issued!.token })).not.toBeNull();
		await t.run((ctx) => ctx.db.patch(mine.id, { guestPhone: '+66810000009' }));
		expect(await offer({ token: issued!.token })).toBeNull();
		expect(await offer(mine.page)).not.toBeNull();
	});
});

describe('booking messages on LINE', () => {
	it('says what came and what is left when a stay is part paid, with the page to pay it', async () => {
		const world = await setup(), { stay, link, confirm, pushes } = world;
		const mine = await stay({ amountPaid: 500_000 });
		await link(mine.page, 'Ua');
		await confirm(mine.id);
		expect(pushes[0].text.split('\n').slice(7, 10)).toEqual(['Paid: ฿5,000', 'Left to pay: ฿25,000', expect.stringMatching(/^https:\/\/resort\.example\/booking\/pay\?.+openExternalBrowser=1$/)]);
	});

	it('sends a short message in the guest’s language with the My trip link, once; what LINE accepted is sent, with no email', async () => {
		const world = await setup(), { stay, link, confirm, pushes, mails } = world;
		const mine = await stay({ guestLocale: 'de' });
		await link(mine.page, 'Ua');
		await confirm(mine.id);
		expect(pushes).toHaveLength(1);
		expect(pushes[0].to).toBe('Ua');
		expect(pushes[0].text.split('\n')).toEqual([expect.stringContaining('Villa Sample'), expect.stringMatching(/^Villa Sample · .+ – .+/),
			expect.stringMatching(/^Buchungsnummer: CONF-/), 'Check-in ist am Fr., 13. Nov. 2026 ab 14:00 Uhr.', 'Check-out ist am Mo., 16. Nov. 2026 bis 11:00 Uhr.', 'Adresse: 1 Sample Road', 'Kontakt: +66 81 000 0000 · stay@example.com', 'Noch zu zahlen: ฿30,000', expect.stringMatching(/^https:\/\/resort\.example\/de\/trip\/.+openExternalBrowser=1$/)]);
		expect(pushes[0].text).not.toMatch(/Emma|\+668|guest@/); // none of the guest's own; the resort's number is written with spaces
		expect(mails()).toHaveLength(0);
		await later(world);
		expect([pushes.length, mails().length]).toEqual([1, 0]);
		expect(await world.states()).toEqual(['confirmed sent line:sent']);
		expect((await world.jobs())[0].contactAt).toBeUndefined();
		expect(await world.t.run((ctx) => ctx.db.query('staffSends').collect())).toEqual([]);
	});

	describe('with a picture of the villa', () => {
		const pictured = async (does: LineDoes[] = []) => {
			vi.stubEnv('MESSAGING_IMAGE_SECRET', 'images_test_only');
			const world = await setup(), mine = await world.stay();
			await world.t.run(async (ctx) => { for (const villa of await ctx.db.query('properties').collect()) await ctx.db.patch(villa._id, { images: ['/villas/sample.webp'] }); });
			await world.link(mine.page, 'Ua');
			world.line.does.push(...does);
			await world.confirm(mine.id);
			return world;
		};

		it('goes as one card: the picture, and the same link as in its text', async () => {
			const { pushes, states, t } = await pictured();
			expect(pushes).toHaveLength(1);
			expect(pushes[0].card!.hero.url).toMatch(/^https:\/\/resort\.example\/api\/messaging\/image\?src=https%3A%2F%2Fresort\.example%2Fvillas%2Fsample\.webp&sig=/);
			expect(pushes[0].text.split('\n')).toContain(pushes[0].card!.footer.contents[0].action.uri);
			expect(await states()).toEqual(['confirmed sent line:sent']);
			expect(await t.run((ctx) => ctx.db.query('staffSends').collect())).toEqual([]);
		});

		it('asks again with the very same card and key after a lost answer', async () => {
			const world = await pictured(['lost', 'taken']);
			await later(world);
			expect(world.pushes).toEqual([world.pushes[0], world.pushes[0]]);
			expect(await world.states()).toEqual(['confirmed sent line:sent']);
		});

		it('goes as its text, under the same key, when LINE won’t take the card', async () => {
			const { pushes, states, mails } = await pictured(['refuse']);
			expect(pushes.map((push) => [push.key, push.card !== undefined])).toEqual([[pushes[0].key, true], [pushes[0].key, false]]);
			expect(pushes[1].text).toBe(pushes[0].text);
			expect([await states(), mails().length]).toEqual([['confirmed sent line:sent'], 0]);
		});

		it('the next app goes when LINE takes neither', async () => {
			const { pushes, states, mails } = await pictured(['refuse', 'refuse']);
			expect([pushes.length, await states(), mails().length]).toEqual([2, ['confirmed sent line:refused email:sent'], 1]);
		});
	});

	it('a lost answer is asked again with the same key, and counts as may have arrived', async () => {
		const world = await setup({ config: lineFirst({}, { waitMinutes: 0 }) }), { stay, link, confirm, pushes, line, mails } = world;
		const mine = await stay(), other = await stay({ guestName: 'Ben Sample', guestEmail: 'ben@example.com', guestPhone: '+66810000002', checkIn: day(20), checkOut: day(23) });
		await link(mine.page, 'Ua');
		await link(other.page, 'Ub');
		line.does.push('lost', 'taken');
		await confirm(mine.id);
		await later(world);
		expect(pushes.map((push) => push.key)).toEqual([pushes[0].key, pushes[0].key]);
		line.does.push('lost', 'lost', 'lost', 'lost');
		await confirm(other.id);
		await later(world);
		expect(mails()).toHaveLength(0);
		expect(await world.states()).toEqual(['confirmed sent line:sent', 'confirmed unsure line:no_answer']);
		expect((await world.jobs()).map((job) => job.contactAt !== undefined)).toEqual([false, true]);
	});

	it('a lost answer is followed by email once the wait is over', async () => {
		const world = await setup(), { stay, link, confirm, line, mails } = world;
		const mine = await stay();
		await link(mine.page, 'Ua');
		line.does.push('lost', 'lost', 'lost', 'lost');
		await confirm(mine.id);
		await world.until(Date.now() + 20 * 60_000, []);
		expect(mails()).toHaveLength(0);
		await later(world);
		expect([mails().length, await world.states()]).toEqual([1, ['confirmed sent line:no_answer email:sent']]);
	});

	it.each([[5, 1, 'confirmed sent line:guest_stopped email:sent'], [31, 0, 'confirmed sent line:sent']] as const)('blocking us %i minutes after an accepted push: %i email', async (minutes, emails, state) => {
		const world = await setup(), { stay, link, confirm, event, pushes, mails } = world;
		const mine = await stay(), other = await stay({ guestEmail: 'ben@example.com', guestPhone: '+66810000002', checkIn: day(20), checkOut: day(23) });
		await link(mine.page, 'Ua');
		await link(other.page, 'Ub');
		await confirm(mine.id);
		await confirm(other.id);
		await world.until(Date.now() + minutes * 60_000, []);
		await event('unfollow', 'Ua');
		expect([pushes.length, mails().length]).toEqual([2, emails]);
		expect(await world.states()).toEqual([state, 'confirmed sent line:sent']);
	});

	it.each([['used_up', 'quota'], ['refuse', 'refused']] as const)('LINE answers %s: the next app goes at once', async (does, code) => {
		const world = await setup(), { stay, link, confirm, line, mails } = world;
		const mine = await stay();
		await link(mine.page, 'Ua');
		line.does.push(does);
		await confirm(mine.id);
		expect([mails().length, await world.states()]).toEqual([1, [`confirmed sent line:${code} email:sent`]]);
	});

	it('uses the month’s last free messages, and moves on when they run out in the middle of a run', async () => {
		const world = await setup(), { stay, link, confirm, pushes, line, mails } = world;
		const mine = await stay(), other = await stay({ guestEmail: 'ben@example.com', guestPhone: '+66810000002', checkIn: day(20), checkOut: day(23) });
		await link(mine.page, 'Ua');
		await link(other.page, 'Ub');
		line.used = 299;
		line.does.push('accept', 'used_up');
		await confirm(mine.id);
		await confirm(other.id);
		expect([pushes.map((push) => push.to), mails().map((mail) => String(mail.to))]).toEqual([['Ua', 'Ub'], ['ben@example.com']]);
	});

	it('STOP ends both bookings of one LINE, answers once, and a later code is a new yes', async () => {
		const world = await setup(), { t, stay, link, says, confirm, pushes, replies, mails } = world;
		const mine = await stay(), other = await stay({ checkIn: day(20), checkOut: day(23) });
		await link(mine.page, 'Ua');
		await link(other.page, 'Ua');
		replies.length = 0;
		await says('Ua', 'stop');
		await says('Ua', 'Stop please');
		expect(replies).toEqual([expect.stringContaining('no more booking updates from us on LINE')]);
		const chat = await t.run(async (ctx) => ({ lines: (await ctx.db.query('messages').collect()).map((item) => item.role), events: (await ctx.db.query('channelEvents').collect()).filter((item) => item.status === 'received').length }));
		expect([chat.lines.filter((role) => role === 'assistant'), chat.events]).toEqual([['assistant'], 0]);
		await confirm(mine.id);
		expect([pushes.length, mails().length]).toEqual([0, 1]);
		expect((await t.run((ctx) => ctx.db.query('notificationStops').collect())).map((row) => row.app)).toEqual(['line']);
		vi.advanceTimersByTime(1000);
		await link(other.page, 'Ua');
		await confirm(other.id);
		expect(pushes).toHaveLength(1);
	});

	it('blocking us between due and send ends LINE; adding us again does not start it', async () => {
		const world = await setup(), { t, stay, link, event, pushes, mails } = world;
		const mine = await stay();
		await link(mine.page, 'Ua');
		// Confirmed, and the push queued but not yet out.
		await world.admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: mine.id, action: 'confirm' });
		const job = (await world.jobs())[0];
		await t.mutation(internal.notifications.run.step, { jobId: job._id });
		expect(await t.run((ctx) => ctx.db.query('staffSends').collect())).toHaveLength(1);
		vi.advanceTimersByTime(1);
		await t.mutation(internal.messaging.lineGuest.unfollowed, { signals: [{ lineUserId: 'Ua', at: Date.now() }] });
		await world.settle();
		expect([pushes.length, mails().length, await world.states()]).toEqual([0, 1, ['confirmed sent line:guest_stopped email:sent']]);
		vi.advanceTimersByTime(1000);
		await event('follow', 'Ua');
		await world.cancel(mine.id);
		expect([pushes.length, mails().length]).toEqual([0, 2]);
	});

	it('LINE takes the signed unfollow event', async () => {
		const world = await setup(), { t, stay, link, event } = world;
		const mine = await stay();
		await link(mine.page, 'Ua');
		await event('unfollow', 'Ua');
		await event('unfollow', 'Unobody');
		expect((await t.run((ctx) => ctx.db.query('notificationStops').collect())).map((row) => row.address)).toEqual(['Ua']);
	});

	it('nothing goes to the LINE once the booking is another person’s, and a deleted booking keeps none', async () => {
		const world = await setup(), { t, stay, link, confirm, pushes, mails } = world;
		const mine = await stay(), gone = await stay();
		await link(mine.page, 'Ua');
		await link(gone.page, 'Ub');
		await t.run((ctx) => ctx.db.patch(mine.id, { guestPhone: '+66810000009', guestEmail: 'ben@example.com' }));
		await confirm(mine.id);
		expect([pushes.length, mails().length]).toEqual([0, 1]);
		await t.run(async (ctx) => { const { removeNotifications } = await import('./model'); await removeNotifications(ctx, 'stay', gone.id); });
		expect(await t.run(async (ctx) => [(await ctx.db.query('lineLinks').collect()).length, (await ctx.db.query('lineLinkCodes').collect()).length])).toEqual([1, 1]);
	});

	it('a pause holds the message and sends nothing', async () => {
		const world = await setup(), { stay, link, confirm, pushes, mails } = world;
		const mine = await stay();
		await link(mine.page, 'Ua');
		await world.pause();
		await confirm(mine.id);
		await later(world);
		expect([pushes.length, mails().length, await world.states()]).toEqual([0, 0, ['confirmed held paused']]);
	});
});

describe('booked in our LINE chat', () => {
	it('goes on LINE first without any code', async () => {
		const world = await setup({ config: lineFirst({}, { ownFirst: true, usual: { ...config().usual } }) }), { chatStay, confirm, offer, pushes, mails } = world;
		const chat = await chatStay('Uchat');
		expect(await offer(chat.page)).toMatchObject({ linked: true });
		await confirm(chat.id);
		await later(world);
		expect([pushes.map((push) => push.to), mails().length]).toEqual([['Uchat'], 0]);
		expect(await world.states()).toEqual(['confirmed sent line:sent']);
		expect((await world.jobs())[0].contactAt).toBeUndefined();
	});

	it('does not once staff gave the booking to somebody else, or after the chat said stop', async () => {
		const world = await setup(), { chatStay, confirm, says, pushes } = world;
		const moved = await chatStay('Uchat'), stopped = await chatStay('Uother', { checkIn: day(20), checkOut: day(23) });
		await confirm(moved.id);
		await later(world);
		pushes.length = 0;
		vi.advanceTimersByTime(1000);
		await world.admin.mutation(api.bookings.commands.editBooking.editBooking, {
			bookingId: moved.id, ...world.guest, guestName: 'Ben Sample', guestPhone: '+66810000009', guestEmail: 'ben@example.com', checkIn: day(11), checkOut: day(14),
			expectedRevision: (await world.read(moved.id)).revision ?? 0,
		});
		await world.settle();
		await says('Uother', 'STOP');
		await confirm(stopped.id);
		await later(world);
		expect(pushes).toEqual([]);
	});
});

describe('what the flight question needs', () => {
	const soon = (locale: 'en' | 'de', nights: number) => ({ guestLocale: locale, nights, checkIn: day(10), checkOut: day(10 + nights) });
	const trip = { config: lineFirst({ trip: { on: true, times: [{ id: 'a', n: 7, unit: 'day', at: '09:00' }] }, before: { on: false, times: [{ id: 'a', n: 3, unit: 'day', at: '09:00' }] }, arrive: { on: false, times: [{ id: 'a', n: 0, unit: 'day', at: '09:00' }] } }) };

	it('the free pick-up is offered in the LINE text, in the guest’s language, and LINE is enough', async () => {
		const world = await setup(trip), { stay, link, confirm, pushes, mails } = world;
		const mine = await stay(soon('de', 3));
		await link(mine.page, 'Ua');
		await confirm(mine.id);
		pushes.length = 0;
		const before = mails().length;
		await world.until(at(3, '12:00'));
		expect(pushes).toHaveLength(1);
		expect(pushes[0].text).toContain('Schreiben Sie Flugnummer und Landezeit hier in diesen Chat');
		expect(mails().length - before).toBe(0);
	}, 60_000);

	it('without a question the message goes by LINE alone', async () => {
		const world = await setup(trip), { stay, link, confirm, pushes, mails } = world;
		const mine = await stay(soon('en', 2));
		await link(mine.page, 'Ua');
		await confirm(mine.id);
		pushes.length = 0;
		await world.until(at(3, '12:00'));
		expect([pushes.length, mails().length]).toEqual([1, 0]);
		expect(pushes[0].text).not.toContain('flight');
	}, 60_000);

	it('an airport ride without a flight asks for it on LINE', async () => {
		const world = await spa({ config: lineFirst({ booked: { on: true } }) }), line = fakeLine(), made = { ...world, ...guests(world) };
		const rideId = await world.service('airport-transfer', 'Airport transfer', { price: 80_000 });
		const mine = await made.stay({ guestEmail: 'guest@example.com', checkIn: day(2), checkOut: day(4) });
		await made.confirm(mine.id);
		await made.link(mine.page, 'Ua');
		line.pushes.length = 0;
		const before = world.mails().length;
		const id = await world.desk(2, '14:00', { serviceId: rideId, bookingId: mine.id, guestName: 'Emma Sample' });
		await world.t.run((ctx) => ctx.db.insert('appointmentIntakeAnswers', { appointmentId: id, subject: 'activity', revision: 1, bookingAnswers: { airport: true } as never, snapshot: { revision: 'sample', fields: [] } as never }));
		await later(world);
		expect(line.pushes).toHaveLength(1);
		expect(line.pushes[0].text).toContain('Send it here in this chat, so your driver knows.');
		expect(world.mails().length - before).toBe(0);
	}, 60_000);
});

describe('a guest answers the flight question on LINE', () => {
	const trip = lineFirst({ trip: { on: true, times: [{ id: 'a', n: 7, unit: 'day', at: '09:00' }] }, before: { on: false, times: [] }, arrive: { on: false, times: [] } });
	/** An AI that answers everything it is asked. */
	const aiOn = () => {
		vi.stubEnv('AI_API_KEY', 'test-only');
		const before = globalThis.fetch;
		vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => !String(url).endsWith('/chat/completions') ? await before(url, init)
			: new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Happy to help. [[ANSWERED]]' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
	};
	/** "Before they fly" went to LINE at 09:00 on day 3 and asked for the flight; the chat's AI is on. */
	const asked = async (chat: 'linked' | 'booked_there' = 'linked') => {
		const world = await setup({ config: trip }), { t, stay, chatStay, link, confirm, pushes } = world;
		aiOn();
		const fields = { nights: 3, checkIn: day(10), checkOut: day(13) };
		const mine = chat === 'linked' ? await stay(fields) : await chatStay('Ua', fields);
		if (chat === 'linked') await link(mine.page, 'Ua');
		await confirm(mine.id);
		pushes.length = 0;
		await world.until(at(3, '12:00'));
		expect(pushes).toHaveLength(1);
		/** Each line of the chat: who is to answer it and what staff read below it. */
		const lines = async (lineUserId = 'Ua') => {
			const { events, messages } = await t.run(async (ctx) => {
				const session = (await ctx.db.query('conversations').collect()).find((row) => row.channelRecipientId === lineUserId)!;
				return { events: await ctx.db.query('channelEvents').collect(), messages: await ctx.db.query('messages').withIndex('by_session', (q) => q.eq('sessionId', session._id)).collect() };
			});
			return messages.filter((line) => line.role === 'user').map((line) => [line.content, events.find((event) => event.userMessageId === line._id)?.status === 'ignored' ? 'staff' : 'AI', line.about?.asked ?? null]);
		};
		return { ...world, mine, lines };
	};

	it.each(['linked', 'booked_there'] as const)('%s: the flight goes to staff with the message it answers, anything else stays with the chat', async (chat) => {
		const { says, lines, mine, t } = await asked(chat);
		await says('Ua', 'Is there a gym?');
		await says('Ua', 'XX 123, 14:20');
		await says('Ua', 'Can we have dinner at 19:00?');
		expect(await lines()).toEqual([['Is there a gym?', 'AI', 'flight'], ['XX 123, 14:20', 'staff', 'flight'], ['Can we have dinner at 19:00?', 'AI', null]]);
		const about = (await t.run((ctx) => ctx.db.query('messages').collect())).find((line) => line.content === 'XX 123, 14:20')!.about;
		expect(about).toEqual({ message: 'trip', at: at(3, '09:00'), subjectType: 'stay', subjectId: mine.id, asked: 'flight' });
	});

	it('a time said to the AI’s own question is the chat’s', async () => {
		const { says, lines, mine, t } = await asked();
		await says('Ua', 'Hello');
		await t.run(async (ctx) => {
			const session = (await ctx.db.query('conversations').collect()).find((row) => row.channelRecipientId === 'Ua')!;
			await ctx.db.patch(session._id, { pendingCancellation: { bookingId: mine.id, createdAt: Date.now() - 5 * 60_000 } });
		});
		await says('Ua', 'Yes, 15:00 is fine');
		await says('Ua', 'XX 123');
		expect((await lines()).slice(1).map(([, to]) => to)).toEqual(['AI', 'staff']);
	});

	it.each([['almost three days later', at(6, '08:59'), 'staff'], ['more than three days later', at(6, '09:01'), 'AI']] as const)('%s', async (_name, time, to) => {
		const { says, lines, until } = await asked();
		await until(time);
		await says('Ua', 'XX 123');
		expect((await lines()).map(([, who]) => who)).toEqual([to]);
	});

	it('is not taken from another chat, nor from one the booking has left', async () => {
		const { says, lines, link, mine } = await asked('booked_there');
		await says('Ub', 'XX 123');
		expect(await lines('Ub')).toEqual([['XX 123', 'AI', null]]);
		await link(mine.page, 'Uc');
		await says('Ua', 'XX 123');
		expect(await lines()).toEqual([['XX 123', 'AI', null]]);
	});

	it('still goes to staff after STOP', async () => {
		const { says, lines } = await asked();
		await says('Ua', 'STOP');
		await says('Ua', 'XX 123');
		expect((await lines()).slice(-1)[0]).toEqual(['XX 123', 'staff', 'flight']);
	});

	it('is the chat’s as always once the owner turns LINE off', async () => {
		const { says, lines, t } = await asked();
		await t.run(async (ctx) => {
			const row = (await ctx.db.query('notificationSettings').first())!;
			await ctx.db.patch(row._id, { config: { ...row.config, allowed: { ...row.config.allowed, line: false } } });
		});
		await says('Ua', 'XX 123');
		expect(await lines()).toEqual([['XX 123', 'AI', null]]);
	});
});

describe('a flight question about a ride on a stay booked in the chat', () => {
	/** The guest booked their stay in our LINE chat; the desk put an airport ride on it, and LINE asked for the flight. */
	const ride = async () => {
		const world = await spa({ config: lineFirst({ booked: { on: true } }) }), line = fakeLine(), made = { ...world, ...guests(world) };
		vi.stubEnv('AI_API_KEY', 'test-only');
		const before = globalThis.fetch;
		vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => !String(url).endsWith('/chat/completions') ? await before(url, init)
			: new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Happy to help. [[ANSWERED]]' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
		const rideId = await world.service('airport-transfer', 'Airport transfer', { price: 80_000 });
		const mine = await made.chatStay('Uchat', { guestEmail: 'guest@example.com', checkIn: day(2), checkOut: day(4) });
		await made.confirm(mine.id);
		line.pushes.length = 0;
		const id = await world.desk(2, '14:00', { serviceId: rideId, bookingId: mine.id, guestName: 'Emma Sample' });
		await world.t.run((ctx) => ctx.db.insert('appointmentIntakeAnswers', { appointmentId: id, subject: 'activity', revision: 1, bookingAnswers: { airport: true } as never, snapshot: { revision: 'sample', fields: [] } as never }));
		await later(world);
		expect(line.pushes.map((push) => push.text).join()).toContain('so your driver knows.');
		const reply = async () => {
			await made.says('Uchat', 'XX 123, 14:20');
			const sent = await world.t.run((ctx) => ctx.db.query('messages').collect());
			const event = (await world.t.run((ctx) => ctx.db.query('channelEvents').collect())).find((row) => row.userMessageId === sent.find((item) => item.content === 'XX 123, 14:20')!._id)!;
			const alerts = (await world.t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).filter((job) => job.name.includes('sendStaffAlert'));
			return { toAi: event.status !== 'ignored', alerts: alerts.map((job) => (job.args[0] as { lastMessage: string }).lastMessage), about: sent.find((item) => item.content === 'XX 123, 14:20')!.about };
		};
		return { ...world, id, mine, reply };
	};

	it('the flight goes to staff with the ride named, and the AI does not answer', async () => {
		const { reply, id } = await ride();
		expect(await reply()).toMatchObject({ toAi: false, alerts: ['XX 123, 14:20'], about: { subjectType: 'appointment', subjectId: id, asked: 'flight' } });
	}, 60_000);

	it('a ride that is another guest’s by now is not brought in through the stay', async () => {
		const { reply, id, t } = await ride();
		await t.run((ctx) => ctx.db.patch(id, { guestName: 'Ben Sample', guestPhone: '+66810000002', guestEmail: 'ben@example.com' }));
		expect(await reply()).toMatchObject({ toAi: true, alerts: [], about: undefined });
	}, 60_000);
});

describe('two profiles of one guest are merged', () => {
	const scenarios = [
		['merged only', ['merge'], true],
		['given to another customer, then that one merged', ['other', 'merge'], false],
		['merged, then given to another customer', ['merge', 'other'], false],
	] as const;
	const cases = (['code link', 'chat booking'] as const).flatMap((kind) => scenarios.map(([name, steps, stays]) => [kind, name, steps, stays] as const));

	it.each(cases)('%s, %s: LINE stays only for the same person', async (kind, _name, steps, stays) => {
		const world = await setup(), { t, admin, stay, chatStay, link, confirm, offer, pushes, settle } = world;
		const customer = async (name: string) => await t.run((ctx) => insertRow(ctx, 'customers', { name, revision: 0 }, new Map())) as Id<'customers'>;
		const [mineFirst, kept, another, anotherKept] = [await customer('Emma'), await customer('Emma Sample'), await customer('Ben'), await customer('Ben Sample')];
		const mine = kind === 'code link' ? await stay({ customerId: mineFirst }) : await chatStay('Ua', { customerId: mineFirst });
		if (kind === 'code link') await link(mine.page, 'Ua');
		const issued = await t.run((ctx) => issueTripLink(ctx, { bookingId: mine.id, scope: 'trip_view', actor: 'test' }));
		let now = mineFirst;
		const merge = async (sourceId: Id<'customers'>, destinationId: Id<'customers'>) => {
			const revision = async (id: Id<'customers'>) => (await t.run((ctx) => ctx.db.get(id)))!.revision ?? 0;
			await admin.mutation(api.pos.customers.mergeCustomers, { sourceId, destinationId, sourceRevision: await revision(sourceId), destinationRevision: await revision(destinationId), reason: 'Same guest', idempotencyKey: `merge-${sourceId}` });
			await settle();
			expect((await world.read(mine.id)).customerId).toBe(destinationId);
		};
		for (const step of steps) {
			vi.advanceTimersByTime(1000);
			if (step === 'merge') {
				const into = now === mineFirst ? kept : anotherKept;
				await merge(now, into);
				now = into;
			} else {
				const current = await world.read(mine.id);
				await admin.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: mine.id, customerId: another, expected: { customerId: now, source: current.customerLink?.source ?? null, review: false } });
				now = another;
			}
		}
		expect((await offer({ token: issued!.token })) !== null).toBe(stays);
		await confirm(mine.id);
		expect(pushes.map((push) => push.to)).toEqual(stays ? ['Ua'] : []);
		expect((await admin.query(api.notifications.admin.forSubject, { subjectType: 'stay', subjectId: mine.id, seenOn: day(0) }))!.lineEnded).toBe(stays ? null : 'contact_changed');
	}, 60_000);
});

describe('LINE was never on', () => {
	it('a booking does not say its LINE updates ended', async () => {
		const world = await setup({ config: config() }), { t, chatStay, admin } = world;
		const mine = await chatStay('Uchat');
		vi.advanceTimersByTime(1000);
		await t.run((ctx) => ctx.db.patch(mine.id, { guestPhone: '+66810000009', guestEmail: 'ben@example.com' }));
		await world.admin.mutation(api.bookings.commands.editBooking.editBooking, {
			bookingId: mine.id, ...world.guest, guestName: 'Ben Sample', guestPhone: '+66810000008', guestEmail: 'ben2@example.com', checkIn: day(10), checkOut: day(13),
			expectedRevision: (await world.read(mine.id)).revision ?? 0,
		});
		expect((await admin.query(api.notifications.admin.forSubject, { subjectType: 'stay', subjectId: mine.id, seenOn: day(0) }))!.lineEnded).toBeNull();
	});
});

describe('a block before the owner saved any settings', () => {
	it('counts once sending starts: nothing goes to that LINE', async () => {
		const world = await resort(undefined), fake = fakeLine(), made = { ...world, ...guests(world) };
		const chat = await made.chatStay('Uchat');
		await made.event('unfollow', 'Uchat');
		await made.event('unfollow', 'Ustranger');
		expect((await world.t.run((ctx) => ctx.db.query('notificationStops').collect())).map((stop) => stop.address)).toEqual(['Uchat']);
		expect([fake.pushes, fake.replies, await world.t.run((ctx) => ctx.db.query('notificationJobs').collect())]).toEqual([[], [], []]);
		vi.advanceTimersByTime(1000);
		await world.t.run((ctx) => ctx.db.insert('notificationSettings', { key: 'default', on: true, since: Date.now(), config: lineFirst(), revision: 1, updatedAt: Date.now(), updatedBy: 'desk@example.com' }));
		await made.confirm(chat.id);
		await later(world);
		expect(fake.pushes).toEqual([]);
	}, 60_000);
});

describe('words that only look like a code', () => {
	it('“PLEASE SEND THE LINK YESTERDAY” is an ordinary line of the chat', async () => {
		const { says, replies, t } = await setup();
		await says('Ua', 'PLEASE SEND THE LINK YESTERDAY');
		expect((await t.run((ctx) => ctx.db.query('messages').collect())).map((line) => line.content)).toContain('PLEASE SEND THE LINK YESTERDAY');
		expect(replies.join()).not.toContain('code');
	});
});

describe('a booking that staff correct', () => {
	const listed = async (world: Awaited<ReturnType<typeof setup>>, bookingId: Id<'bookings'>) =>
		(await world.admin.query(api.notifications.admin.forSubject, { subjectType: 'stay', subjectId: bookingId, seenOn: day(0) }))!.lineEnded;

	it.each([
		['a corrected name', { guestName: 'Emily Sample' }],
		['a new phone, the same email', { guestPhone: '+66810000009' }],
		['a new email, the same phone', { guestEmail: 'new@example.com' }],
		['a removed email, the same phone', { guestEmail: undefined }],
	])('keeps its LINE after %s', async (_name, change) => {
		const world = await setup(), { t, stay, link, offer } = world;
		const mine = await stay();
		await link(mine.page, 'Ua');
		await t.run((ctx) => ctx.db.patch(mine.id, change));
		expect([(await offer(mine.page))?.linked ?? null, await listed(world, mine.id)]).toEqual([true, null]);
	});

	it.each([
		['another phone and email', async () => ({ guestPhone: '+66810000009', guestEmail: 'new@example.com' })],
		['another customer', async (world: World) => ({ customerId: await world.t.run((ctx) => insertRow(ctx, 'customers', {}, new Map())) })],
	])('ends it for %s, and staff see why', async (_name, change) => {
		const world = await setup(), { t, stay, link, confirm, pushes } = world;
		const first = await t.run((ctx) => insertRow(ctx, 'customers', {}, new Map()));
		const mine = await stay({ customerId: first as Id<'customers'> });
		await link(mine.page, 'Ua');
		const patch = await change(world);
		await t.run((ctx) => ctx.db.patch(mine.id, patch as never));
		await confirm(mine.id);
		expect([pushes.length, await listed(world, mine.id)]).toEqual([0, 'contact_changed']);
	});

	it('keeps the chat it was booked in when staff add the email it never had', async () => {
		const world = await setup(), { chatStay, offer, confirm, pushes } = world;
		const chat = await chatStay('Uchat');
		vi.advanceTimersByTime(1000);
		await world.admin.mutation(api.bookings.commands.editBooking.editBooking, {
			bookingId: chat.id, ...world.guest, guestName: 'Emma Sample', checkIn: day(10), checkOut: day(13), expectedRevision: (await world.read(chat.id)).revision ?? 0,
		});
		await world.settle();
		expect(await offer(chat.page)).toMatchObject({ linked: true });
		await confirm(chat.id);
		expect(pushes.map((push) => push.to)).toContain('Uchat');
	});
});

describe('codes, stops and other LINEs', () => {
	it('tells the LINE that lost the booking once, without a word about it, in its own language', async () => {
		const world = await setup(), { stay, link, pushes, chatStay, code, says } = world;
		const mine = await stay();
		await link(mine.page, 'Ua', 'de');
		await link(mine.page, 'Ua');
		expect(pushes).toEqual([]);
		await link(mine.page, 'Ub', 'de');
		expect(pushes.map((push) => [push.to, push.text])).toEqual([['Ua', 'Updates about this booking now go to another LINE.']]);
		pushes.length = 0;
		const chat = await chatStay('Uchat', { checkIn: day(20), checkOut: day(23) });
		await says('Uc', await code(chat.page));
		expect(pushes.map((push) => push.to)).toEqual(['Uchat']);
		expect(pushes[0].text).not.toMatch(/Emma|Villa|\d/);
	});

	it('keeps the page’s language for a booking that had none', async () => {
		const world = await setup(), { stay, link, confirm, pushes, read } = world;
		const mine = await stay(), other = await stay({ guestLocale: 'th', checkIn: day(20), checkOut: day(23) });
		await link(mine.page, 'Ua', 'de');
		await link(other.page, 'Ub', 'de');
		expect([(await read(mine.id)).guestLocale, (await read(other.id)).guestLocale]).toEqual(['de', 'th']);
		await confirm(mine.id);
		expect(pushes[0].text).toContain('/de/trip/');
	});

	it('takes the code with any dash or a space in it', async () => {
		const world = await setup(), { stay, code, says, links } = world;
		const mine = await stay();
		for (const [index, dash] of [' ', '\u2013', '\u2014', '\u2212', '\uff0d'].entries()) {
			await says(`U${index}`, (await code(mine.page)).replace('-', dash));
			expect(await links()).toEqual([`${mine.id} U${index}`]);
		}
	});

	it('does not promise updates for a booking whose messages staff turned off meanwhile', async () => {
		const world = await setup(), { t, stay, code, says, links, replies } = world;
		const mine = await stay();
		const text = await code(mine.page);
		await t.run((ctx) => ctx.db.patch(mine.id, { guestEmailsOff: true }));
		await says('Ua', text);
		expect([await links(), replies]).toEqual([[], ['We can’t send updates about this booking on LINE. Write to us here if you need help.']]);
	});

	it('answers a second STOP after a new code', async () => {
		const world = await setup(), { stay, link, says, replies } = world;
		const mine = await stay();
		await link(mine.page, 'Ua');
		await says('Ua', 'STOP');
		vi.advanceTimersByTime(1000);
		await link(mine.page, 'Ua');
		await says('Ua', 'STOP');
		expect(replies.filter((reply) => reply.includes('no more booking updates'))).toHaveLength(2);
	});

	it.each([['cancelled', { status: 'cancelled' as const }, 1], ['long over', { checkIn: day(-60), checkOut: day(-57) }, 0]])('leaves “stop” to the chat when its only booking is %s', async (_name, fields, noted) => {
		const world = await setup(), { t, chatStay, says, replies } = world;
		await chatStay('Uchat', fields);
		await says('Uchat', 'stop');
		// The chat's own answer, not ours.
		expect(replies.join(' ')).not.toContain('booking updates');
		expect(await t.run(async (ctx) => [(await ctx.db.query('notificationStops').collect()).length, (await ctx.db.query('messages').collect()).map((item) => item.role)[0]])).toEqual([noted, 'user']);
	});
});

describe('what the settings page will read', () => {
	it('says whether LINE is set up and what is left this month, to the team’s managers only', async () => {
		const world = await setup(), { t, admin, line } = world;
		expect(await admin.query(api.notifications.lineGuest.state, {})).toEqual({ ready: true, missing: null, allowed: true });
		line.used = 120;
		expect(await admin.action(api.notifications.lineGuest.quota, {})).toEqual({ state: 'limited', left: 180, limit: 300 });
		const cashier = await world.staff('cashier');
		for (const who of [t, cashier]) {
			await expect(who.query(api.notifications.lineGuest.state, {})).rejects.toThrow();
			await expect(who.action(api.notifications.lineGuest.quota, {})).rejects.toThrow();
		}
		vi.stubEnv('LINE_CHANNEL_SECRET', '');
		expect(await admin.query(api.notifications.lineGuest.state, {})).toEqual({ ready: false, missing: 'account', allowed: true });
		expect(await admin.action(api.notifications.lineGuest.quota, {})).toEqual({ state: 'unknown', left: null, limit: null });
	});
});

describe('appointments', () => {
	async function spaSetup() {
		const world = await spa({ config: lineFirst({ booked: { on: true }, dropped: { on: true } }) }), line = fakeLine();
		return { ...world, ...line, ...guests(world) };
	}

	it('go to the stay’s LINE only when every appointment in the message is that guest’s', async () => {
		const world = await spaSetup(), { stay, link, confirm, pushes, t } = world;
		const mine = await stay({ guestEmail: 'guest@example.com', checkIn: day(1), checkOut: day(5) });
		await confirm(mine.id);
		await link(mine.page, 'Ua');
		pushes.length = 0;
		const own = await world.desk(2, '14:00', { bookingId: mine.id, guestName: 'Emma Sample' });
		await later(world);
		expect(pushes).toHaveLength(1);
		expect(pushes[0].to).toBe('Ua');
		expect(pushes[0].text).toContain('14:00');
		expect(pushes[0].text).not.toContain('Emma');
		pushes.length = 0;
		// Somebody else under the same stay, with their own phone and email.
		await world.desk(3, '10:00', { bookingId: mine.id, guestName: 'Ben Sample', guestPhone: '+66810000007', guestEmail: 'ben@example.com' });
		await later(world);
		expect(pushes).toEqual([]);
		expect((await t.run((ctx) => ctx.db.get(own)))!.bookingId).toBe(mine.id);
	}, 60_000);

	it('keep to the chat they were booked in', async () => {
		const world = await spaSetup(), { t, pushes } = world;
		const chatSessionId = await t.run((ctx) => ctx.db.insert('conversations', { channel: 'line', visitorId: 'line:Uspa', channelRecipientId: 'Uspa', lastSeenAt: Date.now(), createdAt: Date.now(), messageCount: 0 }));
		const id = await world.desk(2, '14:00');
		await later(world);
		pushes.length = 0;
		await t.run((ctx) => ctx.db.patch(id, { source: 'line', chatSessionId }));
		await world.until(at(1, '12:00'));
		expect(pushes.map((push) => push.to)).toEqual(['Uspa']);
	}, 60_000);

	it('are called off on LINE when the only attempt that may have arrived was never answered', async () => {
		const world = await spaSetup(), { t, pushes, line } = world;
		const chatSessionId = await t.run((ctx) => ctx.db.insert('conversations', { channel: 'line', visitorId: 'line:Uspa', channelRecipientId: 'Uspa', lastSeenAt: Date.now(), createdAt: Date.now(), messageCount: 0 }));
		// The answer is lost, the retry is refused, and there is no email to follow.
		line.does = ['lost', 'refuse'];
		const id = await world.desk(2, '14:00', { guestEmail: '' });
		await t.run((ctx) => ctx.db.patch(id, { source: 'line', chatSessionId }));
		await later(world);
		expect(pushes).toHaveLength(2);
		pushes.length = 0;
		await world.cancel(id);
		await later(world);
		expect(pushes.map((push) => push.text)).toEqual([expect.stringContaining('cancelled')]);
	}, 60_000);
});

describe('a LINE linked to the booking is the guest’s own app', () => {
	const usual = config();
	const newDates = async (world: Pick<World, 'admin' | 'read' | 'settle' | 'guest'>, bookingId: Id<'bookings'>) => {
		await world.admin.mutation(api.bookings.commands.editBooking.editBooking, {
			bookingId, ...world.guest, guestName: 'Emma Sample', guestEmail: 'guest@example.com', checkIn: day(5), checkOut: day(10), expectedRevision: (await world.read(bookingId)).revision ?? 0,
		});
		await world.settle();
	};
	/** The shipped order: WhatsApp, then email, then LINE. */
	const shipped = (ownFirst: boolean) => config({ confirmed: { on: true }, changed: { on: true }, booked: { on: true }, moved: { on: true } }, {
		allowed: { whatsapp: false, email: true, line: true }, ownFirst,
		usual: { ...usual.usual, guest: { order: ['whatsapp', 'email', 'line'], use: { whatsapp: 'turn', email: 'turn', line: 'turn' } } },
	});

	it.each([[true, 2, 0], [false, 0, 2]] as const)('own app first %s: new dates and a moved massage, %i on LINE and %i by email', async (ownFirst, onLine, byEmail) => {
		const made = await spa({ config: shipped(ownFirst) }), world = { ...made, ...fakeLine(), ...guests(made) }, { stay, link, confirm, pushes, mails } = world;
		const mine = await stay({ guestEmail: 'guest@example.com', checkIn: day(5), checkOut: day(9) });
		await confirm(mine.id);
		await link(mine.page, 'Ua');
		const massage = await world.desk(6, '14:00', { bookingId: mine.id, guestName: 'Emma Sample' });
		await later(world);
		const before = [pushes.length, mails().length];
		await newDates(world, mine.id);
		await world.settle();
		await world.move(massage, 6, '16:00');
		await later(world);
		expect([pushes.length - before[0], mails().length - before[1]]).toEqual([onLine, byEmail]);
	}, 60_000);

	it('passes to email only when LINE does not take it, and ends with the link', async () => {
		const world = await setup({ config: shipped(true) }), { stay, link, confirm, pushes, mails, line, t } = world;
		const mine = await stay({ guestEmail: 'guest@example.com', checkIn: day(5), checkOut: day(9) });
		await link(mine.page, 'Ua');
		line.does = ['refuse'];
		await confirm(mine.id);
		await later(world);
		expect([pushes.length, mails().length]).toEqual([1, 1]);
		await t.run(async (ctx) => { for (const row of await ctx.db.query('lineLinks').collect()) await ctx.db.patch(row._id, { endedAt: Date.now() }); });
		await newDates(world, mine.id);
		await later(world);
		expect([pushes.length, mails().length]).toEqual([1, 2]);
	}, 60_000);
});

describe('one booking page cannot use up the month', () => {
	it('tells the LINE that lost the updates at most once a day', async () => {
		const world = await setup(), { stay, link, confirm, pushes, t } = world;
		const mine = await stay();
		await confirm(mine.id);
		const moved = () => pushes.filter((push) => push.text.includes('another LINE')).length;
		for (const who of ['Ua', 'Ub', 'Ua']) await link(mine.page, who);
		expect(moved()).toBe(1);
		// A day later.
		await t.run(async (ctx) => { for (const row of await ctx.db.query('lineLinks').collect()) if (row.movedNoticeAt) await ctx.db.patch(row._id, { movedNoticeAt: row.movedNoticeAt - 25 * 60 * 60_000 }); });
		await link(mine.page, 'Ub');
		expect(moved()).toBe(2);
	});

	it('makes at most ten codes a day for it', async () => {
		const world = await setup(), { stay, code } = world;
		const mine = await stay();
		for (let made = 0; made < 10; made++) {
			if (made === 6) vi.setSystemTime(Date.now() + 61 * 60_000);
			await code(mine.page);
		}
		vi.setSystemTime(Date.now() + 61 * 60_000);
		await expect(code(mine.page)).rejects.toMatchObject({ data: { code: 'line_codes_day' } });
		vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
		await code(mine.page);
	});
});
