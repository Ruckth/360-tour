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
/** Open outreach tasks read per customer, soonest first (a stay's review request, a return offer, two occasions). */
export const MAX_OUTREACH = 20;

type Task = Doc<'followUps'>;
export type TaskKind = Task['kind'];
type Facts = Pick<Doc<'customerChase'>, 'balanceFrom' | 'expiringFrom'>;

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
export async function openTasks(ctx: QueryCtx, customerId: Id<'customers'>) {
	const [balance, expiring, manual, outreach] = await Promise.all([
		currentTask(ctx, customerId, 'balance'), currentTask(ctx, customerId, 'expiring'),
		ctx.db.query('followUps').withIndex('by_customerId_and_kind_and_openDue', q => q.eq('customerId', customerId).eq('kind', 'manual').gte('openDue', '0')).take(MAX_FOLLOW_UPS + 1),
		openOutreach(ctx, customerId, MAX_OUTREACH),
	]);
	return { balance, expiring, manual: manual.slice(0, MAX_FOLLOW_UPS), moreManual: manual.length > MAX_FOLLOW_UPS, outreach };
}

/** A customer's open or snoozed outreach tasks, soonest due first. */
export function openOutreach(ctx: QueryCtx, customerId: Id<'customers'>, limit: number) {
	return ctx.db.query('followUps').withIndex('by_customerId_and_kind_and_openDue', q => q.eq('customerId', customerId).eq('kind', 'outreach').gte('openDue', '0')).take(limit);
}

/** A manual or outreach task's place in the open order: its effective due date while open or snoozed, none once done. */
export function openDue(task: Pick<Task, 'kind' | 'status' | 'due' | 'snoozeUntil'>) {
	return (task.kind === 'manual' || task.kind === 'outreach') && task.status !== 'done' ? taskDue(task, task.due ?? '') : undefined;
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
	const outreachDue = tasks.outreach[0]?.openDue;
	const due = [balanceDue, expiringDue, followUpDue, outreachDue].filter((date): date is string => Boolean(date)).sort()[0];
	return { balanceDue, expiringDue, followUpDue, outreachDue, due, followUps: tasks.manual.length, outreach: tasks.outreach.length };
}

/** Writes a task change and its history row (the outcome history: append-only `customerFollowUp` rows). */
export async function writeTask(ctx: MutationCtx, task: Task, patch: Partial<Task>, entry: { actor: string; kind: string; reason?: string }) {
	const next = { ...patch, revision: task.revision + 1 };
	const after = { ...task, ...next };
	// Both leave their index ranges once the task is done.
	await ctx.db.patch(task._id, { ...next, openDue: openDue(after), outreachUntil: after.status === 'done' ? undefined : after.outreachUntil });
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
 * its own, or an outreach task past its last useful day or without any consented channel left.
 */
export async function closeTask(ctx: MutationCtx, task: Task, kind: 'cleared' | 'merged' | 'expired' | 'consent_withdrawn', patch: Partial<Task> = {}) {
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
	const fields = dueFields(row, await openTasks(ctx, customerId));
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
	const twin = await ctx.db.query('followUps').withIndex('by_customerId_and_sourceKey', q => q.eq('customerId', destinationId).eq('sourceKey', task.sourceKey)).first();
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

