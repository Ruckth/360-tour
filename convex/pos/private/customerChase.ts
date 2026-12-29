import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { staffCapabilities, type StaffActor } from '../../auth/model';
import { ReadBudgetExceeded } from '../../lib/readBudget';
import { closeTask, currentTask, dueFields, MAX_FOLLOW_UPS, openTasks, outreachTask, syncChase, taskDue, writeTask, type OutreachItem, type Tasks } from './followUpModel';
import { addDays, isCalendarDate } from '../../shared/dates';
import { roundMoney } from '../../shared/orderMath';
import { resortDateLabel, resortMidnight, resortTodayIso } from '../../shared/time';
import { ledgerRows, ownedBenefits, ownedList, type LedgerRow, type Owner } from './customerLedger';
import { budgetedReads, mergedProfiles } from './customerReads';
import { chaseRow } from './customerChaseQueue';
import { blockedBill, countsTowardUnpaid, readUnpaid } from './openBills';
import { clientKey, deriveOutreach, mergingInto } from './outreachModel';
import { valueRow } from './customerValueQueue';
import { readUnbilled } from './customerToPay';
import { consentChannel, CHANNEL_LABELS, monthDayLabel, type ConsentChannel, type OutreachTrigger } from '../../shared/customerConsent';
import { appendRecordHistory } from '../../audit/model';
import { assertNotErased } from './customerAccess';

/**
 * To chase (Customers Phase 4a). Each customer's row says what is due: a **balance** (the bills,
 * stays and visits Unpaid adds up, read by Unpaid's own readers), an **expiring** package or voucher (usable by Checkout's
 * rule, through the ledger, ending within 14 days), and open **follow-ups**. Balance and expiry are
 * worked out from the source records, so paying, spending or an end clears them; staff state (owner,
 * snooze, outcome) is kept on a follow-up task against the item's source key (`balance`, `expiring`).
 */

