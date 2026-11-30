import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalMutation, marketingQuery } from '../auth/model';
import { appendRecordHistory } from '../settings/model';
import { CONSENT_CHANNELS, nextOccasion, occasionRanges, OUTREACH_DAYS, RETURN_OFFER_DAYS, type ConsentChannel, type OutreachTrigger } from '../shared/customerConsent';
import { stayState, valueToday } from '../shared/customerValue';
import { addDays } from '../shared/dates';
import { resortTodayIso } from '../shared/time';
import { activeChannels } from './private/consentModel';
import { closeTask, syncChase } from './private/followUpModel';

/**
 * Outreach (Customers Phase 4b). Nothing is ever sent automatically: a nightly run (00:30 resort
 * time) creates To chase tasks for staff, and counts audiences for Marketing. A task is made only for
 * a customer with at least one channel they agreed to marketing on:
 * - a review request within 14 days after a completed stay, once per stay;
 * - a return offer once a customer is Lapsed (3a lifecycle), once per lapse (keyed by the last visit);
 * - a birthday or anniversary 14 days before, once per year (keyed by the date).
 * The run is a chain of bounded steps: one page of at most 50 source rows per call, at most 400 calls.
 */

const PAGE = 50;
const MAX_CALLS = 400;
/** Steps in order; each pages through its own source. `expiring` only counts (its To chase item already exists). */
const STEPS = ['expire', 'review', 'return', 'birthday', 'anniversary', 'expiring', 'finish'] as const;
type Step = (typeof STEPS)[number];
const stepArg = v.union(...STEPS.map(step => v.literal(step)));

export const AUDIENCES = ['review_request', 'return_offer', 'birthday', 'anniversary', 'expiring'] as const;
type Audience = (typeof AUDIENCES)[number];
type Counts = Record<string, Record<string, number>>;

const emptyCounts = (): Counts => Object.fromEntries(AUDIENCES.map(audience => [audience, Object.fromEntries([...CONSENT_CHANNELS, 'any'].map(key => [key, 0]))]));

/** Counts one customer in an audience: once per channel they agreed to, and once in `any`. */
function count(counts: Counts, audience: Audience, channels: readonly ConsentChannel[]) {
	if (!channels.length) return;
	const row = counts[audience];
	for (const channel of channels) row[channel] = (row[channel] ?? 0) + 1;
	row.any = (row.any ?? 0) + 1;
}

const openCustomer = (customer: Doc<'customers'> | null): customer is Doc<'customers'> => Boolean(customer && !customer.archivedAt && !customer.mergedInto);

/** Makes an outreach task once per key (any earlier task with the key, open or done, means it was made). */
async function createOutreach(ctx: MutationCtx, customerId: Id<'customers'>, task: { trigger: OutreachTrigger; key: string; title?: string; aboutDate: string; until: string }, today: string) {
	const sourceKey = `${task.trigger}:${task.key}`;
	if (await ctx.db.query('followUps').withIndex('by_customerId_and_sourceKey', q => q.eq('customerId', customerId).eq('sourceKey', sourceKey)).first()) return false;
	const id = await ctx.db.insert('followUps', {
		customerId, kind: 'outreach', trigger: task.trigger, sourceKey, ...(task.title ? { title: task.title } : {}), aboutDate: task.aboutDate, outreachUntil: task.until,
		status: 'open', due: today, openDue: today, revision: 0, createdAt: Date.now(), createdBy: 'system',
	});
	await appendRecordHistory(ctx, { entityType: 'customerFollowUp', entityId: id, actor: 'system', kind: 'created', after: { trigger: task.trigger, due: today, until: task.until, customerId } });
	await syncChase(ctx, customerId);
	return true;
}

type Args = { snapshotId: Id<'outreachAudiences'>; step: Step; part: number; cursor: string | null; calls: number };
type Next = { step: Step; part?: number; cursor?: string | null };
const after = (step: Step): Next => ({ step: STEPS[STEPS.indexOf(step) + 1] });

