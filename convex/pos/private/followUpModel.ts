import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../settings/model';
import { chaseRow, markChaseStale } from './customerChaseQueue';

/**
 * Follow-up tasks and the To chase row's due fields (Customers Phase 4a), without the recompute's
 * Checkout reads, so merge (customerModel) can move follow-ups without an import cycle.
 */

/** Open (and snoozed) manual follow-ups a customer may have; reads take one more. */
export const MAX_FOLLOW_UPS = 50;

type Task = Doc<'followUps'>;
export type TaskKind = Task['kind'];
export type OutreachItem = NonNullable<Doc<'customerChase'>['outreachItems']>[number];
type Facts = Pick<Doc<'customerChase'>, 'balanceFrom' | 'expiringFrom'>;

/**
 * An outreach key's staff state: its open or snoozed task, and whether the key is done (a done key
 * never comes back). Done by staff takes precedence: when a merge brings two tasks for one key, one
 * marked done keeps the key done (both keep their outcome history). Closed by the system (expired,
 * merged into a twin) is not done by staff. A stay's review request is keyed by the stay alone, so its
 * state follows the stay to whichever customer it is linked to; other keys belong to the customer.
 */
export async function outreachTask(ctx: QueryCtx, customerId: Id<'customers'>, key: string) {
	const rows = await ctx.db.query('followUps').withIndex('by_sourceKey_and_customerId', q => key.startsWith('review:') ? q.eq('sourceKey', key) : q.eq('sourceKey', key).eq('customerId', customerId)).take(10);
	const done = rows.some(row => row.status === 'done' && row.doneBy !== 'system');
	return { task: done ? null : rows.find(row => row.status !== 'done') ?? null, done };
}

/** The open or snoozed task of a derived item (`balance`, `expiring`): its staff state. */
export async function currentTask(ctx: QueryCtx, customerId: Id<'customers'>, kind: 'balance' | 'expiring') {
	const open = await ctx.db.query('followUps').withIndex('by_customerId_and_kind_and_status', q => q.eq('customerId', customerId).eq('kind', kind).eq('status', 'open')).first();
	return open ?? await ctx.db.query('followUps').withIndex('by_customerId_and_kind_and_status', q => q.eq('customerId', customerId).eq('kind', kind).eq('status', 'snoozed')).first();
}

/**
 * A customer's open work: the derived items' tasks, and the open or snoozed manual follow-ups in the
 * order they are due (`openDue`: the due date, or the snooze date when later), at most 50, so a cap
 * (a merge can bring more) never hides the soonest. `moreManual`: there are others after them.
 */
export async function openTasks(ctx: QueryCtx, customerId: Id<'customers'>, items: readonly OutreachItem[] = []) {
	const [balance, expiring, manual, outreach] = await Promise.all([
		currentTask(ctx, customerId, 'balance'), currentTask(ctx, customerId, 'expiring'),
		ctx.db.query('followUps').withIndex('by_customerId_and_kind_and_openDue', q => q.eq('customerId', customerId).eq('kind', 'manual').gte('openDue', '0')).take(MAX_FOLLOW_UPS + 1),
		// The outreach due now (the row's derived items, at most a handful), each with its staff state.
		Promise.all(items.map(async item => ({ item, ...await outreachTask(ctx, customerId, item.key) }))),
	]);
	// A key marked done since the row was computed is gone at once, not at the next recompute.
	const due = outreach.filter(entry => !entry.done).map(({ item, task }) => ({ item, task }));
	return { balance, expiring, manual: manual.slice(0, MAX_FOLLOW_UPS), moreManual: manual.length > MAX_FOLLOW_UPS, outreach: due };
}

/** A manual task's place in the open order: its effective due date while open or snoozed, none once done. */
export function openDue(task: Pick<Task, 'kind' | 'status' | 'due' | 'snoozeUntil'>) {
	return task.kind === 'manual' && task.status !== 'done' ? taskDue(task, task.due ?? '') : undefined;
}
export type Tasks = Awaited<ReturnType<typeof openTasks>>;

/** When a task is due: its own date (or the source's), unless a snooze moves it later. */
export function taskDue(task: Pick<Task, 'status' | 'snoozeUntil'> | null, from: string) {
	return task?.status === 'snoozed' && task.snoozeUntil && task.snoozeUntil > from ? task.snoozeUntil : from;
}

/** The queue's due fields from the derived facts and the tasks: each set only while its reason applies. */
export function dueFields(facts: Facts, tasks: Tasks) {
	const balanceDue = facts.balanceFrom ? taskDue(tasks.balance, facts.balanceFrom) : undefined;
	const expiringDue = facts.expiringFrom ? taskDue(tasks.expiring, facts.expiringFrom) : undefined;
	// Read in due order, so the first is the soonest.
	const followUpDue = tasks.manual[0]?.openDue;
	// Outreach still to do (not done), each with its due date after any snooze: Marketing's audiences count these.
	const outreachOpen = tasks.outreach.map(({ item, task }) => ({ trigger: item.trigger, due: taskDue(task, item.from) }));
	const outreachDue = outreachOpen.map(entry => entry.due).sort()[0];
	const earliest = (dates: (string | undefined)[]) => dates.filter((date): date is string => Boolean(date)).sort()[0];
	return {
		balanceDue, expiringDue, followUpDue, outreachDue, due: earliest([balanceDue, expiringDue, followUpDue, outreachDue]),
		// Operational only (balances, expiries, follow-ups): Today's count leaves marketing outreach out.
		opsDue: earliest([balanceDue, expiringDue, followUpDue]),
		followUps: tasks.manual.length, outreach: tasks.outreach.length, outreachOpen: outreachOpen.length ? outreachOpen : undefined,
	};
}

