import { vi } from 'vitest';
import { internal } from '../_generated/api';
import type { NotificationConfig } from '../shared/notifications/types';
import { ALL_TEXTS, approvalRequest } from '../notifications/private/whatsapp/template';
import type { TextLanguage } from '../notifications/private/whatsapp/texts';
import { DAY_MS } from '../shared/time';
import { config, resort, start, when } from './notifications.test-support';

/** The test resort with WhatsApp set up, and a Meta that only writes down what it is given. Every id and number is invented. */
export const ACCOUNT = '100000000000001';
const PHONE_ID = '100000000000002', SECRET = 'test-secret';
const SITE = 'https://resort.example';

export function whatsappKeysOn() {
	for (const [name, value] of Object.entries({
		WHATSAPP_ACCESS_TOKEN: 'test-token', WHATSAPP_PHONE_NUMBER_ID: PHONE_ID, WHATSAPP_BUSINESS_ACCOUNT_ID: ACCOUNT, WHATSAPP_APP_SECRET: SECRET, WHATSAPP_VERIFY_TOKEN: 'test-verify', QUIET_MS: '0',
	})) vi.stubEnv(name, value);
}

/** A yes from the guest, given just before the test begins. */
export const yes = { at: start - 1000, wording: 'whatsapp-updates-v2', by: 'guest' };

/** WhatsApp and email allowed, the rest as the owner finds it. */
export const both = (messages: Parameters<typeof config>[0] = {}, change: Partial<NotificationConfig> = {}) => config(messages, { allowed: { whatsapp: true, email: true, line: false }, ...change });

type Sent = {
	id: string; at: number; to: string; ours?: string;
	/** A text Meta approved, or free words in a chat. */
	text?: string; language?: string; values: Record<string, string>; suffix?: string; words?: string;
};
type Answers = 'accept' | 'lose' | 'down' | { code: number; status?: number };
type Asked = { name: string; language: string };

type World = Awaited<ReturnType<typeof resort>>;
export const whatsappResort = async (row: Parameters<typeof resort>[0] = { config: both() }, languages?: readonly TextLanguage[]) => await onWhatsapp(await resort(row), languages);

/** Sets up WhatsApp in a test resort: its keys, our texts approved in these languages, and Meta. */
export async function onWhatsapp<W extends Pick<World, 't' | 'settle' | 'until' | 'sent'>>(world: W, languages: readonly TextLanguage[] = ['en', 'de', 'fr']) {
	whatsappKeysOn();
	const { t, settle } = world, mail = globalThis.fetch;
	const sent: Sent[] = [], asked: Asked[] = [], meta = { does: 'accept' as Answers, templates: [] as Record<string, unknown>[], other: [] as string[] };
	const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
	vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
		const address = String(url);
		if (!address.startsWith('https://graph.facebook.com/')) return await mail(url, init);
		if (new Headers(init?.headers).get('authorization') !== 'Bearer test-token') return json(401, { error: { code: 190, message: 'Private words of the provider' } });
		const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
		if (address.includes('/message_templates')) {
			if (!body) return json(200, { data: meta.templates });
			asked.push({ name: String(body.name), language: String(body.language) });
			meta.templates.push({ ...body, status: 'PENDING', id: String(meta.templates.length + 1) });
			return json(200, { id: String(meta.templates.length), status: 'PENDING', category: 'UTILITY' });
		}
		if (!address.endsWith(`/${PHONE_ID}/messages`) || body?.typing_indicator || body?.status) { meta.other.push(address); return json(200, { success: true }); }
		const does = meta.does;
		if (typeof does === 'object') return json(does.status ?? 400, { error: { code: does.code, message: `Private words about +${String(body?.to)}` } });
		if (does === 'down') return json(500, { error: { code: 131000, message: 'Private words of the provider' } });
		const template = body?.template as { name: string; language: { code: string }; components: { type: string; parameters: { parameter_name: string; text: string }[] }[] } | undefined;
		const part = (type: string) => template?.components.find((component) => component.type === type)?.parameters ?? [];
		const id = `wamid.test${sent.length + 1}`;
		sent.push({
			id, at: Date.now(), to: String(body?.to ?? body?.recipient), ours: body?.biz_opaque_callback_data as string | undefined, text: template?.name, language: template?.language.code,
			values: Object.fromEntries(part('body').map((item) => [item.parameter_name, item.text])), suffix: part('button')[0]?.text, words: (body?.text as { body?: string } | undefined)?.body,
		});
		if (does === 'lose') throw new TypeError('fetch failed');
		return json(200, { messaging_product: 'whatsapp', contacts: [], messages: [{ id }] });
	}));
	/** Reads from Meta where our texts stand, as the hourly cron does. */
	const readTexts = async () => { await t.action(internal.notifications.whatsapp.readTexts, {}); };
	/** The owner sent our texts to Meta, and it approved those in these languages. */
	const approve = async (list: readonly TextLanguage[]) => {
		await t.run(async (ctx) => { if (!await ctx.db.query('whatsappSetup').first()) await ctx.db.insert('whatsappSetup', { account: ACCOUNT, askedAt: Date.now(), updatedAt: Date.now() }); });
		for (const { id, language } of ALL_TEXTS) if (list.includes(language)) meta.templates.push({ ...approvalRequest(id, language, SITE)!, status: 'APPROVED', id: String(meta.templates.length + 1) });
		await readTexts();
	};
	if (languages.length) await approve(languages);
	const until: World['until'] = async (target, hours) => {
		for (let next = Date.now() + DAY_MS; next < target; next += DAY_MS) { await world.until(next, hours); await readTexts(); }
		await world.until(target, hours);
	};

	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	/** Something Meta tells us, through the real signed webhook. */
	const webhook = async (field: string, value: Record<string, unknown>) => {
		const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: ACCOUNT, changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { phone_number_id: PHONE_ID }, ...value } }] }] });
		const signature = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw))), (byte) => byte.toString(16).padStart(2, '0')).join('');
		const response = await t.fetch('/whatsapp/webhook', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': `sha256=${signature}` } });
		await settle();
		return response;
	};
	let lines = 0;
	return {
		...world, until, meta, sentMail: world.sent, sent, asked, approve, readTexts, webhook,
		/** What reached guests on WhatsApp from the engine, oldest first: when, which text and its language. */
		texts: () => sent.filter((item) => item.text).map((item) => `${when(item.at)} ${item.text} ${item.language}`),
		/** Free words that went out in chats. */
		words: () => sent.flatMap((item) => item.words ?? []),
		receipt: (index: number, status: 'sent' | 'delivered' | 'read' | 'failed', more: Record<string, unknown> = {}) => {
			const message = sent.filter((item) => item.text)[index];
			return webhook('messages', { statuses: [{ id: message.id, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: message.to, ...(message.ours ? { biz_opaque_callback_data: message.ours } : {}), ...more }] });
		},
		/** A guest writes to us on WhatsApp. */
		says: (body: string, from = '66810000001', more: Record<string, unknown> = {}) =>
			webhook('messages', { contacts: [{ wa_id: from, profile: { name: 'Sample Guest' } }], messages: [{ from, id: `wamid.in${++lines}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body }, ...more }] }),
		stops: () => t.run((ctx) => ctx.db.query('notificationStops').collect()),
		sends: () => t.run((ctx) => ctx.db.query('whatsappSends').collect()),
	};
}