/** One step of one source: returns where the next call starts. */
async function runStep(ctx: MutationCtx, args: Args, today: string, counts: Counts): Promise<Next> {
	switch (args.step) {
		case 'expire': {
			// Outreach past its last useful day (a review window gone, an occasion passed, an old return offer) closes.
			const tasks = await ctx.db.query('followUps').withIndex('by_outreachUntil', q => q.gte('outreachUntil', '0').lt('outreachUntil', today)).take(PAGE);
			for (const task of tasks) await closeTask(ctx, task, 'expired');
			for (const customerId of new Set(tasks.map(task => task.customerId))) await syncChase(ctx, customerId);
			return tasks.length === PAGE ? { step: 'expire' } : after('expire');
		}
		case 'review': {
			const from = addDays(today, -OUTREACH_DAYS);
			const page = await ctx.db.query('bookings').withIndex('by_checkOut', q => q.gte('checkOut', from).lte('checkOut', today)).paginate({ numItems: PAGE, cursor: args.cursor });
			for (const stay of page.page) {
				if (!stay.customerId || stayState(stay, today) !== 'completed') continue;
				const customer = await ctx.db.get(stay.customerId);
				if (!openCustomer(customer)) continue;
				const channels = await activeChannels(ctx, customer._id);
				// A guest with two stays ending in the window counts once: at their latest one.
				const later = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customer._id).gt('checkIn', stay.checkIn)).take(5);
				if (!later.some(next => next.checkOut <= today && stayState(next, today) === 'completed')) count(counts, 'review_request', channels);
				if (!channels.length) continue;
				const property = await ctx.db.get(stay.propertyId);
				await createOutreach(ctx, customer._id, { trigger: 'review_request', key: stay._id, title: property?.name, aboutDate: stay.checkOut, until: addDays(stay.checkOut, OUTREACH_DAYS) }, today);
			}
			return page.isDone ? after('review') : { step: 'review', cursor: page.continueCursor };
		}
		case 'return': {
			// Lapsed: the last visit 366–730 days ago (3a lifecycle), checked again on today's view of the row.
			const page = await ctx.db.query('customerMetrics').withIndex('by_active_and_quietFrom', q => q.eq('active', true).gte('quietFrom', addDays(today, -730)).lte('quietFrom', addDays(today, -366)))
				.paginate({ numItems: PAGE, cursor: args.cursor });
			for (const row of page.page) {
				const now = valueToday(row, today);
				if (now.lifecycle !== 'lapsed' || !now.lastVisit) continue;
				const customer = await ctx.db.get(row.customerId);
				if (!openCustomer(customer)) continue;
				const channels = await activeChannels(ctx, customer._id);
				count(counts, 'return_offer', channels);
				if (channels.length) await createOutreach(ctx, customer._id, { trigger: 'return_offer', key: now.lastVisit, aboutDate: now.lastVisit, until: addDays(today, RETURN_OFFER_DAYS) }, today);
			}
			return page.isDone ? after('return') : { step: 'return', cursor: page.continueCursor };
		}
		case 'birthday':
		case 'anniversary': {
			const field = args.step;
			const ranges = occasionRanges(today);
			const range = ranges[args.part];
			const page = await ctx.db.query('customers').withIndex(field === 'birthday' ? 'by_birthday' : 'by_anniversary', q => q.gte(field, range.from).lte(field, range.to))
				.paginate({ numItems: PAGE, cursor: args.cursor });
			const last = addDays(today, OUTREACH_DAYS);
			for (const customer of page.page) {
				const value = customer[field];
				if (!openCustomer(customer) || !value) continue;
				const date = nextOccasion(value, today);
				if (date > last) continue;
				const channels = await activeChannels(ctx, customer._id);
				count(counts, field, channels);
				if (channels.length) await createOutreach(ctx, customer._id, { trigger: field, key: date, aboutDate: date, until: date }, today);
			}
			if (!page.isDone) return { step: field, part: args.part, cursor: page.continueCursor };
			return args.part + 1 < ranges.length ? { step: field, part: args.part + 1, cursor: null } : after(field);
		}
		case 'expiring': {
			// Customers with a usable package or voucher ending within 14 days: To chase already has the item.
			const page = await ctx.db.query('customerChase').withIndex('by_active_and_expiringDue', q => q.eq('active', true).gte('expiringDue', '0')).paginate({ numItems: PAGE, cursor: args.cursor });
			for (const row of page.page) count(counts, 'expiring', await activeChannels(ctx, row.customerId));
			return page.isDone ? after('expiring') : { step: 'expiring', cursor: page.continueCursor };
		}
		case 'finish': return { step: 'finish' };
	}
}

/** Marks the snapshot ready (the one Marketing reads) and removes older ones. */
async function finish(ctx: MutationCtx, snapshot: Doc<'outreachAudiences'>, partial: boolean) {
	await ctx.db.patch(snapshot._id, { status: 'ready', computedAt: Date.now(), partial });
	for (const status of ['ready', 'building'] as const) {
		const old = await ctx.db.query('outreachAudiences').withIndex('by_status_and_date', q => q.eq('status', status).lte('date', snapshot.date)).take(10);
		for (const row of old) if (row._id !== snapshot._id) await ctx.db.delete(row._id);
	}
}

/** One bounded call of the nightly run: one page of one source, then the next call. */
export const outreachStep = internalMutation({
	args: { snapshotId: v.id('outreachAudiences'), step: stepArg, part: v.number(), cursor: v.union(v.string(), v.null()), calls: v.number() },
	handler: async (ctx, args) => {
		const snapshot = await ctx.db.get(args.snapshotId);
		if (!snapshot || snapshot.status === 'ready') return null;
		if (args.step === 'finish' || args.calls >= MAX_CALLS) {
			await finish(ctx, snapshot, args.step !== 'finish');
			return null;
		}
		const counts = structuredClone(snapshot.counts);
		const next = await runStep(ctx, args, snapshot.date, counts);
		await ctx.db.patch(snapshot._id, { counts });
		await ctx.scheduler.runAfter(0, internal.pos.customerOutreach.outreachStep, { snapshotId: snapshot._id, step: next.step, part: next.part ?? 0, cursor: next.cursor ?? null, calls: args.calls + 1 });
		return null;
	}
});

/** The nightly run (cron, 00:30 resort time, after To chase refreshes): a new snapshot, then the chain. */
export const outreachNightly = internalMutation({
	args: {},
	handler: async ctx => {
		const snapshotId = await ctx.db.insert('outreachAudiences', { date: resortTodayIso(), status: 'building', startedAt: Date.now(), partial: false, counts: emptyCounts() });
		await ctx.scheduler.runAfter(0, internal.pos.customerOutreach.outreachStep, { snapshotId, step: STEPS[0], part: 0, cursor: null, calls: 0 });
		return null;
	}
});

/**
 * Marketing's audiences: how many customers each outreach audience has per channel they agreed to,
 * from the last nightly snapshot. Counts only: no names, contacts or ids. Null before the first run.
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
				return { audience, any: row.any ?? 0, channels: CONSENT_CHANNELS.map(channel => ({ channel, count: row[channel] ?? 0 })) };
			}),
		};
	}
});
