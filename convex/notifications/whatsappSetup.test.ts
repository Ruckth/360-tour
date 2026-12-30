// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { at, closeResort, config, day, HOUR, openResort, resort } from '../testing/notifications.test-support';
import { ACCOUNT, both, onWhatsapp, whatsappResort, yes } from '../testing/whatsapp.test-support';
import { removeNotifications } from './model';
import { ALL_TEXTS } from './private/whatsapp/template';
import { TEXT_IDS, TEXT_LANGUAGES } from './private/whatsapp/texts';

/** Before a guest gets anything on WhatsApp: the keys, the texts at Meta, the owner's page about both, and that nothing changes until then. */
beforeEach(openResort);
afterEach(closeResort);

const { whatsapp: owner, booking } = api.notifications;
type World = Awaited<ReturnType<typeof whatsappResort>>;
const tickBox = ({ t }: Pick<World, 't'>) => t.query(booking.whatsappUpdatesReady, {});
const states = async ({ admin }: Pick<World, 'admin'>) => {
	const counted: Record<string, number> = {};
	for (const { state, code } of (await admin.query(owner.overview, {})).texts) { const key = code ? `${state} ${code}` : state; counted[key] = (counted[key] ?? 0) + 1; }
	return counted;
};

describe('until WhatsApp is ready and the owner turned it on, nothing changes', () => {
	const all: [string, (() => Promise<World>)][] = [
		['no settings', async () => await onWhatsapp(await resort())],
		['sending not started', () => whatsappResort({ on: false, config: both() })],
		['WhatsApp not turned on', () => whatsappResort({ config: config() })],
		['never sent to Meta', () => whatsappResort({ config: both() }, [])],
		...['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ACCOUNT_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'].map((key): [string, () => Promise<World>] =>
			[`no ${key}`, async () => { const world = await whatsappResort(); vi.stubEnv(key, ''); return world; }]),
		['texts still waiting', async () => {
			const world = await whatsappResort();
			world.meta.templates = world.meta.templates.map((template) => ({ ...template, status: 'PENDING' }));
			await world.readTexts();
			return world;
		}],
	];
	it.each(all)('%s: no tick box, no request to Meta, and guests get today’s emails', async (_name, open) => {
		const world = await open(), sentBefore = world.meta.other.length;
		expect(await tickBox(world)).toBe(false);
		await world.confirm(await world.book({ whatsappUpdates: yes }));
		await world.until(at(3, '09:00'));
		const mails = world.sentMail();
		expect([world.sent, world.asked, world.meta.other.length]).toEqual([[], [], sentBefore]);
		expect(await world.sends()).toEqual([]);
		closeResort(); openResort();
		const row = _name === 'no settings' ? undefined : _name === 'sending not started' ? { on: false } : {};
		const today = await resort(row);
		await today.confirm(await today.book());
		await today.until(at(3, '09:00'));
		expect(mails).toEqual(today.sent());
	});

	it('ready and turned on: the tick box is there', async () => expect(await tickBox(await whatsappResort())).toBe(true));

	it('the hourly look at Meta makes no request before the owner sent the texts', async () => {
		const { readTexts } = await whatsappResort(undefined, []), before = vi.mocked(fetch).mock.calls.length;
		await readTexts();
		expect(vi.mocked(fetch).mock.calls).toHaveLength(before);
	});
});

