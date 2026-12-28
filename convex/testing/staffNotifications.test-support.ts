/** The resort of notifications tests, with a LINE provider that writes down what it is asked, and staff who can be chosen. */
import { vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MessageId, NotificationConfig } from '../shared/notifications/types';
import { at, config } from './notifications.test-support';
import { spa } from './appointments.test-support';

export const lineEnv = () => vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'line_test_only');

export type Push = { to: string; text: string; key: string };
type LineDoes = 'accept' | 'down' | 'taken' | 'refuse';

export async function staffResort(row?: Parameters<typeof spa>[0]) {
	const world = await spa(row);
	const { t, settle, staffId, otherStaffId } = world;
	const pushes: Push[] = [], replies: { token: string; text: string }[] = [];
	const line = { does: 'accept' as LineDoes, quotaUsed: 0, language: 'en' };
	/** A status the email provider answers with instead of taking the email; 0 takes it. */
	const resend = { status: 0 };
	const mail = globalThis.fetch;
	vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
		if (resend.status && url.startsWith('https://api.resend.com/')) return answer(resend.status, { name: 'application_error', message: 'No', statusCode: resend.status });
		if (!url.startsWith('https://api.line.me/')) return await mail(input, init);
		if (url.endsWith('/quota')) return answer(200, { type: 'limited', value: 300 });
		if (url.endsWith('/consumption')) return answer(200, { totalUsage: line.quotaUsed });
		if (url.includes('/profile/')) return answer(200, { displayName: 'Sample', language: line.language });
		const body = JSON.parse(String(init?.body)) as { to?: string; replyToken?: string; messages: { text: string }[] };
		if (url.endsWith('/reply')) { replies.push({ token: body.replyToken!, text: body.messages[0].text }); return answer(200); }
		pushes.push({ to: body.to!, text: body.messages[0].text, key: new Headers(init?.headers).get('x-line-retry-key') ?? '' });
		if (line.does === 'down') return answer(500);
		if (line.does === 'refuse') return answer(400);
		return line.does === 'taken' ? answer(409, { message: 'The retry key is already accepted' }) : answer(200);
	}));
	const owner = await t.run(async (ctx) => (await ctx.db.query('staffGrants').collect()).find((grant) => grant.email === 'desk@example.com')!);
	const refs = { owner: `staffGrant:${owner._id}`, mali: `staff:${staffId}`, dao: `staff:${otherStaffId}` };

	/** A chat that sends this text to our LINE account. */
	const says = async (lineUserId: string, text: string, { channel = 'line' as 'line' | 'whatsapp', key = `${lineUserId}:${text}:${Date.now()}` } = {}) => {
		await t.mutation(internal.messaging.ingress.accept, { channel, events: [{ eventKey: key, eventType: 'message', recipient: lineUserId, replyToken: `reply-${key}`, messageText: text, sourceType: 'user', eventTimestamp: Date.now() }] });
		await settle();
	};
	const code = async (ownerType: 'staffGrant' | 'staff', ownerId: string) => {
		const { url } = await world.admin.mutation(api.notifications.lineLinks.create, { ownerType, ownerId });
		return decodeURIComponent(url.split('/?')[1]);
	};
	const link = async (who: keyof typeof refs, lineUserId: string) => {
		const [ownerType, ownerId] = refs[who].split(':') as ['staffGrant' | 'staff', string];
		await says(lineUserId, await code(ownerType, ownerId));
		replies.length = 0;
	};
	const links = () => t.run(async (ctx) => (await ctx.db.query('lineLinks').collect()).filter((row) => row.endedAt === undefined));
	/** Turns these staff messages on for these people, LINE allowed. */
	const choose = async (messages: Partial<Record<MessageId, (keyof typeof refs)[]>>, change: Partial<NotificationConfig> = {}) => {
		const settings = config({}, { allowed: { whatsapp: false, email: true, line: true }, ...change });
		for (const [id, who] of Object.entries(messages) as [MessageId, (keyof typeof refs)[]][]) settings.messages[id] = { ...settings.messages[id], on: true, people: who.map((name) => refs[name]) };
		await t.run(async (ctx) => {
			const current = await ctx.db.query('notificationSettings').first();
			if (current) await ctx.db.patch(current._id, { config: settings });
		});
	};
	const staffJobs = () => t.run(async (ctx) => (await ctx.db.query('notificationJobs').collect()).filter((job) => job.audience === 'staff')
		.map((job) => [job.message, job.state, ...(job.reason ? [job.reason] : []), ...job.tries.map((item) => `${item.app}:${item.code ?? item.state}`)].join(' ')));
	const inbox = (to: string) => world.mails().filter((sent) => String(sent.to) === to);
	const ownerMails = () => t.run(async (ctx) => (await ctx.db.query('guestEmailDeliveries').collect()).filter((sent) => sent.kind === 'owner_confirmed').length);
	/** Past every wait and retry of the next minutes. */
	const later = (minutes = 45) => world.until(Date.now() + minutes * 60_000, []);
	const off = (date: number) => t.run(async (ctx) => { await ctx.db.insert('staffDays', { staffId: staffId as Id<'staff'>, date: new Date(at(date, '12:00')).toISOString().slice(0, 10), shifts: [], breaks: [], updatedAt: Date.now() }); });
	return { ...world, pushes, replies, line, resend, refs, says, code, link, links, choose, staffJobs, inbox, ownerMails, later, off };
}
