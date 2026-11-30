import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { staffCapabilities, type StaffActor } from '../../auth/model';
import { ReadBudgetExceeded } from '../../lib/readBudget';
import { appendRecordHistory } from '../../settings/model';
import { addDays, isCalendarDate } from '../../shared/dates';
import { roundMoney } from '../../shared/orderMath';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import { ledgerRows, ownedBenefits, ownedList, type LedgerRow, type Owner } from './customerLedger';
import { budgetedReads, mergedProfiles } from './customerReads';
import { chaseRow, markChaseStale } from './customerChaseQueue';
import { countsTowardUnpaid, readUnpaid } from './openBills';

/**
 * To chase (Customers Phase 4a). Each customer's row says what is due: a **balance** (bills Unpaid
 * adds up, read by Unpaid's own reader), an **expiring** package or voucher (usable by Checkout's
 * rule, through the ledger, ending within 14 days), and open **follow-ups**. Balance and expiry are
 * worked out from the source records, so paying, spending or an end clears them; staff state (owner,
 * snooze, outcome) is kept on a follow-up task against the item's source key (`balance`, `expiring`).
 */

/** Usable instruments ending within this many days are to chase (design §C3). */
export const CHASE_DAYS = 14;
/** Open (and snoozed) manual follow-ups a customer may have; reads take one more. */
export const MAX_FOLLOW_UPS = 50;
/** Days ahead a snooze or a follow-up's due date may be set. */
const MAX_AHEAD = 365;
const NOTE_MAX = 500;
const TITLE_MAX = 200;

/**
 * Who the recompute prices bills as: company-wide at manager level, as Unpaid plans for any viewer
 * (planningActor), so the queue and the Money card agree.
 */
const systemActor = (): StaffActor => ({
	email: 'system', tokenIdentifier: 'system', role: 'manager', capabilities: staffCapabilities('manager'),
	branchIds: [], companyScope: true, pendingInvitation: null,
});

type Task = Doc<'followUps'>;
export type TaskKind = Task['kind'];
type Facts = Pick<Doc<'customerChase'>, 'balanceFrom' | 'expiringFrom'>;

/** The open or snoozed task of a derived item (`balance`, `expiring`): its staff state. */
export async function currentTask(ctx: QueryCtx, customerId: Id<'customers'>, kind: 'balance' | 'expiring') {
	const open = await ctx.db.query('followUps').withIndex('by_customerId_and_kind_and_status', q => q.eq('customerId', customerId).eq('kind', kind).eq('status', 'open')).first();
	return open ?? await ctx.db.query('followUps').withIndex('by_customerId_and_kind_and_status', q => q.eq('customerId', customerId).eq('kind', kind).eq('status', 'snoozed')).first();
}

/** A customer's open work: the derived items' tasks and every open or snoozed manual follow-up (at most 50 of each status). */
export async function openTasks(ctx: QueryCtx, customerId: Id<'customers'>) {
	const manual = async (status: 'open' | 'snoozed') => ctx.db.query('followUps').withIndex('by_customerId_and_kind_and_status', q => q.eq('customerId', customerId).eq('kind', 'manual').eq('status', status)).take(MAX_FOLLOW_UPS + 1);
	const [balance, expiring, open, snoozed] = await Promise.all([currentTask(ctx, customerId, 'balance'), currentTask(ctx, customerId, 'expiring'), manual('open'), manual('snoozed')]);
	return { balance, expiring, manual: [...open.slice(0, MAX_FOLLOW_UPS), ...snoozed.slice(0, MAX_FOLLOW_UPS)] };
}
type Tasks = Awaited<ReturnType<typeof openTasks>>;

/** When a task is due: its own date (or the source's), unless a snooze moves it later. */
export function taskDue(task: Task | null, from: string) {
	return task?.status === 'snoozed' && task.snoozeUntil && task.snoozeUntil > from ? task.snoozeUntil : from;
}

