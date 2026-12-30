// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { at, closeResort, day, openResort, resort } from '../testing/notifications.test-support';
import { both, whatsappResort, yes } from '../testing/whatsapp.test-support';

/** An email that comes back. Resend tells us through the same signed webhook as inbound mail, whether that is on or not. */
const SECRET = `whsec_${btoa('test-only-signing-key')}`;
beforeEach(() => { openResort(); vi.stubEnv('RESEND_INBOUND_WEBHOOK_SECRET', SECRET); vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', ''); });
afterEach(closeResort);

type World = Awaited<ReturnType<typeof resort>>;
type Event = 'bounced' | 'complained' | 'failed' | 'suppressed' | 'delivered';
async function tell({ t, settle }: World, event: Event, emailId: string, data: Record<string, unknown> = {}, sign = true) {
	const raw = JSON.stringify({ type: `email.${event}`, created_at: new Date().toISOString(), data: { email_id: emailId, to: ['guest@example.com'], ...data } });
	const seconds = Math.floor(Date.now() / 1000), key = await crypto.subtle.importKey('raw', new TextEncoder().encode('test-only-signing-key'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`evt_1.${seconds}.${raw}`));
	const response = await t.fetch('/email/webhook', { method: 'POST', body: raw, headers: { 'svix-id': 'evt_1', 'svix-timestamp': String(seconds), 'svix-signature': `v1,${sign ? btoa(String.fromCharCode(...new Uint8Array(mac))) : 'A'.repeat(43) + '='}` } });
	await settle();
	return { status: response.status, body: await response.json() as unknown };
}
const permanent = { bounce: { type: 'Permanent', subType: 'General', message: 'Private words of the mail server about guest@example.com' } };
const temporary = { bounce: { type: 'Transient', subType: 'MailboxFull', message: 'Private words of the mail server' } };
/** Email first, WhatsApp after it. */
const emailFirst = () => { const settings = both(); return { ...settings, usual: { ...settings.usual, guest: { ...settings.usual.guest, order: ['email' as const, 'whatsapp' as const, 'line' as const] } } }; };

async function mailed() {
	const world = await whatsappResort({ config: emailFirst() });
	const stay = await world.book({ status: 'confirmed', whatsappUpdates: yes });
	await world.until(at(3, '09:00'));
	expect([world.sentMail().length, world.texts()]).toEqual([1, []]);
	return { ...world, stay };
}

describe('a returned email', () => {
	it('starts the next app at once, and that address gets no second email until it changes', async () => {
		const world = await mailed(), { receipt, until, texts, sentMail, states, stay, edit, sent } = world;
		expect(await tell(world, 'bounced', 'email-1', permanent)).toEqual({ status: 200, body: { ok: true, processed: 1 } });
		expect([texts(), await states()]).toEqual([['3 09:00 stay_trip_pickup_v1 en'], ['trip trying email:returned whatsapp:sent']]);
		await receipt(0, 'delivered');
		await until(at(7, '09:00'));
		await receipt(1, 'delivered');
		expect(sentMail()).toHaveLength(1);
		expect(await states()).toEqual(['trip sent email:returned whatsapp:delivered', 'before sent email:address_dead whatsapp:delivered']);
		await edit(stay, { checkIn: day(10), checkOut: day(13), guestEmail: 'other@example.com' });
		await until(at(10, '12:00'));
		expect(world.mails().slice(1).map((mail) => mail.to)).toEqual(expect.arrayContaining(['other@example.com']));
		expect(sent.length).toBeGreaterThan(1);
	});

	it.each([['suppressed', {}, 'returned', 1], ['bounced', temporary, 'not_delivered', 0], ['failed', { failed: { reason: 'reached_daily_quota' } }, 'not_delivered', 0]] as const)('%s (%o): the next app goes; the address is marked only when it is gone', async (event, data, code, marked) => {
		const world = await mailed();
		await tell(world, event, 'email-1', data);
		expect([world.texts().length, await world.states(), (await world.stops()).length]).toEqual([1, [`trip trying email:${code} whatsapp:sent`], marked]);
	});

	it('twice, or after WhatsApp already told them: nothing more goes', async () => {
		const world = await mailed();
		await tell(world, 'bounced', 'email-1', permanent);
		await tell(world, 'bounced', 'email-1', permanent);
		expect(world.texts()).toHaveLength(1);
		await world.receipt(0, 'delivered');
		await tell(world, 'failed', 'email-1');
		await world.until(at(4, '12:00'));
		expect([world.texts().length, world.sentMail().length, await world.states()]).toEqual([1, 1, ['trip sent email:returned whatsapp:delivered']]);
	});

	it('marked as spam: it arrived, so nothing goes again; the next message uses another app', async () => {
		const world = await mailed();
		await tell(world, 'complained', 'email-1');
		expect([world.texts(), await world.states()]).toEqual([[], ['trip sent email:sent']]);
		expect(await world.stops()).toMatchObject([{ app: 'email', address: 'guest@example.com', why: 'complained' }]);
		await world.until(at(7, '09:00'));
		expect((await world.states())[1]).toBe('before trying email:address_dead whatsapp:sent');
	});

	it('no other app left: staff see it among those that did not arrive', async () => {
		const world = await resort({});
		await world.book({ status: 'confirmed' });
		await world.until(at(3, '09:00'));
		await tell(world, 'bounced', 'email-1', permanent);
		expect(await world.states()).toEqual([expect.stringMatching(/^trip failed email:returned/)]);
	});

	it('comes before we stored the provider’s answer: found on the second look', async () => {
		const world = await mailed();
		const rowId = await world.t.run(async (ctx) => { const row = (await ctx.db.query('guestEmailDeliveries').withIndex('by_providerId', (q) => q.eq('providerId', 'email-1')).first())!; await ctx.db.patch(row._id, { providerId: undefined }); return row._id; });
		expect(await tell(world, 'bounced', 'email-1', permanent)).toMatchObject({ body: { processed: 0 } });
		await world.t.run((ctx) => ctx.db.patch(rowId, { providerId: 'email-1' }));
		await world.until(at(3, '09:03'), []);
		expect(world.texts()).toEqual(['3 09:02 stay_trip_pickup_v1 en']);
	});
});

describe('the My trip link in it', () => {
	type Since = (ctx: MutationCtx) => Promise<Partial<Doc<'bookings'>>>;
	/** The confirmation brings a link, and the email a week before arrival another; both open. `since`: what changed on the stay between the two. */
	async function twoLinks(settings = emailFirst(), since?: Since, booked: Partial<Doc<'bookings'>> = {}) {
		const world = await whatsappResort({ config: settings }), { t } = world;
		const stay = await world.book({ whatsappUpdates: yes, ...booked });
		await world.confirm(stay);
		await world.receipt(0, 'delivered');
		if (since) await t.run(async (ctx) => await ctx.db.patch(stay, await since(ctx)));
		await world.until(at(3, '09:31'), [9]);
		const links = world.mails().map((mail) => /\/trip\/([\w-]+)/.exec(mail.text)![1]);
		const open = async () => await Promise.all([...new Set(links)].map(async (token) => (await t.query(api.bookings.trip.view, { token })).state));
		// A change of contact closes the one made for the old one.
		expect([links.length, await open()]).toEqual([2, [since ? 'unavailable' : 'trip', 'trip']]);
		/** News about the last email this guest got, or an earlier one. */
		const last = async (event: Event = 'bounced', earlier = 0, why: Record<string, unknown> = permanent) => {
			const rows = (await t.run((ctx) => ctx.db.query('guestEmailDeliveries').collect())).filter((row) => row.kind === 'notification').sort((a, b) => b.sentAt! - a.sentAt!);
			await tell(world, event, rows[earlier].providerId!, why);
			return rows[earlier]._id;
		};
		return { ...world, stay, links, open, last };
	}

	it('the link in the email that came back is closed; the earlier one opens as before', async () => {
		const world = await twoLinks();
		await world.last();
		// WhatsApp's own text about the trip has no link.
		expect([world.texts()[1], await world.open()]).toEqual(['3 09:31 stay_trip_pickup_v1 en', ['trip', 'unavailable']]);
		await world.receipt(1, 'delivered');
		expect([await world.open(), (await world.states())[1]]).toEqual([['trip', 'unavailable'], 'trip sent email:returned whatsapp:delivered']);
	});

	const others: [string, Since, Partial<Doc<'bookings'>>?][] = [
		['staff corrected the email address since', async () => ({ guestEmail: 'right@example.com' }), { guestEmail: 'stranger@example.com' }],
		['staff corrected the phone number since', async () => ({ guestPhone: '+66810000009' })],
		['the stay went to another guest since', async () => ({ guestName: 'Other Guest', guestEmail: 'other@example.com', guestPhone: '+66810000009' })],
	];
	it.each(others)('%s: the older one went to somebody else, so it stays closed', async (_name, since, booked) => {
		const world = await twoLinks(emailFirst(), since, booked);
		await world.last();
		expect(await world.open()).toEqual(['unavailable', 'unavailable']);
		// Nor later, when the contact is the old one again.
		await world.t.run((ctx) => ctx.db.patch(world.stay, { ...world.guest, ...booked, customerId: undefined }));
		expect(await world.open()).toEqual(['unavailable', 'unavailable']);
	});

	it('the stay got a customer profile with the same email and phone: the earlier link still opens', async () => {
		const world = await twoLinks();
		await world.t.run(async (ctx) => ctx.db.patch(world.stay, { customerId: await ctx.db.insert('customers', { name: 'Other Guest', createdBy: 'test', createdAt: 1, updatedAt: 1 }) }));
		expect(await world.open()).toEqual(['trip', 'trip']);
	});

	it('the address is the same and its mailbox was only full: the earlier link opens', async () => {
		const world = await twoLinks();
		await world.last('bounced', 0, temporary);
		expect(await world.open()).toEqual(['trip', 'unavailable']);
	});

	it('one made before we noted whom a link went to, and closed for a newer one then, stays closed; what we note is not readable', async () => {
		const world = await twoLinks(), grants = () => world.t.run((ctx) => ctx.db.query('tripLinkGrants').collect());
		for (const grant of await grants()) expect(grant.sentTo).toMatch(/^[0-9a-f]{64}$/);
		expect(new Set((await grants()).map((grant) => grant.sentTo)).size).toBe(2);
		await world.t.run(async (ctx) => {
			const [older, newer] = await ctx.db.query('tripLinkGrants').collect();
			await ctx.db.patch(older._id, { sentTo: undefined, revokedAt: Date.now(), revokedReason: 'replaced', replacedBy: newer._id });
			await ctx.db.patch(newer._id, { sentTo: undefined });
		});
		await world.last();
		expect(await world.open()).toEqual(['unavailable', 'unavailable']);
	});

	it('the contact is corrected while a message still waits: the email brings a link of its own, and the first one closes', async () => {
		const settings = both(), world = await whatsappResort({ config: { ...settings, messages: { ...settings.messages, confirmed: { on: true, plan: settings.usual.guest } } } });
		const stay = await world.book({ whatsappUpdates: yes });
		await world.confirm(stay);
		const [{ suffix }] = world.sent, token = /([\w-]{43})/.exec(suffix!)![1], state = async (link: string) => (await world.t.query(api.bookings.trip.view, { token: link })).state;
		expect([world.sentMail(), await state(token)]).toEqual([[], 'trip']);
		await world.t.run((ctx) => ctx.db.patch(stay, { guestPhone: '+66810000009', guestEmail: 'right@example.com' }));
		await world.until(at(0, '12:31'), []);
		const [mail] = world.mails(), newer = /\/trip\/([\w-]+)/.exec(mail.text)![1];
		expect([mail.to, newer === token, await state(token), await state(newer)]).toEqual(['right@example.com', false, 'unavailable', 'trip']);
	});

	it('also when WhatsApp had told them before: nothing more goes, and the link works', async () => {
		const world = await twoLinks(both());
		await world.receipt(1, 'delivered');
		await world.last();
		expect([world.texts().length, await world.open(), (await world.states())[1]]).toEqual([2, ['trip', 'unavailable'], 'trip sent whatsapp:delivered email:returned']);
	});

	it('a stay that was cancelled keeps its links; the one in an email that came back closes all the same', async () => {
		const world = await twoLinks();
		await world.cancel(world.stay);
		expect(await world.open()).toEqual(['trip', 'trip']);
		// The newest email is the cancellation, with a link of its own: coming back, it takes none of the others along.
		await world.last();
		expect(await world.open()).toEqual(['trip', 'trip']);
		await world.last('bounced', 1);
		expect(await world.open()).toEqual(['trip', 'unavailable']);
	});

	it('nor when somebody closed every link', async () => {
		const world = await twoLinks();
		await world.t.mutation(internal.bookings.trip.revokeTripLinks, { bookingId: world.stay });
		await world.last();
		expect(await world.open()).toEqual(['unavailable', 'unavailable']);
	});

	it.each([['had arrived: its link and the new copy’s both open', 'delivered', ['trip', 'trip']], ['had come back too: only the link from before both opens', 'bounced', ['trip', 'unavailable']]] as const)('staff sent it again and only then that copy comes back; the first %s', async (_name, first, links) => {
		const world = await twoLinks();
		await world.admin.mutation(api.bookings.guestEmailDelivery.resend, { id: await world.last(first) });
		await world.settle();
		await world.last();
		expect(await world.open()).toEqual(links);
	});

	it('marked as spam: it arrived, so its link stays', async () => {
		const world = await twoLinks();
		await world.last('complained');
		expect(await world.open()).toEqual(['trip', 'trip']);
	});
});

describe('staff send to the address once more', () => {
	/** The email about a trip came back, and staff press Resend on it. */
	async function resent(event: 'bounced' | 'complained') {
		const world = await resort({});
		await world.book({ status: 'confirmed' });
		await world.until(at(3, '09:00'));
		await tell(world, event, 'email-1', permanent);
		const row = (await world.t.run((ctx) => ctx.db.query('guestEmailDeliveries').first()))!, stops = () => world.t.run((ctx) => ctx.db.query('notificationStops').collect());
		expect(await stops()).toHaveLength(1);
		await world.admin.mutation(api.bookings.guestEmailDelivery.resend, { id: row._id });
		await world.settle();
		return { ...world, stops };
	}

	it('it works again: later messages go there too, until it comes back again', async () => {
		const world = await resent('bounced');
		expect([await world.stops(), world.sent().length, await world.states()]).toEqual([[], 2, [expect.stringMatching(/^trip sent email:sent/)]]);
		await world.until(at(7, '09:00'));
		expect((await world.states())[1]).toMatch(/^before sent email:sent/);
		await tell(world, 'bounced', 'email-3', permanent);
		expect(await world.stops()).toMatchObject([{ app: 'email', why: 'returned' }]);
	});

	it('someone who called our email spam still gets no later ones', async () => {
		const world = await resent('complained');
		await world.until(at(7, '09:00'));
		expect([(await world.stops()).length, (await world.states())[1]]).toEqual([1, expect.stringMatching(/^before failed email:address_dead/)]);
	});
});

describe('the webhook stays what it was for everything else', () => {
	it('inbound mail off: other events, unsigned ones and no secret get today’s answer and leave nothing', async () => {
		const world = await mailed(), dropped = { status: 200, body: { ok: true, processed: 0 } };
		expect(await tell(world, 'delivered', 'email-1')).toEqual(dropped);
		expect(await tell(world, 'bounced', 'email-1', permanent, false)).toEqual(dropped);
		vi.stubEnv('RESEND_INBOUND_WEBHOOK_SECRET', '');
		expect(await tell(world, 'bounced', 'email-1', permanent)).toEqual(dropped);
		expect([world.texts(), await world.stops(), await world.states()]).toEqual([[], [], ['trip sent email:sent']]);
	});

	it('not one of ours: looked for twice, then forgotten', async () => {
		const world = await mailed();
		await tell(world, 'bounced', 'someone-elses', permanent);
		await world.until(at(3, '09:10'), []);
		expect([await world.stops(), await world.states()]).toEqual([[], ['trip sent email:sent']]);
		const looks = (await world.t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).filter((job) => job.name.includes('cameBack'));
		expect(looks).toHaveLength(1);
	});
});

describe('while notifications are off', () => {
	it.each([['no settings', undefined], ['settings saved, sending not started', { on: false, config: both() }]])('%s: the address is noted and nothing is sent', async (_name, row) => {
		const world = await resort(row), { t, book, cancel, mails, jobs } = world;
		const stay = await book({ status: 'confirmed', whatsappUpdates: yes });
		await cancel(stay);
		const before = mails().length;
		expect(before).toBeGreaterThan(0);
		const { providerId } = (await t.run((ctx) => ctx.db.query('guestEmailDeliveries').first()))!;
		expect(await tell(world, 'bounced', providerId!, permanent)).toMatchObject({ body: { processed: 1 } });
		await world.until(at(1, '12:00'));
		expect([mails().length, await jobs()]).toEqual([before, []]);
		expect(await t.run(async (ctx) => (await ctx.db.query('notificationStops').collect()).map((stop) => `${stop.app} ${stop.why}`))).toEqual(['email returned']);
		// Today's email about another booking still goes to that address.
		await cancel(await book({ status: 'confirmed', checkIn: day(20), checkOut: day(22) }));
		expect(mails()).toHaveLength(before + 1);
	});

	it('stopped after the email went: its return starts nothing', async () => {
		const world = await mailed();
		await world.stop();
		await tell(world, 'bounced', 'email-1', permanent);
		await world.until(at(8, '12:00'));
		expect([world.texts(), await world.states()]).toEqual([[], ['trip skipped stopped email:returned']]);
	});
});

it('an email of a guest erased since comes back: nothing about them is noted', async () => {
	const world = await mailed();
	await world.t.run(async (ctx) => { const row = (await ctx.db.query('guestEmailDeliveries').first())!; await ctx.db.patch(row._id, { recipient: '' }); });
	await tell(world, 'bounced', 'email-1', permanent);
	expect(await world.stops()).toEqual([]);
});

it('the owner’s own copy that comes back says nothing about a guest', async () => {
	const world = await resort();
	await world.t.run((ctx) => ctx.db.insert('guestEmailDeliveries', { key: 'owner', kind: 'owner_confirmed', sourceId: 'x', recipient: 'owner@example.com', locale: 'en', state: 'sent', attempts: 1, nextAt: 0, createdAt: 0, sendKey: 'x', providerId: 'owner-1', audit: [] }));
	expect(await world.t.mutation(internal.bookings.guestEmailDelivery.cameBack, { emailId: 'owner-1', how: 'returned' })).toBe(true);
	expect(await world.t.run((ctx) => ctx.db.query('notificationStops').collect())).toEqual([]);
});
