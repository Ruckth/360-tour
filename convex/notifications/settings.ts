import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { appendRecordHistory } from '../audit/model';
import { adminQuery, canAccessResortDesk, staffMutation, type MutationCtx } from '../auth/model';
import { readEnv } from '../lib/env';
import { APPS, configProblem, sentNotificationConfig, withTimeIds } from '../shared/notifications/types';
import { refuse } from '../shared/refuse';
import { TRY_LIMIT_MS } from './model';
import { settingsRow } from './private/settingsRow';
import { ADAPTERS } from './private/apps';
import { readConfig } from './private/engine';

/** The owner's messages to guests: what they say goes, when and on which app, and Start, Pause and Stop. */

/** What is saved, or what would go if they pressed Start now; and which apps are set up. */
export const get = adminQuery({
	args: {},
	handler: async (ctx) => {
		const row = await settingsRow(ctx), owner = ctx.operationsAccess.capabilities.manageTeam;
		// Reading a variable subscribes to it: the page learns of one set later by itself.
		const apps = await Promise.all(APPS.map(async (id) => {
			const ready = await ADAPTERS[id]?.ready(ctx) ?? { ok: false as const, code: 'not_set_up' };
			return { id, ready: ready.ok, code: ready.ok ? null : ready.code, keys: ready.ok || !owner ? [] : ready.keys ?? [], tells: ADAPTERS[id]?.tells ?? false };
		}));
		return {
			on: row?.on ?? false, since: row?.on ? row.since : null, paused: row?.paused ?? null, revision: row?.revision ?? 0,
			config: await readConfig(ctx, row), apps, desk: await canAccessResortDesk(ctx, 'bookings'),
			/** An email that comes back unread is noticed only through the inbound webhook. The owner sets it up. */
			returnsUnnoticed: owner && !readEnv('RESEND_INBOUND_WEBHOOK_SECRET'), updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null,
		};
	},
});

type Settings = NonNullable<Awaited<ReturnType<typeof settingsRow>>>;
type Change = Partial<Pick<Settings, 'on' | 'since' | 'paused' | 'config'>>;
const snapshot = (row: Pick<Settings, 'on' | 'paused' | 'config'>) => ({ on: row.on, paused: row.paused !== undefined, config: row.config });

/** Every change: only from what the person saw, and written to the settings history. */
async function write(ctx: MutationCtx & { staff: { email: string } }, expectedRevision: number, kind: 'saved' | 'started' | 'stopped' | 'paused' | 'resumed', change: (row: Settings | null, now: number) => Change) {
	const row = await settingsRow(ctx), now = Date.now(), by = ctx.staff.email;
	if (expectedRevision !== (row?.revision ?? 0)) refuse('refused', 'These settings changed. Look at them again, then try once more.');
	const before = row ?? { on: false, since: 0, paused: undefined, config: await readConfig(ctx, null) };
	const after = { on: before.on, since: before.since, paused: before.paused, config: before.config, ...change(row, now), revision: expectedRevision + 1, updatedAt: now, updatedBy: by };
	if (row) await ctx.db.patch(row._id, after);
	else await ctx.db.insert('notificationSettings', { key: 'default', ...after });
	await appendRecordHistory(ctx, { entityType: 'notificationSettings', entityId: 'default', actor: by, kind, before: snapshot(before), after: snapshot(after) });
	return null;
}

const revision = { expectedRevision: v.number() };

/** Saves how messages go. It counts from the next tick on; it never starts sending. */
export const save = staffMutation({
	capability: 'manageTeam',
	args: { ...revision, config: sentNotificationConfig },
	returns: v.null(),
	handler: async (ctx, { expectedRevision, config }) => {
		const problem = configProblem(config);
		if (problem) refuse('invalid_input', problem);
		const saved = await readConfig(ctx, await settingsRow(ctx));
		return await write(ctx, expectedRevision, 'saved', () => ({ config: withTimeIds(config, saved, () => crypto.randomUUID().slice(0, 8), Date.now()) }));
	},
});

/** From this moment on. Nothing that was due before it is ever sent. */
export const start = staffMutation({
	capability: 'manageTeam', args: revision, returns: v.null(),
	handler: async (ctx, { expectedRevision }) => {
		const current = await settingsRow(ctx), { allowed } = await readConfig(ctx, current);
		// With no app to send through, every message would fail and its guest land on the contact list. LINE
		// doesn't count: it only reaches guests who linked it.
		const ready = await Promise.all(APPS.filter((id) => allowed[id] && id !== 'line').map(async (id) => (await ADAPTERS[id]?.ready(ctx))?.ok));
		if (!current?.on && !ready.includes(true)) refuse('no_app_ready', 'Email or WhatsApp has to be set up and turned on first.');
		return await write(ctx, expectedRevision, 'started', (row, now) => {
			if (row?.on) refuse('refused', 'Sending is already on.');
			return { on: true, since: now, paused: undefined };
		});
	},
});

/** Today's emails take over again. What was still open is closed, and nothing goes twice. */
export const stop = staffMutation({
	capability: 'manageTeam', args: revision, returns: v.null(),
	handler: async (ctx, { expectedRevision }) => {
		await write(ctx, expectedRevision, 'stopped', (row) => {
			if (!row?.on) refuse('refused', 'Sending is already off.');
			return { on: false, paused: undefined };
		});
		const before = Date.now();
		await ctx.scheduler.runAfter(0, internal.notifications.run.closeOpen, { before });
		// Once more when the time for every answer is over, for one that never came.
		await ctx.scheduler.runAfter(TRY_LIMIT_MS, internal.notifications.run.closeOpen, { before });
		return null;
	},
});

/** Holds every message that comes due, until someone decides on it after Resume. */
export const pause = staffMutation({
	capability: 'manageTeam', args: revision, returns: v.null(),
	handler: async (ctx, { expectedRevision }) => await write(ctx, expectedRevision, 'paused', (row, at) => {
		if (!row?.on || row.paused) refuse('refused', row?.on ? 'Sending is already paused.' : 'Sending is off.');
		return { paused: { at, by: ctx.staff.email } };
	}),
});

/** New messages go again. The held ones stay in their list for someone to send or skip. */
export const resume = staffMutation({
	capability: 'manageTeam', args: revision, returns: v.null(),
	handler: async (ctx, { expectedRevision }) => await write(ctx, expectedRevision, 'resumed', (row) => {
		if (!row?.on || !row.paused) refuse('refused', 'Sending is not paused.');
		return { paused: undefined };
	}),
});