/** Usable instruments ending within this many days are to chase (design §C3). */
export const CHASE_DAYS = 14;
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
	// Whether each derived item is known to be over (so its task may close): not while a bill is only
	// blocked for now (a pending approval, a payment to check, not checked) or a read was cut short.
	let balanceSettled = false;
	let expiringSettled = false;
	let nextStay: string | null = null;

	try {
		const { bills, more, reads } = await readUnpaid(ctx, customerId, systemActor(), today);
		if (more || bills.some(bill => bill.state === 'unchecked')) partial = true;
		// A bill comped to nothing owes nothing: it isn't to chase.
		const counted = bills.filter(bill => countsTowardUnpaid(bill) && bill.due > 0);
		for (const bill of counted) {
			// Due from the day the bill opened, or the latest check-out of the stays it charges when later.
			let from = resortTodayIso(bill.createdAt);
			for (const id of bill.stays) {
				const stay = await reads.booking(id);
				if (stay && isCalendarDate(stay.checkOut) && stay.checkOut > from) from = stay.checkOut;
			}
			if (!facts.balanceFrom || from < facts.balanceFrom) Object.assign(facts, { balanceFrom: from, billId: bill._id });
		}
		// Stays and visits nobody put on a bill are owed all the same, by name.
		const unbilled = await readUnbilled(ctx, customerId, now);
		const debts = unbilled.items.filter(item => item.currency === 'THB');
		if (unbilled.more) partial = true;
		nextStay = unbilled.nextOn;
		if (debts.length) {
			facts.balanceLabel = debts[0].title;
			if (!facts.balanceFrom || debts[0].from < facts.balanceFrom) facts.balanceFrom = debts[0].from;
		}
		facts.balance = roundMoney([...counted.map(bill => bill.due), ...debts.map(item => item.owed)].reduce((sum, owed) => sum + owed, 0));
		facts.bills = counted.length + debts.length;
		// A payment still collecting (even with nothing left to take) isn't settled yet.
		balanceSettled = !more && !unbilled.more && facts.bills === 0 && !bills.some(bill => blockedBill(bill) || bill.state === 'paying');
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		partial = true;
	}

	// Ends are resort midnights, worked out for the start of today as on the profile's ledger.
	const start = resortMidnight(today);
	let instrumentsCut = false;
	const read = budgetedReads(ctx, () => { instrumentsCut = true; });
	const aliases: Doc<'customers'>[] = [];
	const owned = ownedList();
	try {
		await mergedProfiles(ctx, customerId, read, aliases);
		const owners: Owner[] = [{ _id: customer._id, name: customer.name, merged: false }, ...aliases.map(alias => ({ _id: alias._id, name: alias.name, merged: true }))];
		await ownedBenefits(ctx, owners, read, start, owned);
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		instrumentsCut = true;
	}
	if (owned.liveCut) instrumentsCut = true;
	if (instrumentsCut) partial = true;
	const rows: LedgerRow[] = [];
	// Only instruments not ended yet can be to chase (a pause stops the clock); the ended ones need no rows.
	const live = { grants: owned.grants.filter(item => item.grant.pause || item.grant.expiresAt > start), vouchers: owned.vouchers.filter(item => item.voucher.effectiveExpiresAt !== null && (item.voucher.pause || item.voucher.effectiveExpiresAt > start)) };
	const ledgerCut = await ledgerRows(ctx, live, read, start, rows);
	if (ledgerCut) partial = true;
	const ending = rows.filter(item => item.state === 'active' && item.validThrough !== null)
		.map(item => ({ label: item.label, last: resortTodayIso(item.validThrough!) })).sort((a, b) => a.last.localeCompare(b.last));
	const windowEnd = addDays(today, CHASE_DAYS);
	const inWindow = ending.filter(item => item.last <= windowEnd);
	const later = ending.find(item => item.last > windowEnd);
	if (inWindow.length) Object.assign(facts, { expiringFrom: inWindow[0].last, expiringLabel: inWindow[0].label, expiring: inWindow.length });
	// Again the day after the soonest one ends (the next takes its place), or when the next one enters the window.
	const refresh = [inWindow[0] && addDays(inWindow[0].last), later && addDays(later.last, -CHASE_DAYS)].filter((date): date is string => Boolean(date)).sort()[0];
	if (refresh) facts.refreshOn = refresh;
	// A paused instrument, or one held by a return in progress, can come back: its task stays open with its owner.
	const onHold = rows.some(item => (item.state === 'paused' || item.state === 'held') && item.balance > 0);
	expiringSettled = !instrumentsCut && !ledgerCut && inWindow.length === 0 && !onHold;

	// Outreach due now, from the source records; its date changes join the row's refresh day.
	const outreach = await deriveOutreach(ctx, customer, today);
	Object.assign(facts, { channels: outreach.channels, outreachItems: outreach.items.length ? outreach.items : undefined });
	const refreshOn = [facts.refreshOn, outreach.refreshOn, nextStay].filter((date): date is string => Boolean(date)).sort()[0];
	if (refreshOn) facts.refreshOn = refreshOn;
	const tasks = await openTasks(ctx, customerId, outreach.items);
	for (const entry of tasks.outreach) {
		const task = entry.task;
		if (!task) continue;
		// A stay relinked to this customer brings its review request's staff state with it; a corrected
		// occasion moves the item's last day, so its task takes the new one and a snooze stays within it.
		const patch: Partial<Task> = {
			...(task.customerId !== customerId ? { customerId } : {}),
			...(task.outreachUntil !== entry.item.until ? { outreachUntil: entry.item.until } : {}),
			...(task.status === 'snoozed' && task.snoozeUntil && task.snoozeUntil > entry.item.until ? { snoozeUntil: entry.item.until } : {}),
		};
		if (Object.keys(patch).length) entry.task = { ...task, ...patch, revision: await writeTask(ctx, task, patch, { actor: 'system', kind: patch.customerId ? 'relinked' : 'deadline' }) };
	}
	// Then staff state for items no longer due whose last day has passed closes.
	await closeEndedOutreach(ctx, customerId, today, new Set(outreach.items.map(item => item.key)));
	for (const kind of ['balance', 'expiring'] as const) {
		const task = tasks[kind];
		// A task closes only once its item is known to be over; while blocked it keeps its owner and comes back with it.
		if (task && (kind === 'balance' ? balanceSettled : expiringSettled)) {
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

/**
 * Open outreach staff state whose item is no longer due and has passed its last useful day closes (at
 * most 20 a recompute). An item still due keeps its task: its last day was just brought up to date.
 */
async function closeEndedOutreach(ctx: MutationCtx, customerId: Id<'customers'>, today: string, due: ReadonlySet<string>) {
	for (const status of ['open', 'snoozed'] as const) {
		const rows = await ctx.db.query('followUps').withIndex('by_customerId_and_kind_and_status', q => q.eq('customerId', customerId).eq('kind', 'outreach').eq('status', status)).take(20);
		for (const task of rows) if (task.outreachUntil && task.outreachUntil < today && !(task.sourceKey && due.has(task.sourceKey))) await closeTask(ctx, task, 'expired');
	}
}

export const outcomeKind = v.union(v.literal('reached'), v.literal('no_answer'), v.literal('left_message'), v.literal('paid'), v.literal('not_interested'), v.literal('other'), v.literal('sent'));
export const chaseItemArg = v.union(
	v.object({ kind: v.literal('balance') }),
	v.object({ kind: v.literal('expiring') }),
	v.object({ kind: v.literal('manual'), followUpId: v.id('followUps') }),
	/** Outreach is addressed by its key (what it is about), as balances and expiries by their kind. */
	v.object({ kind: v.literal('outreach'), key: v.string() }),
);
/** The task the screen showed and its revision; null when it showed no task yet (a balance nobody has touched). */
export const chaseExpectedArg = v.union(v.null(), v.object({ taskId: v.id('followUps'), revision: v.number() }));
export const chaseActionArg = v.union(
	v.object({ type: v.literal('claim') }),
	v.object({ type: v.literal('snooze'), until: v.string() }),
	/** `channel`: outreach only, the channel used; it must have active consent now. */
	v.object({ type: v.literal('outcome'), outcome: outcomeKind, note: v.optional(v.string()), channel: v.optional(consentChannel) }),
	v.object({ type: v.literal('done') }),
);

const CHANGED = 'Someone changed this. Review it again.';

/** A staff member as a follow-up shows them: their name, else their email's first part. */
export type Staff = { email: string; name: string };

/** Who is acting, named from their sign-in name when they act (so a later rename doesn't change past rows). */
export async function staffName(ctx: MutationCtx, email: string): Promise<Staff> {
	const identity = await ctx.auth.getUserIdentity();
	return { email, name: identity?.name?.trim() || email.split('@')[0] };
}

function futureDate(value: string, today: string, label: string) {
	if (!isCalendarDate(value)) throw new ConvexError(`Choose a ${label}.`);
	if (value > addDays(today, MAX_AHEAD)) throw new ConvexError(`Choose a ${label} within a year.`);
	return value;
}

function customerOpen(customer: Doc<'customers'> | null) {
	if (!customer) throw new ConvexError('Customer not found');
	if (customer.mergedInto) throw new ConvexError('This profile was merged. Open the kept customer.');
	assertNotErased(customer);
	return customer;
}

/**
 * Claims, snoozes, logs an outcome on, or finishes one To chase item. `expected` is the task revision
 * the screen showed (null: no task yet, as for a balance nobody has touched), so a change made in
 * another tab is refused rather than overwritten. A derived item gets its task on first use, and only
 * while its reason applies; it can't be marked done (it clears when paid, used or ended).
 */
export async function changeChaseItem(ctx: MutationCtx, staff: Staff, args: {
	customerId: Id<'customers'>; item: Infer<typeof chaseItemArg>; expected: { taskId: Id<'followUps'>; revision: number } | null; action: Infer<typeof chaseActionArg>;
}) {
	const customer = customerOpen(await ctx.db.get(args.customerId));
	const today = resortTodayIso();
	const { item, action } = args;
	let task: Task | null;
	// Outreach: checked live against the source records and consent now, not the row the screen showed.
	let outreach: OutreachItem | null = null;
	let channels: ConsentChannel[] = [];
	if (item.kind === 'manual') {
		task = await ctx.db.get(item.followUpId);
		if (!task || task.customerId !== customer._id || task.kind !== 'manual') throw new ConvexError('Follow-up not found');
		if (task.status === 'done') throw new ConvexError('This follow-up is already done.');
	} else if (item.kind === 'outreach') {
		if (await mergingInto(ctx, customer._id)) throw new ConvexError('A merge into this customer is still running. Try again when it finishes.');
		const live = await deriveOutreach(ctx, customer, today);
		outreach = live.items.find(entry => clientKey(entry) === item.key) ?? null;
		if (!outreach) throw new ConvexError(live.channels.length ? 'This is no longer due.' : "This guest hasn't agreed to marketing on any channel now.");
		// A return offer rests on the lifecycle: not while the customer's visits are being worked out again.
		if (outreach.trigger === 'return_offer' && action.type === 'outcome' && (await valueRow(ctx, customer._id))?.stale) throw new ConvexError("This guest's visits are being updated. Try again in a moment.");
		channels = live.channels;
		task = (await outreachTask(ctx, customer._id, outreach.key)).task;
	} else task = await currentTask(ctx, customer._id, item.kind);
	// The screen names the task it showed and its revision: a write meant for a task since closed never lands on its replacement.
	const expected = args.expected;
	if (expected === null ? task !== null : !task || task._id !== expected.taskId || task.revision !== expected.revision) throw new ConvexError(CHANGED);
	if (action.type === 'done' && item.kind !== 'manual' && item.kind !== 'outreach') throw new ConvexError('This clears itself once it is paid, used or ended.');
	if (!task && outreach) {
		const id = await ctx.db.insert('followUps', {
			customerId: customer._id, kind: 'outreach', trigger: outreach.trigger, sourceKey: outreach.key, aboutDate: outreach.aboutDate, outreachUntil: outreach.until,
			status: 'open', revision: 0, createdAt: Date.now(), createdBy: staff.email,
		});
		task = (await ctx.db.get(id))!;
	} else if (!task) {
		const row = await chaseRow(ctx, customer._id);
		if (!(item.kind === 'balance' ? row?.balanceFrom : row?.expiringFrom)) throw new ConvexError('Nothing is due here any more.');
		const id = await ctx.db.insert('followUps', { customerId: customer._id, kind: item.kind, status: 'open', revision: 0, createdAt: Date.now(), createdBy: staff.email });
		task = (await ctx.db.get(id))!;
	}
	if (!task) throw new ConvexError(CHANGED);
	// A review request's state follows its stay: one still on the customer it was linked to before moves here.
	let patch: Partial<Task> = task.customerId === customer._id ? {} : { customerId: customer._id };
	switch (action.type) {
		case 'claim': patch = { ...patch, ownerEmail: staff.email, ownerName: staff.name }; break;
		case 'snooze': {
			const until = futureDate(action.until, today, 'snooze date');
			// Later than today and than when it is due now (a snooze only ever moves the due date later).
			const row = item.kind === 'balance' || item.kind === 'expiring' ? await chaseRow(ctx, customer._id) : null;
			const dueNow = outreach ? taskDue(task, outreach.from) : item.kind === 'manual' ? taskDue(task, task.due ?? today) : (item.kind === 'balance' ? row?.balanceDue : row?.expiringDue) ?? today;
			if (until <= today || until <= dueNow) throw new ConvexError('Choose a date after the current due date.');
			// Outreach is useful only until its last day (the review window, the occasion, the return offer's 30 days).
			if (outreach && until > outreach.until) throw new ConvexError(`Choose ${resortDateLabel(outreach.until)} or earlier: it isn't useful after that.`);
			patch = { ...patch, status: 'snoozed', snoozeUntil: until };
			break;
		}
		case 'outcome': {
			const note = action.note?.trim();
			if (note && note.length > NOTE_MAX) throw new ConvexError(`Keep the note under ${NOTE_MAX} characters.`);
			if (action.outcome === 'other' && !note) throw new ConvexError('Add a note saying what happened.');
			// Outreach is marketing: it says which channel was used, and only one the guest agreed to, checked now.
			let channel: ConsentChannel | undefined;
			if (outreach) {
				if (!action.channel) throw new ConvexError('Choose the channel you used.');
				if (!channels.includes(action.channel)) throw new ConvexError(`This guest hasn't agreed to marketing by ${CHANNEL_LABELS[action.channel]}. Use a channel they agreed to, or record their consent first.`);
				if (action.outcome === 'paid') throw new ConvexError('Choose what happened.');
				channel = action.channel;
			} else if (action.channel || action.outcome === 'sent') throw new ConvexError('Choose what happened.');
			// Logging an outcome wakes a snoozed item: it was dealt with now.
			patch = { ...patch, status: 'open', snoozeUntil: undefined, lastOutcome: { kind: action.outcome, ...(note ? { note } : {}), at: Date.now(), by: staff.name, ...(channel ? { channel } : {}) } };
			break;
		}
		case 'done': patch = { ...patch, status: 'done', doneAt: Date.now(), doneBy: staff.email }; break;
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
		customerId: customer._id, kind: 'manual', title, status: 'open', due, openDue: due, revision: 0, createdAt: Date.now(), createdBy: staff.email,
		...(args.assignToMe ? { ownerEmail: staff.email, ownerName: staff.name } : {}),
	});
	await appendRecordHistory(ctx, { entityType: 'customerFollowUp', entityId: id, actor: staff.email, kind: 'created', after: { title, due, ownerEmail: args.assignToMe ? staff.email : null, customerId: customer._id } });
	await syncChase(ctx, customer._id);
	return id;
}

export type DueState = 'overdue' | 'today' | 'upcoming';
const dueState = (due: string, today: string): DueState => due < today ? 'overdue' : due === today ? 'today' : 'upcoming';

const TRIGGER_REASON: Record<OutreachTrigger, string> = { review_request: 'Review request', return_offer: 'Return offer', birthday: 'Birthday', anniversary: 'Anniversary' };

/** An outreach item's reason: "Review request · Pool Villa 04", "Birthday · 5 Jan". */
function outreachReason(item: OutreachItem) {
	const reason = TRIGGER_REASON[item.trigger];
	const about = item.trigger === 'birthday' || item.trigger === 'anniversary' ? monthDayLabel(item.aboutDate.slice(5)) : item.label;
	return about ? `${reason} · ${about}` : reason;
}


/**
 * A customer's To chase items for the screen, earliest due first. No instrument or grant id: a
 * derived item is addressed by its kind, a manual or outreach one by its own follow-up id. `revision`
 * is the state to send back (null: no task yet). The balance names the bill to open first (an order
 * id, which Checkout already shows). Outreach items carry the channels the guest agreed to now
 * (`channels`, read by the caller only when there is one), and the day they are about.
 */
export function chaseItems(row: Doc<'customerChase'>, tasks: Tasks, today: string, staffEmail: string) {
	const state = (task: Task | null) => ({
		owner: task?.ownerName ?? null, mine: Boolean(task?.ownerEmail && task.ownerEmail === staffEmail),
		snoozedUntil: task?.status === 'snoozed' && task.snoozeUntil && task.snoozeUntil > today ? task.snoozeUntil : null,
		lastOutcome: task?.lastOutcome ?? null, revision: task?.revision ?? null,
		trigger: null as OutreachTrigger | null, channels: null as ConsentChannel[] | null, until: null as string | null,
	});
	const items = [
		...(row.balanceDue ? [{
			key: 'balance', kind: 'balance' as const, followUpId: tasks.balance?._id ?? null, reason: row.balanceLabel ?? 'Checkout balance', amount: row.balance, date: null, count: row.bills,
			billId: row.billId ?? null, due: row.balanceDue, dueState: dueState(row.balanceDue, today), ...state(tasks.balance),
		}] : []),
		...(row.expiringDue && row.expiringFrom ? [{
			key: 'expiring', kind: 'expiring' as const, followUpId: tasks.expiring?._id ?? null, reason: `${row.expiringLabel ?? 'Package or voucher'} ends`, amount: null, date: row.expiringFrom, count: row.expiring,
			billId: null, due: row.expiringDue, dueState: dueState(row.expiringDue, today), ...state(tasks.expiring),
		}] : []),
		...tasks.manual.map(task => {
			const due = taskDue(task, task.due ?? today);
			return { key: task._id as string, kind: 'manual' as const, followUpId: task._id, reason: task.title ?? 'Follow up', amount: null, date: null, count: 1,
				billId: null, due, dueState: dueState(due, today), ...state(task) };
		}),
		...tasks.outreach.map(({ item, task }) => {
			const due = taskDue(task, item.from);
			return { key: clientKey(item), kind: 'outreach' as const, followUpId: task?._id ?? null, reason: outreachReason(item), amount: null, date: item.aboutDate, count: 1,
				billId: null, due, dueState: dueState(due, today), ...state(task), trigger: item.trigger, channels: [...(row.channels ?? [])], until: item.until };
		}),
	];
	// Earliest due first; on one day a balance, then follow-ups, then an expiry, then outreach.
	const rank = { balance: 0, manual: 1, expiring: 2, outreach: 3 };
	return items.sort((a, b) => a.due.localeCompare(b.due) || rank[a.kind] - rank[b.kind]);
}
export type ChaseItem = ReturnType<typeof chaseItems>[number];