/** The queue's due fields from the derived facts and the tasks: each set only while its reason applies. */
export function dueFields(facts: Facts, tasks: Tasks) {
	const balanceDue = facts.balanceFrom ? taskDue(tasks.balance, facts.balanceFrom) : undefined;
	const expiringDue = facts.expiringFrom ? taskDue(tasks.expiring, facts.expiringFrom) : undefined;
	const followUpDue = tasks.manual.map(task => taskDue(task, task.due ?? '')).sort()[0];
	const due = [balanceDue, expiringDue, followUpDue].filter((date): date is string => Boolean(date)).sort()[0];
	return { balanceDue, expiringDue, followUpDue, due, followUps: tasks.manual.length };
}

/** Writes a task change and its history row (the outcome history: append-only `customerFollowUp` rows). */
async function writeTask(ctx: MutationCtx, task: Task, patch: Partial<Task>, entry: { actor: string; kind: string; reason?: string }) {
	const next = { ...patch, revision: task.revision + 1 };
	await ctx.db.patch(task._id, next);
	await appendRecordHistory(ctx, {
		entityType: 'customerFollowUp', entityId: task._id, actor: entry.actor, kind: entry.kind, ...(entry.reason ? { reason: entry.reason } : {}),
		before: { status: task.status, ownerEmail: task.ownerEmail ?? null, snoozeUntil: task.snoozeUntil ?? null, customerId: task.customerId },
		after: { status: next.status ?? task.status, ownerEmail: (next.ownerEmail ?? task.ownerEmail) ?? null, snoozeUntil: ('snoozeUntil' in next ? next.snoozeUntil : task.snoozeUntil) ?? null,
			customerId: next.customerId ?? task.customerId, ...(next.lastOutcome ? { outcome: next.lastOutcome.kind, note: next.lastOutcome.note ?? null } : {}) },
	});
	return next.revision;
}

/** Closes a derived task whose reason is gone (paid, used, ended), or one merged into a customer that has its own. */
async function closeTask(ctx: MutationCtx, task: Task, kind: 'cleared' | 'merged', patch: Partial<Task> = {}) {
	await writeTask(ctx, task, { ...patch, status: 'done', doneAt: Date.now(), doneBy: 'system' }, { actor: 'system', kind });
}

/**
 * Recomputes one customer's row from the source records, within one read budget: the bills Unpaid
 * adds up (due from the day the bill was opened, or its stay's check-out when that is later), and
 * the soonest usable instrument ending within 14 days. A merged customer's row goes. Derived tasks
 * whose reason cleared are closed. A cap or the budget marks the row partial.
 */