/** Writes a task change and its history row (the outcome history: append-only `customerFollowUp` rows). */
export async function writeTask(ctx: MutationCtx, task: Task, patch: Partial<Task>, entry: { actor: string; kind: string; reason?: string }) {
	const next = { ...patch, revision: task.revision + 1 };
	await ctx.db.patch(task._id, { ...next, openDue: openDue({ ...task, ...next }) });
	await appendRecordHistory(ctx, {
		entityType: 'customerFollowUp', entityId: task._id, actor: entry.actor, kind: entry.kind, ...(entry.reason ? { reason: entry.reason } : {}),
		before: { status: task.status, ownerEmail: task.ownerEmail ?? null, snoozeUntil: task.snoozeUntil ?? null, customerId: task.customerId },
		after: { status: next.status ?? task.status, ownerEmail: (next.ownerEmail ?? task.ownerEmail) ?? null, snoozeUntil: ('snoozeUntil' in next ? next.snoozeUntil : task.snoozeUntil) ?? null,
			customerId: next.customerId ?? task.customerId, ...(next.lastOutcome ? { outcome: next.lastOutcome.kind, note: next.lastOutcome.note ?? null, ...(next.lastOutcome.channel ? { channel: next.lastOutcome.channel } : {}) } : {}) },
	});
	return next.revision;
}

/**
 * Closes a derived task whose reason is gone (paid, used, ended), one merged into a customer that has
 * its own, or an outreach task past its last useful day.
 */
export async function closeTask(ctx: MutationCtx, task: Task, kind: 'cleared' | 'merged' | 'expired', patch: Partial<Task> = {}) {
	await writeTask(ctx, task, { ...patch, status: 'done', doneAt: Date.now(), doneBy: 'system' }, { actor: 'system', kind });
}

/** After a follow-up change: updates the row's due fields at once (no recompute needed), adding a queued row if there is none. */
export async function syncChase(ctx: MutationCtx, customerId: Id<'customers'>) {
	let row = await chaseRow(ctx, customerId);
	if (!row) {
		await markChaseStale(ctx, [customerId]);
		row = await chaseRow(ctx, customerId);
		if (!row) return;
	}
	const fields = dueFields(row, await openTasks(ctx, customerId, row.outreachItems));
	// Patching a field to undefined removes it, so a cleared due date leaves its index range.
	await ctx.db.patch(row._id, fields);
}

/** At merge start: the merged customer's row goes (the kept customer is queued by the value hooks). */
export async function removeChaseRow(ctx: MutationCtx, customerId: Id<'customers'>) {
	const row = await chaseRow(ctx, customerId);
	if (row) await ctx.db.delete(row._id);
}

/** The kept customer's own open task for the same item: a derived kind, or an outreach task with the same key. */
async function keptTwin(ctx: QueryCtx, task: Task, destinationId: Id<'customers'>) {
	if (task.status === 'done' || task.kind === 'manual') return null;
	if (task.kind !== 'outreach') return await currentTask(ctx, destinationId, task.kind);
	if (!task.sourceKey) return null;
	const twin = await ctx.db.query('followUps').withIndex('by_sourceKey_and_customerId', q => q.eq('sourceKey', task.sourceKey).eq('customerId', destinationId)).first();
	return twin && twin.status !== 'done' ? twin : null;
}

/**
 * One merge batch: moves up to `limit` follow-ups (any status) to the kept customer. A derived task
 * (`balance`, `expiring`), or an outreach task for the same stay, lapse or occasion, that the kept
 * customer already has its own of is closed as merged; its history stays with it. The shrinking
 * source index is the work queue.
 */
export async function moveFollowUps(ctx: MutationCtx, job: { sourceId: Id<'customers'>; destinationId: Id<'customers'> }, limit: number) {
	const rows = await ctx.db.query('followUps').withIndex('by_customerId_and_status', q => q.eq('customerId', job.sourceId)).take(limit + 1);
	for (const task of rows.slice(0, limit)) {
		const kept = await keptTwin(ctx, task, job.destinationId);
		if (kept) await closeTask(ctx, task, 'merged', { customerId: job.destinationId });
		else await writeTask(ctx, task, { customerId: job.destinationId }, { actor: 'system', kind: 'merged' });
	}
	if (rows.length) await markChaseStale(ctx, [job.destinationId]);
	return { moved: Math.min(rows.length, limit), done: rows.length <= limit };
}

