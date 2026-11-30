import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalMutation, marketingQuery } from '../auth/model';
import { CONSENT_CHANNELS, type ConsentChannel } from '../shared/customerConsent';
import { resortTodayIso } from '../shared/time';

/**
 * Marketing's count-only outreach audiences (Customers Phase 4b). Outreach itself is worked out on
 * each customer's To chase row (private/outreachModel.ts) and never sent automatically; this nightly
 * run (00:30 resort time) only counts those rows: per audience, customers per channel they agreed to,
 * each customer once. It reads To chase rows, never customers or consent, in bounded pages, and keeps
 * where it is on the snapshot so a failed call resumes there.
 */

const PAGE = 100;
/** Calls each stage may use (20,000 customers); past it the snapshot is marked partial. */
const STAGE_CALLS = 200;
/** Counts from 1 to 4 are returned as "fewer than 5", so a cell can't single out a guest. */
export const SMALL_COHORT = 5;

export const AUDIENCES = ['review_request', 'return_offer', 'birthday', 'anniversary', 'expiring'] as const;
type Audience = (typeof AUDIENCES)[number];
type Counts = Record<string, Record<string, number>>;
type Stage = 'outreach' | 'expiring';

const emptyCounts = (): Counts => Object.fromEntries(AUDIENCES.map(audience => [audience, Object.fromEntries([...CONSENT_CHANNELS, 'any'].map(key => [key, 0]))]));

/** Counts one customer in an audience: once per channel they agreed to, and once in `any`. */
function count(counts: Counts, audience: Audience, channels: readonly ConsentChannel[]) {
	if (!channels.length) return;
	const row = counts[audience];
	for (const channel of channels) row[channel] = (row[channel] ?? 0) + 1;
	row.any = (row.any ?? 0) + 1;
}

/** One page of one stage's To chase rows. */
async function readStage(ctx: MutationCtx, stage: Stage, cursor: string | null) {
	const rows = ctx.db.query('customerChase');
	return stage === 'outreach'
		? await rows.withIndex('by_active_and_outreachDue', q => q.eq('active', true).gte('outreachDue', '0')).paginate({ numItems: PAGE, cursor })
		: await rows.withIndex('by_active_and_expiringDue', q => q.eq('active', true).gte('expiringDue', '0')).paginate({ numItems: PAGE, cursor });
}

/** Marks the snapshot ready (the one Marketing reads) and removes older ones. */
async function finish(ctx: MutationCtx, snapshot: Doc<'outreachAudiences'>, partial: boolean) {
	await ctx.db.patch(snapshot._id, { status: 'ready', computedAt: Date.now(), partial, stage: undefined, cursor: undefined, stageCalls: undefined });
	for (const status of ['ready', 'building'] as const) {
		const old = await ctx.db.query('outreachAudiences').withIndex('by_status_and_date', q => q.eq('status', status).lte('date', snapshot.date)).take(10);
		for (const row of old) if (row._id !== snapshot._id) await ctx.db.delete(row._id);
	}
}

/** One bounded call: one page of the current stage, counted; progress is kept on the snapshot. */
export const audiencesStep = internalMutation({
	args: { snapshotId: v.id('outreachAudiences') },
	handler: async (ctx, { snapshotId }) => {
		const snapshot = await ctx.db.get(snapshotId);
		if (!snapshot || snapshot.status === 'ready') return null;
		const stage = snapshot.stage ?? 'outreach';
		const calls = snapshot.stageCalls ?? 0;
		const counts = structuredClone(snapshot.counts);
		let partial = snapshot.partial;
		let next: { stage: Stage; cursor: string | null; stageCalls: number } | null;
		if (calls >= STAGE_CALLS) {
			// This stage used its calls: count what was read, and move on.
			partial = true;
			next = stage === 'outreach' ? { stage: 'expiring', cursor: null, stageCalls: 0 } : null;
		} else {
			const page = await readStage(ctx, stage, snapshot.cursor ?? null);
			for (const row of page.page) {
				const channels = row.channels ?? [];
				// Each customer once per audience, however many stays or occasions they have in it.
				if (stage === 'outreach') for (const trigger of new Set((row.outreachItems ?? []).map(item => item.trigger))) count(counts, trigger, channels);
				else count(counts, 'expiring', channels);
			}
			next = !page.isDone ? { stage, cursor: page.continueCursor, stageCalls: calls + 1 } : stage === 'outreach' ? { stage: 'expiring', cursor: null, stageCalls: 0 } : null;
		}
		await ctx.db.patch(snapshot._id, { counts, partial, ...(next ?? {}) });
		if (!next) await finish(ctx, (await ctx.db.get(snapshot._id))!, partial);
		else await ctx.scheduler.runAfter(0, internal.pos.customerOutreach.audiencesStep, { snapshotId });
		return null;
	}
});

/** The nightly run (cron, 00:30 resort time, after To chase refreshes): a new snapshot, then its chain. */
export const audiencesNightly = internalMutation({
	args: {},
	handler: async ctx => {
		const snapshotId = await ctx.db.insert('outreachAudiences', { date: resortTodayIso(), status: 'building', startedAt: Date.now(), partial: false, counts: emptyCounts(), stage: 'outreach', cursor: null, stageCalls: 0 });
		await ctx.scheduler.runAfter(0, internal.pos.customerOutreach.audiencesStep, { snapshotId });
		return null;
	}
});

/** A count as Marketing sees it: exact, "fewer than 5" (1–4), or withheld (it could reveal a small cell). */
export type AudienceCell = { kind: 'count'; value: number } | { kind: 'fewer' } | { kind: 'withheld' };
const cell = (value: number): AudienceCell => (value > 0 && value < SMALL_COHORT ? { kind: 'fewer' } : { kind: 'count', value });

/**
 * Marketing's audiences: how many customers each outreach audience has per channel they agreed to,
 * from the last nightly snapshot. Counts only: no names, contacts or ids. Counts from 1 to 4 come back
 * as "fewer than 5"; a row's any-channel total is withheld when one of its channel counts is, so it
 * can't help recover one. Null before the first run.
 */
export const audiences = marketingQuery({
	permission: 'view',
	args: {},
	handler: async ctx => {
		const snapshot = await ctx.db.query('outreachAudiences').withIndex('by_status_and_date', q => q.eq('status', 'ready')).order('desc').first();
		if (!snapshot) return null;
		return {
			date: snapshot.date, computedAt: snapshot.computedAt ?? snapshot.startedAt, partial: snapshot.partial,
			audiences: AUDIENCES.map(audience => {
				const row = snapshot.counts[audience] ?? {};
				const channels = CONSENT_CHANNELS.map(channel => ({ channel, count: cell(row[channel] ?? 0) }));
				const total = cell(row.any ?? 0);
				const hidden = channels.some(entry => entry.count.kind === 'fewer');
				return { audience, any: hidden && total.kind === 'count' ? { kind: 'withheld' as const } : total, channels };
			}),
		};
	}
});