export async function refreshChase(ctx: MutationCtx, customerId: Id<'customers'>) {
	const row = await chaseRow(ctx, customerId);
	const customer = await ctx.db.get(customerId);
	if (!customer || customer.mergedInto) {
		if (row) await ctx.db.delete(row._id);
		return;
	}
	const now = Date.now();
	const today = resortTodayIso(now);
	let partial = false;
	const facts: Omit<Doc<'customerChase'>, '_id' | '_creationTime' | 'customerId' | 'active' | 'stale' | 'computedAt' | 'partial' | 'followUps'> = { balance: 0, bills: 0, expiring: 0 };

	try {
		const { bills, more, reads } = await readUnpaid(ctx, customerId, systemActor(), today);
		if (more || bills.some(bill => bill.state === 'unchecked')) partial = true;
		const counted = bills.filter(countsTowardUnpaid);
		for (const bill of counted) {
			const opened = resortTodayIso(bill.createdAt);
			const stay = bill.bookingId ? await reads.booking(bill.bookingId) : null;
			const from = stay && isCalendarDate(stay.checkOut) && stay.checkOut > opened ? stay.checkOut : opened;
			if (!facts.balanceFrom || from < facts.balanceFrom) Object.assign(facts, { balanceFrom: from, billId: bill._id });
		}
		facts.balance = roundMoney(counted.reduce((sum, bill) => sum + bill.due, 0));
		facts.bills = counted.length;
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		partial = true;
	}

	// Ends are resort midnights, worked out for the start of today as on the profile's ledger.
	const start = resortMidnight(today);
	const read = budgetedReads(ctx, () => { partial = true; });
	const aliases: Doc<'customers'>[] = [];
	const owned = ownedList();
	try {
		await mergedProfiles(ctx, customerId, read, aliases);
		const owners: Owner[] = [{ _id: customer._id, name: customer.name, merged: false }, ...aliases.map(alias => ({ _id: alias._id, name: alias.name, merged: true }))];
		await ownedBenefits(ctx, owners, read, start, owned);
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		partial = true;
	}
	if (owned.liveCut) partial = true;
	const rows: LedgerRow[] = [];
	// Only instruments not ended yet can be to chase; the ended ones need no rows.
	const live = { grants: owned.grants.filter(item => item.grant.expiresAt > start), vouchers: owned.vouchers.filter(item => item.voucher.effectiveExpiresAt !== null && item.voucher.effectiveExpiresAt > start) };
	if (await ledgerRows(ctx, live, read, start, rows)) partial = true;
	const ending = rows.filter(item => item.state === 'active' && item.validThrough !== null)
		.map(item => ({ label: item.label, last: resortTodayIso(item.validThrough!) })).sort((a, b) => a.last.localeCompare(b.last));
	const windowEnd = addDays(today, CHASE_DAYS);
	const inWindow = ending.filter(item => item.last <= windowEnd);
	const later = ending.find(item => item.last > windowEnd);
	if (inWindow.length) Object.assign(facts, { expiringFrom: inWindow[0].last, expiringLabel: inWindow[0].label, expiring: inWindow.length });
	// Again the day after the soonest one ends (the next takes its place), or when the next one enters the window.
	const refresh = [inWindow[0] && addDays(inWindow[0].last), later && addDays(later.last, -CHASE_DAYS)].filter((date): date is string => Boolean(date)).sort()[0];
	if (refresh) facts.refreshOn = refresh;

	const tasks = await openTasks(ctx, customerId);
	for (const kind of ['balance', 'expiring'] as const) {
		const task = tasks[kind];
		if (task && !(kind === 'balance' ? facts.balanceFrom : facts.expiringFrom)) {
			await closeTask(ctx, task, 'cleared');
			tasks[kind] = null;
		}
	}
	const fields = {
		...facts, customerId, active: !customer.archivedAt, stale: false, computedAt: now, partial, ...dueFields(facts, tasks),
	};
	if (row) await ctx.db.replace(row._id, fields);
	else await ctx.db.insert('customerChase', fields);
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

/**
 * One merge batch: moves up to `limit` follow-ups (any status) to the kept customer. A derived task
 * (`balance`, `expiring`) the kept customer already has its own of is closed as merged; its history
 * stays with it. The shrinking source index is the work queue.
 */
export async function moveFollowUps(ctx: MutationCtx, job: { sourceId: Id<'customers'>; destinationId: Id<'customers'> }, limit: number) {
	const rows = await ctx.db.query('followUps').withIndex('by_customerId_and_status', q => q.eq('customerId', job.sourceId)).take(limit + 1);
	for (const task of rows.slice(0, limit)) {
		const kept = task.kind !== 'manual' && task.status !== 'done' ? await currentTask(ctx, job.destinationId, task.kind) : null;
		if (kept) await closeTask(ctx, task, 'merged', { customerId: job.destinationId });
		else await writeTask(ctx, task, { customerId: job.destinationId }, { actor: 'system', kind: 'merged' });
	}
	if (rows.length) await markChaseStale(ctx, [job.destinationId]);
	return { moved: Math.min(rows.length, limit), done: rows.length <= limit };
}

export const outcomeKind = v.union(v.literal('reached'), v.literal('no_answer'), v.literal('left_message'), v.literal('paid'), v.literal('not_interested'), v.literal('other'));
export const chaseItemArg = v.union(
	v.object({ kind: v.literal('balance') }),
	v.object({ kind: v.literal('expiring') }),
	v.object({ kind: v.literal('manual'), followUpId: v.id('followUps') }),
);
export const chaseActionArg = v.union(
	v.object({ type: v.literal('claim') }),
	v.object({ type: v.literal('snooze'), until: v.string() }),
	v.object({ type: v.literal('outcome'), outcome: outcomeKind, note: v.optional(v.string()) }),
	v.object({ type: v.literal('done') }),
);

const CHANGED = 'This item changed since you opened it. Check it and try again.';

/** A staff member as a follow-up shows them: their name, else their email's first part. */
export type Staff = { email: string; name: string };

function futureDate(value: string, today: string, label: string) {
	if (!isCalendarDate(value)) throw new ConvexError(`Choose a ${label}.`);
	if (value > addDays(today, MAX_AHEAD)) throw new ConvexError(`Choose a ${label} within a year.`);
	return value;
}

function customerOpen(customer: Doc<'customers'> | null) {
	if (!customer) throw new ConvexError('Customer not found');
	if (customer.mergedInto) throw new ConvexError('This profile was merged. Open the kept customer.');
	return customer;
}

/**
 * Claims, snoozes, logs an outcome on, or finishes one To chase item. `expected` is the task revision
 * the screen showed (null: no task yet, as for a balance nobody has touched), so a change made in
 * another tab is refused rather than overwritten. A derived item gets its task on first use, and only
 * while its reason applies; it can't be marked done (it clears when paid, used or ended).
 */
export async function changeChaseItem(ctx: MutationCtx, staff: Staff, args: {
	customerId: Id<'customers'>; item: Infer<typeof chaseItemArg>; expected: number | null; action: Infer<typeof chaseActionArg>;
}) {
	const customer = customerOpen(await ctx.db.get(args.customerId));
	const today = resortTodayIso();
	const { item, action } = args;
	let task: Task | null;
	if (item.kind === 'manual') {
		task = await ctx.db.get(item.followUpId);
		if (!task || task.customerId !== customer._id || task.kind !== 'manual') throw new ConvexError('Follow-up not found');
		if (task.status === 'done') throw new ConvexError('This follow-up is already done.');
	} else task = await currentTask(ctx, customer._id, item.kind);
	if ((task?.revision ?? null) !== args.expected) throw new ConvexError(CHANGED);
	if (action.type === 'done' && item.kind !== 'manual') throw new ConvexError('This clears itself once it is paid, used or ended.');
	if (!task) {
		const row = await chaseRow(ctx, customer._id);
		if (!(item.kind === 'balance' ? row?.balanceFrom : row?.expiringFrom)) throw new ConvexError('Nothing is due here any more.');
		const id = await ctx.db.insert('followUps', { customerId: customer._id, kind: item.kind, status: 'open', revision: 0, createdAt: Date.now(), createdBy: staff.email });
		task = (await ctx.db.get(id))!;
	}
	let patch: Partial<Task>;
	switch (action.type) {
		case 'claim': patch = { ownerEmail: staff.email, ownerName: staff.name }; break;
		case 'snooze': {
			const until = futureDate(action.until, today, 'snooze date');
			if (until <= today) throw new ConvexError('Choose a snooze date after today.');
			patch = { status: 'snoozed', snoozeUntil: until };
			break;
		}
		case 'outcome': {
			const note = action.note?.trim();
			if (note && note.length > NOTE_MAX) throw new ConvexError(`Keep the note under ${NOTE_MAX} characters.`);
			if (action.outcome === 'other' && !note) throw new ConvexError('Add a note saying what happened.');
			// Logging an outcome wakes a snoozed item: it was dealt with now.
			patch = { status: 'open', snoozeUntil: undefined, lastOutcome: { kind: action.outcome, ...(note ? { note } : {}), at: Date.now(), by: staff.name } };
			break;
		}
		case 'done': patch = { status: 'done', doneAt: Date.now(), doneBy: staff.email }; break;
	}
	const revision = await writeTask(ctx, task, patch, { actor: staff.email, kind: action.type === 'outcome' ? `outcome:${action.outcome}` : action.type });
	await syncChase(ctx, customer._id);
	return { revision };
}

/** A manual follow-up added from the profile: what to do, when, and optionally owned by whoever adds it. */
export async function addManualFollowUp(ctx: MutationCtx, staff: Staff, args: { customerId: Id<'customers'>; title: string; due: string; assignToMe: boolean }) {
	const customer = customerOpen(await ctx.db.get(args.customerId));
	if (customer.archivedAt) throw new ConvexError('Restore this customer before adding a follow-up.');
	const title = args.title.trim();
	if (!title) throw new ConvexError('Say what to follow up.');
	if (title.length > TITLE_MAX) throw new ConvexError(`Keep it under ${TITLE_MAX} characters.`);
	const today = resortTodayIso();
	const due = futureDate(args.due, today, 'due date');
	if (due < today) throw new ConvexError('Choose today or a later date.');
	const open = await openTasks(ctx, customer._id);
	if (open.manual.length >= MAX_FOLLOW_UPS) throw new ConvexError(`This customer has ${MAX_FOLLOW_UPS} open follow-ups. Finish some first.`);
	const id = await ctx.db.insert('followUps', {
		customerId: customer._id, kind: 'manual', title, status: 'open', due, revision: 0, createdAt: Date.now(), createdBy: staff.email,
		...(args.assignToMe ? { ownerEmail: staff.email, ownerName: staff.name } : {}),
	});
	await appendRecordHistory(ctx, { entityType: 'customerFollowUp', entityId: id, actor: staff.email, kind: 'created', after: { title, due, ownerEmail: args.assignToMe ? staff.email : null, customerId: customer._id } });
	await syncChase(ctx, customer._id);
	return id;
}

export type DueState = 'overdue' | 'today' | 'upcoming';
const dueState = (due: string, today: string): DueState => due < today ? 'overdue' : due === today ? 'today' : 'upcoming';

/**
 * A customer's To chase items for the screen, earliest due first. No instrument or grant id: a
 * derived item is addressed by its kind, a manual one by its own follow-up id. `revision` is the
 * state to send back (null: no task yet). The balance names the bill to open first (an order id,
 * which Checkout already shows).
 */
export function chaseItems(row: Doc<'customerChase'>, tasks: Tasks, today: string, staffEmail: string) {
	const state = (task: Task | null) => ({
		owner: task?.ownerName ?? null, mine: Boolean(task?.ownerEmail && task.ownerEmail === staffEmail),
		snoozedUntil: task?.status === 'snoozed' && task.snoozeUntil && task.snoozeUntil > today ? task.snoozeUntil : null,
		lastOutcome: task?.lastOutcome ?? null, revision: task?.revision ?? null,
	});
	const items = [
		...(row.balanceDue ? [{
			key: 'balance', kind: 'balance' as const, followUpId: null, reason: 'Checkout balance', amount: row.balance, date: null, count: row.bills,
			billId: row.billId ?? null, due: row.balanceDue, dueState: dueState(row.balanceDue, today), ...state(tasks.balance),
		}] : []),
		...(row.expiringDue && row.expiringFrom ? [{
			key: 'expiring', kind: 'expiring' as const, followUpId: null, reason: `${row.expiringLabel ?? 'Package or voucher'} ends`, amount: null, date: row.expiringFrom, count: row.expiring,
			billId: null, due: row.expiringDue, dueState: dueState(row.expiringDue, today), ...state(tasks.expiring),
		}] : []),
		...tasks.manual.map(task => {
			const due = taskDue(task, task.due ?? today);
			return { key: task._id as string, kind: 'manual' as const, followUpId: task._id, reason: task.title ?? 'Follow up', amount: null, date: null, count: 1,
				billId: null, due, dueState: dueState(due, today), ...state(task) };
		}),
	];
	// Earliest due first; on one day a balance, then follow-ups, then an expiry.
	const rank = { balance: 0, manual: 1, expiring: 2 };
	return items.sort((a, b) => a.due.localeCompare(b.due) || rank[a.kind] - rank[b.kind]);
}
export type ChaseItem = ReturnType<typeof chaseItems>[number];