describe('sending the texts to Meta', () => {
	const ask = async ({ admin, settle }: World) => { await admin.mutation(owner.askApproval, {}); await settle(); };

	it('asks once for each text and language; approved ones count after the next look', async () => {
		const world = await whatsappResort(undefined, []), { admin, asked, meta, readTexts } = world;
		expect((await admin.query(owner.overview, {})).code).toBe('texts_not_sent');
		expect(await states(world)).toEqual({ not_sent: ALL_TEXTS.length });
		await ask(world);
		expect(asked).toHaveLength(ALL_TEXTS.length);
		expect(new Set(asked.map(({ name, language }) => `${name} ${language}`)).size).toBe(ALL_TEXTS.length);
		expect(await states(world)).toEqual({ waiting: ALL_TEXTS.length });
		expect([await tickBox(world), (await admin.query(owner.overview, {})).code]).toEqual([false, 'texts_not_approved']);
		meta.templates = meta.templates.map((template) => ({ ...template, status: 'APPROVED' }));
		await readTexts();
		expect([await tickBox(world), await states(world)]).toEqual([true, { approved: ALL_TEXTS.length }]);
	});

	it('pressed again: refused for five minutes, then it asks only for what Meta doesn’t have', async () => {
		const world = await whatsappResort(undefined, []), { asked, meta } = world;
		await ask(world);
		await expect(ask(world)).rejects.toThrow('Try again in 5 minutes');
		meta.templates = meta.templates.slice(2);
		vi.advanceTimersByTime(11 * 60_000);
		await ask(world);
		expect(asked).toHaveLength(ALL_TEXTS.length + 2);
	});

	it('says how many the button would send: also those Meta did not take, not those it refused or can’t get', async () => {
		const world = await whatsappResort(undefined, []), { admin, meta, readTexts, t } = world, missing = async () => (await admin.query(owner.overview, {})).missing;
		expect(await missing()).toBe(ALL_TEXTS.length);
		await ask(world);
		expect(await missing()).toBe(0);
		meta.templates = meta.templates.map((template, index) => index ? template : { ...template, status: 'REJECTED', rejected_reason: 'PROMOTIONAL' });
		await readTexts();
		expect(await missing()).toBe(0);
		await t.run(async (ctx) => { const text = await ctx.db.query('whatsappTexts').order('desc').first(); await ctx.db.patch(text!._id, { state: 'refused', code: 'meta_100' }); });
		expect(await missing()).toBe(1);
		// Without the website's address, those with a page of ours can't go.
		vi.stubEnv('SITE_URL', '');
		const { texts, missing: left } = await admin.query(owner.overview, {});
		expect([texts.some((text) => text.state === 'no_site'), left]).toEqual([true, 1]);
	});

	it('what Meta did not take goes again as not sent until it answers, so the page knows how far it is', async () => {
		const world = await whatsappResort(undefined, []), { admin, asked, meta, t } = world;
		await ask(world);
		const { name } = await t.run(async (ctx) => { const text = (await ctx.db.query('whatsappTexts').order('desc').first())!; await ctx.db.patch(text._id, { state: 'refused', code: 'meta_100' }); return text; });
		// Meta refused another one after looking at it: that one stays, with its reason.
		meta.templates = meta.templates.slice(0, -1).map((template, index) => index ? template : { ...template, status: 'REJECTED', rejected_reason: 'PROMOTIONAL' });
		await world.readTexts();
		vi.advanceTimersByTime(6 * 60_000);
		await admin.mutation(owner.askApproval, {});
		expect([await states(world), (await admin.query(owner.overview, {})).missing]).toEqual([{ waiting: ALL_TEXTS.length - 2, 'refused promotional': 1, not_sent: 1 }, 1]);
		await world.settle();
		expect([await states(world), asked.length, asked[asked.length - 1]?.name]).toEqual([{ waiting: ALL_TEXTS.length - 1, 'refused promotional': 1 }, ALL_TEXTS.length + 1, name]);
	});

	it('until Meta answered once, it says that nothing is known, not that two days went by', async () => {
		const world = await whatsappResort({ config: both() }, []), { admin, readTexts } = world, code = async () => (await admin.query(owner.overview, {})).code;
		await admin.mutation(owner.askApproval, {});
		expect(await code()).toBe('texts_not_known');
		// Refused on the first press: it stays so, however long.
		vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'another-token');
		await world.settle();
		vi.setSystemTime(Date.now() + 49 * HOUR);
		await readTexts();
		expect([await code(), await tickBox(world), (await admin.query(api.notifications.settings.get, {})).apps.find(({ id }) => id === 'whatsapp')?.code]).toEqual(['texts_not_known', false, 'texts_not_known']);
		vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'test-token');
		await readTexts();
		expect(await code()).toBe('texts_not_approved');
		vi.setSystemTime(Date.now() + 49 * HOUR);
		expect(await code()).toBe('texts_not_read');
	});

	it('a press that ended early can be repeated at once; what Meta then has is not asked again', async () => {
		const world = await whatsappResort(undefined, []), { admin, asked } = world;
		vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'another-token');
		await ask(world);
		const { readCode, checkedAt, readAt } = await admin.query(owner.overview, {});
		expect([readCode, checkedAt !== null, readAt]).toEqual(['no_access', true, null]);
		vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'test-token');
		await ask(world);
		expect(asked).toHaveLength(ALL_TEXTS.length);
		await expect(ask(world)).rejects.toThrow('Try again in 5 minutes');
	});

	it('shows what Meta refused, with its reason as a code, and what differs from ours', async () => {
		const world = await whatsappResort(undefined, TEXT_LANGUAGES), { meta, readTexts } = world;
		const [refused, odd, changed, marketing, ...rest] = meta.templates;
		meta.templates = [
			{ ...refused, status: 'REJECTED', rejected_reason: 'PROMOTIONAL' }, { ...odd, status: 'REJECTED', rejected_reason: 'Private words of the provider' },
			{ ...changed, components: [{ type: 'BODY', text: 'Something else' }] }, { ...marketing, category: 'MARKETING' }, ...rest,
		];
		await readTexts();
		expect(await states(world)).toEqual({ approved: ALL_TEXTS.length - 4, 'refused promotional': 1, 'refused other': 1, 'refused incorrect_category': 1, changed: 1 });
	});

	it('Meta can’t be read: the reason is shown as a code, and what we knew counts for two days', async () => {
		const world = await whatsappResort(), { admin, readTexts } = world;
		vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'another-token');
		await readTexts();
		expect([(await admin.query(owner.overview, {})).readCode, await tickBox(world)]).toEqual(['no_access', true]);
		vi.setSystemTime(Date.now() + 49 * HOUR);
		expect([(await admin.query(owner.overview, {})).code, await tickBox(world)]).toEqual(['texts_not_read', false]);
	});

	it('no press of the owner here, and no answer of Meta’s, changes the page’s settings: what is not saved there yet stays good', async () => {
		const world = await whatsappResort(undefined, ['en']), { admin, readTexts, settle, sent } = world;
		const settings = async () => { const { revision, config, on, updatedAt } = await admin.query(api.notifications.settings.get, {}); return { revision, config, on, updatedAt }; };
		const before = await settings();
		vi.advanceTimersByTime(6 * 60_000);
		await admin.mutation(owner.askApproval, {});
		await admin.mutation(owner.readAgain, {});
		await settle();
		expect(await admin.action(owner.sendTest, { phone: '+66 81 000 0077', text: 'stay_confirmed_link_v1', language: 'en' })).toEqual({ ok: true, code: null });
		await readTexts();
		expect([await settings(), world.asked.length, sent.length]).toEqual([before, ALL_TEXTS.length - TEXT_IDS.length, 1]);
	});

	it('the owner’s look now is limited', async () => {
		const { admin } = await whatsappResort();
		for (let turn = 0; turn < 3; turn++) await admin.mutation(owner.readAgain, {});
		await expect(admin.mutation(owner.readAgain, {})).rejects.toThrow();
	});
});

describe('a test to a number the owner types', () => {
	const test = { phone: '+66 81 000 0077', text: 'stay_confirmed_link_v1', language: 'de' as const };
	it('sends one approved text with an invented guest, and keeps the number nowhere', async () => {
		const { t, admin, sent } = await whatsappResort();
		expect(await admin.action(owner.sendTest, test)).toEqual({ ok: true, code: null });
		expect(sent).toMatchObject([{ to: '66810000077', text: test.text, language: 'de', values: { name: 'Anna', villa: 'Villa Sample' }, suffix: 'sample-page', ours: undefined }]);
		const kept = await t.run(async (ctx) => JSON.stringify([await ctx.db.query('whatsappSends').collect(), await ctx.db.query('notificationJobs').collect(), await ctx.db.query('notificationStops').collect(), await ctx.db.query('chatRateLimits' as never).collect().catch(() => [])]));
		expect(kept).not.toContain('0000077');
	});

	it('a wrong number, a text that isn’t approved, a number that said stop, and Meta’s refusal come back as codes', async () => {
		const { admin, says, sent, meta } = await whatsappResort(undefined, ['en', 'de']);
		const code = async (change: object = {}) => (await admin.action(owner.sendTest, { ...test, ...change })).code;
		expect(await code({ phone: '12' })).toBe('bad_number');
		expect(await code({ language: 'fr' })).toBe('no_text');
		await says('STOP', '66810000077');
		const before = sent.length;
		expect(await code()).toBe('guest_stopped');
		meta.does = { code: 131026 };
		expect(await code({ phone: '+66 81 000 0078' })).toBe('not_on_app');
		expect(sent).toHaveLength(before);
	});

	it('five a minute', async () => {
		const { admin } = await whatsappResort();
		for (let turn = 0; turn < 5; turn++) await admin.action(owner.sendTest, test);
		await expect(admin.action(owner.sendTest, test)).rejects.toThrow();
	});
});

it('only the owner sees or does any of it', async () => {
	const { t, staff, asked, sent } = await whatsappResort(undefined, []);
	const stranger = t.withIdentity({ email: 'stranger@example.com', tokenIdentifier: 'issuer|stranger', emailVerified: true });
	for (const person of [await staff('manager'), await staff('cashier'), stranger, t]) {
		await expect(person.query(owner.overview, {})).rejects.toThrow();
		await expect(person.mutation(owner.askApproval, {})).rejects.toThrow();
		await expect(person.mutation(owner.readAgain, {})).rejects.toThrow();
		await expect(person.action(owner.sendTest, { phone: '+66810000077', text: 'stay_confirmed_v1', language: 'en' })).rejects.toThrow();
	}
	expect([asked, sent]).toEqual([[], []]);
});

it('the owner’s page shows no key, account id or number', async () => {
	const { admin } = await whatsappResort();
	const page = JSON.stringify(await admin.query(owner.overview, {}));
	for (const secret of ['test-token', 'test-secret', 'test-verify', ACCOUNT, '100000000000002']) expect(page).not.toContain(secret);
});

it('a booking that is deleted takes its WhatsApp messages with it, and old ones go after 400 days', async () => {
	const { t, book, until, sends } = await whatsappResort();
	const stay = await book({ status: 'confirmed', whatsappUpdates: yes });
	await book({ status: 'confirmed', whatsappUpdates: yes, guestPhone: '+66810000002', guestEmail: 'second@example.com', checkIn: day(10), checkOut: day(12) });
	await until(at(3, '09:05'));
	expect(await sends()).toHaveLength(2);
	await t.run((ctx) => removeNotifications(ctx, 'stay', stay));
	expect((await sends()).map((send) => send.to)).toEqual(['66810000002']);
	vi.setSystemTime(at(3, '09:00') + 401 * 24 * HOUR);
	await t.mutation(internal.notifications.whatsapp.purge, {});
	expect(await sends()).toEqual([]);
});
