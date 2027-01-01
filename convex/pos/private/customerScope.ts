import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { canCustomer, worksAtResort, type StaffAccess } from '../../auth/model';
import { readOnce } from '../../lib/readBudget';
import type { CustomerSection } from '../../shared/customerLens';
import { appointmentToday, appointmentTodayUntil, LATE_VISIT_MS, onlyTyped, stayOpensCustomer, stayToday } from '../../shared/customerToday';
import { addDays, MAX_STAY_NIGHTS } from '../../shared/dates';
import { phoneLookupDigits } from '../../shared/phone';
import { refuse } from '../../shared/refuse';
import { resortDayRange } from '../../shared/time';
import { hasOwnList, openCustomerSection } from './customerAccess';
import { customerIdSet, customerProfiles, keptProfile } from './customerIds';
import type { OrderSource } from './orderLinks';

/**
 * WHICH customers someone with their own list may open: everyone with `openAll`, else those with a
 * visit today at a branch they belong to. People without a list open everyone, but customers, stays
 * and visits carry no branch and belong to the resort: someone who works only at another branch reads
 * names, dates and amounts, and no phone, email or notes (seesContacts).
 */

type Staff = Pick<StaffAccess, 'role' | 'companyScope' | 'capabilities' | 'customerAccess' | 'branchIds' | 'atResort' | 'email'>;

/** Whether this person may read how to reach the resort's guests at all: they work at the resort, and with their own list it has `book`. */
export const seesContacts = async (ctx: QueryCtx, staff: Staff) => (!hasOwnList(staff) || canCustomer(staff, 'book')) && await worksAtResort(ctx, staff);

/** Appointments or stays of one customer looked at for "today"; far above what one person has in a day. */
const TODAY_ROWS = 50;
/** Appointments of the day, and stays of each status that may cover it, read for the list of today's customers. */
const TODAY_APPOINTMENTS = 500;
const TODAY_STAYS = 500;
const STAY_STATUSES = ['pending', 'confirmed', 'completed'] as const;

/** Customers of one read worked out one by one; a calendar with more reads the day's customers once instead. */
const LOOKUPS = 30;

/** Whether today's customers are all this person may open. */
export const onlyToday = (staff: Pick<StaffAccess, 'role' | 'customerAccess'>) => hasOwnList(staff) && !canCustomer(staff, 'openAll');

/** One answer for "no such customer" and "not yours today", so a refusal tells nothing. */
export function refuseCustomer(): never {
	refuse('customer_unavailable', 'This customer isn\'t open to you. You can open customers who have a visit today.');
}

/** customerIdSet for a list, where one person with too many merged profiles must not stop everyone else's rows: null for them. */
async function groupIds(ctx: QueryCtx, id: Id<'customers'>): Promise<Id<'customers'>[] | null> {
	try { return await customerIdSet(ctx, id); } catch (error) {
		if (error instanceof ConvexError && (error.data as { code?: string } | null)?.code === 'too_many_profiles') return null;
		throw error;
	}
}

/** People being erased at one time that one read takes; with more, the customers asked about are looked at one by one. */
const ERASING_ROWS = 200;

type MaybeCustomer = Id<'customers'> | null | undefined;

/** Everyone being erased with all profiles merged into theirs, or null when there are more than one read takes. */
export async function allErasing(ctx: QueryCtx): Promise<ReadonlySet<Id<'customers'>> | null> {
	const rows = await ctx.db.query('customers').withIndex('by_erasingAt', q => q.gt('erasingAt', 0)).take(ERASING_ROWS + 1);
	if (rows.length > ERASING_ROWS) return null;
	const closed = new Set<Id<'customers'>>();
	for (const row of rows) if (!closed.has(row._id)) for (const id of await groupIds(ctx, row._id) ?? [row._id]) closed.add(id);
	return closed;
}

/**
 * Whether a customer is being erased, also when only a profile merged with theirs is marked: they are in no
 * list, search, suggestion, preview or count, for anyone. Almost always one empty index read, however many
 * customers are asked about; while more than 200 are being erased, each is looked at on its own.
 */
function erasingReader(ctx: QueryCtx) {
	let all: ReturnType<typeof allErasing> | undefined;
	const marked = readOnce(async (id: Id<'customers'>) => (await Promise.all((await groupIds(ctx, id) ?? [id]).map(profile => ctx.db.get(profile)))).some(profile => profile?.erasingAt !== undefined));
	return async (id: MaybeCustomer) => {
		if (!id) return false;
		const closed = await (all ??= allErasing(ctx));
		return closed ? closed.has(id) : await marked(id);
	};
}

/** Those of these customers who are being erased. Pass everyone a page is about at once. */
export async function erasingProfiles(ctx: QueryCtx, among: readonly MaybeCustomer[]): Promise<ReadonlySet<Id<'customers'>>> {
	const erasing = erasingReader(ctx), closed = new Set<Id<'customers'>>();
	await Promise.all([...new Set(among)].map(async id => { if (id && await erasing(id)) closed.add(id); }));
	return closed;
}

/** The rows that name nobody being erased. */
export async function withoutErasing<T>(ctx: QueryCtx, rows: readonly T[], customerOf: (row: T) => MaybeCustomer): Promise<T[]> {
	const erasing = await erasingProfiles(ctx, rows.map(customerOf));
	return erasing.size ? rows.filter(row => !erasing.has(customerOf(row)!)) : [...rows];
}

/**
 * withoutErasing for stays suggested by a phone or email someone types: a stay nobody linked to a
 * customer goes too, when its contact is that of someone being erased.
 */
export async function staysWithoutErasing(ctx: QueryCtx, stays: readonly Doc<'bookings'>[]): Promise<Doc<'bookings'>[]> {
	if (!stays.length) return [];
	const all = await allErasing(ctx);
	if (all && !all.size) return [...stays];
	const digitsOf = (stay: Doc<'bookings'>) => stay.guestPhone.replace(/\D/g, ''), emailOf = (stay: Doc<'bookings'>) => stay.guestEmail?.trim().toLowerCase();
	const linked = await withoutErasing(ctx, stays, stay => stay.customerId);
	// With more than one read takes, the people with each of these contacts instead of everyone being erased.
	const marked = all ? await Promise.all([...all].map(id => ctx.db.get(id))) : (await Promise.all([...new Map(linked.map(stay => [`${digitsOf(stay)} ${emailOf(stay)}`, stay])).values()].slice(0, CONTACTS).map(stay => peopleWith(ctx, [stay.guestPhone, stay.guestEmail])))).flat().filter(profile => profile.erasingAt !== undefined);
	const phones = new Set(marked.flatMap(profile => profile?.phone ? phoneLookupDigits(profile.phone) : []));
	const emails = new Set(marked.map(profile => profile?.emailNormalized).filter(Boolean));
	return linked.filter(stay => !phones.has(digitsOf(stay)) && !emails.has(emailOf(stay)));
}

/** Profiles with one phone or email looked at for an exact match; more people than this is no exact match anyway. */
const MATCH_ROWS = 20;
/** Different contacts of stays looked up while very many people are being erased. */
const CONTACTS = 50;

/** Every profile with exactly one of these: a whole phone number, never a few digits, or an email. */
async function peopleWith(ctx: QueryCtx, contacts: readonly (string | undefined)[]): Promise<Doc<'customers'>[]> {
	return (await Promise.all(contacts.map(async contact => {
		const typed = contact?.trim() ?? '';
		if (typed.includes('@')) return await ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', typed.toLowerCase())).take(MATCH_ROWS);
		if (typed.replace(/\D/g, '').length < 8) return [];
		return (await Promise.all(phoneLookupDigits(typed).map(digits => ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', digits)).take(MATCH_ROWS)))).flat();
	}))).flat();
}

/**
 * The one rule for linking someone who isn't here to a visit or a stay, which opens them: a whole phone
 * number or email that belongs to exactly one person, all their merged profiles being one. Undefined for
 * nobody, for several, and for someone archived or being erased, so the answer can stay the same for all.
 */
export async function exactCustomer(ctx: QueryCtx, contact: string | undefined): Promise<Doc<'customers'> | undefined> {
	const kept = new Map<Id<'customers'>, Doc<'customers'>>();
	for (const row of await peopleWith(ctx, [contact])) {
		const profiles = await customerProfiles(ctx, row._id);
		if (profiles.some(profile => profile.erasingAt !== undefined)) return undefined;
		if (profiles.length && profiles[0].archivedAt === undefined) kept.set(profiles[0]._id, profiles[0]);
	}
	const [found, second] = [...kept.values()];
	return second ? undefined : found;
}

/** Whether any of these profiles has a visit on this resort day (server time). */
export const hasVisitToday = async (ctx: QueryCtx, customerIds: readonly Id<'customers'>[], now = Date.now()) => await visitTodayUntil(ctx, customerIds, now) !== null;

/** Until when these profiles' visits of today open them if nothing changes, and null when they have none. */
export async function visitTodayUntil(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], now = Date.now()): Promise<number | null> {
	let until: number | null = null;
	const day = resortDayRange(now);
	const earliest = addDays(day.date, -MAX_STAY_NIGHTS);
	for (const id of customerIds) {
		// From last evening on: a visit that is still in service counts after midnight.
		const appointments = await ctx.db.query('appointments')
			.withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', id).gte('start', Math.min(day.start, now - LATE_VISIT_MS)).lt('start', day.end)).order('desc').take(TODAY_ROWS);
		for (const row of appointments) if (appointmentToday(row, day, now)) until = Math.max(until ?? 0, appointmentTodayUntil(row, day));
		if (until === day.end) return until;
		const stays = await ctx.db.query('bookings')
			.withIndex('by_customerId_and_checkIn', q => q.eq('customerId', id).gte('checkIn', earliest).lte('checkIn', day.date)).order('desc').take(TODAY_ROWS);
		if (stays.some(row => stayOpensCustomer(row, day.date))) return day.end;
	}
	return until;
}

/** A customer this person added today, or a bill they opened today. */
export function madeToday({ email }: { email: string | null }, row: { createdBy: string; createdAt: number }) {
	const { start, end } = resortDayRange();
	return row.createdBy === email && row.createdAt >= start && row.createdAt < end;
}

/**
 * Refuses a customer this person's list doesn't reach, also one being erased. `created`: a bill may
 * also take the customer this person added today, whose details they typed themselves.
 */
export async function requireReach(ctx: QueryCtx, staff: Staff, customerId: Id<'customers'>, options: { created?: boolean } = {}) {
	if ((await erasingProfiles(ctx, [customerId])).size) refuseCustomer();
	if (!hasOwnList(staff)) return;
	const profiles = await customerProfiles(ctx, customerId);
	if (!profiles.length) refuseCustomer();
	if (!onlyToday(staff)) return;
	const [customer] = profiles;
	if (options.created && customer._id === customerId && madeToday(staff, customer)) return;
	if (!await worksAtResort(ctx, staff) || !await hasVisitToday(ctx, profiles.map(profile => profile._id))) refuseCustomer();
}

/** requireCustomerSection for one customer: the section is in the person's list, and the customer is within their reach. */
export async function openCustomer(ctx: QueryCtx, staff: Staff, section: Exclude<CustomerSection, 'finance'>, customerId: Id<'customers'>) {
	openCustomerSection(staff, section);
	await requireReach(ctx, staff, customerId);
}

type Stay = Pick<Doc<'bookings'>, 'customerId' | 'status' | 'checkIn' | 'checkOut'>;
type Visit = Pick<Doc<'appointments'>, 'attendeeId' | 'status' | 'start' | 'end'>;

/**
 * Who this person's list reaches, for rows read for another purpose (a bill, a calendar, a history):
 * each customer is worked out once. People without a list reach everyone, and at another branch no contact.
 */
export function reachReader(ctx: QueryCtx, staff: Staff) {
	const listed = hasOwnList(staff), everyone = !onlyToday(staff);
	const known = new Map<Id<'customers'>, Promise<boolean>>();
	let resort: Promise<boolean> | undefined, day: Promise<ReadonlySet<Id<'customers'>>> | undefined;
	const erasing = erasingReader(ctx);
	const atResort = () => resort ??= worksAtResort(ctx, staff);
	const everyoneToday = async () => {
		const { customers } = await todayCustomers(ctx, staff);
		return new Set((await Promise.all(customers.map(row => groupIds(ctx, row._id)))).flatMap(ids => ids ?? []));
	};
	const today = async (id: Id<'customers'>) => known.size > LOOKUPS ? (await (day ??= everyoneToday())).has(id)
		: await atResort() && await hasVisitToday(ctx, await groupIds(ctx, id) ?? []);
	/** `undefined`: nobody known, so only for someone who may open any customer. */
	const customer = async (id: Id<'customers'> | undefined) => {
		if (!listed) return true;
		if (await erasing(id)) return false;
		if (everyone || id === undefined) return everyone;
		let answer = known.get(id);
		if (!answer) known.set(id, answer = today(id));
		return await answer;
	};
	/**
	 * A stay or an appointment: also one of today itself, whoever it is for. That opens what the row holds (what
	 * the guest typed, its bill), and nothing of the profile linked to it: ask `customer` for that.
	 */
	const visit = async (row: Stay | Visit) => {
		if (!listed) return true;
		const isStay = 'checkIn' in row, id = isStay ? row.customerId : row.attendeeId;
		if (await erasing(id)) return false;
		if (everyone) return true;
		const now = resortDayRange();
		return await atResort() && (isStay ? stayToday(row, now.date) : appointmentToday(row, now)) || await customer(id);
	};
	let contacts: Promise<boolean> | undefined;
	const book = () => contacts ??= seesContacts(ctx, staff);
	return {
		customer, visit,
		/** At the till: the phone and email on a bill, of a customer they reach, with `book`. */
		billContact: async (id: Id<'customers'> | undefined) => await book() && await customer(id),
		/**
		 * The guest's phone, email, notes and links on a stay or an appointment, wherever it shows: `book` and
		 * reach, both. In the hotel's calendars and searches names, dates and amounts show without, since the
		 * work needs them.
		 */
		guestContact: async (row: Stay | Visit) => await book() && await visit(row),
	};
}

/** The customer's own profile, for a name on another record: nobody when the list doesn't reach them, or once they are being erased. */
export async function reachedProfile(ctx: QueryCtx, reach: Pick<ReturnType<typeof reachReader>, 'customer'>, id: Id<'customers'>) {
	return await reach.customer(id) && !(await erasingProfiles(ctx, [id])).size ? await keptProfile(ctx, id) : null;
}
export type ReachReader = ReturnType<typeof reachReader>;

type Payer = { phone?: string; email?: string } | null;
/** A customer as a bill names them: the name always, since the bill must be payable; the phone and email only when `open`. */
export const payerLine = <T extends Payer>(payer: T, open: boolean): T => open || !payer ? payer : { ...payer, phone: undefined, email: undefined };

/** Corrections of a bill's customer: each side by its own customer, as `payerLine`. */
export async function correctionsWithinReach<T extends Pick<Doc<'orderCorrections'>, 'customerBefore' | 'customerAfter' | 'customerIdBefore' | 'customerIdAfter'>>(reach: ReachReader, rows: readonly T[]): Promise<T[]> {
	return await Promise.all(rows.map(async row => !row.customerBefore && !row.customerAfter ? row : {
		...row,
		customerBefore: payerLine(row.customerBefore ?? null, await reach.billContact(row.customerIdBefore ?? undefined)) ?? row.customerBefore,
		customerAfter: payerLine(row.customerAfter ?? null, await reach.billContact(row.customerIdAfter ?? undefined)) ?? row.customerAfter,
	}));
}

/** Whether someone may open one stay: anyone without a list; with one, a stay of today or of a customer their list reaches. */
export const reachesStay = (ctx: QueryCtx, staff: Staff, booking: Stay) => reachReader(ctx, staff).visit(booking);

const ASK = 'Ask someone who can open any customer.';

/** For a change to who a visit is for: someone with their own list makes it only on a visit they reach, or the guest on it would open with the new customer. */
export async function requireVisitReach(ctx: QueryCtx, staff: Staff, row: Stay | Visit) {
	if (hasOwnList(staff) && !await reachReader(ctx, staff).visit(row)) refuse('customer_unavailable', ASK);
}

/** Rows of one record's history of today looked at for who changed it; with more changes than this someone else decides. */
const UNDO_ROWS = 20;
/** What must still be as it was for "bring it back" to be only that: the day, and who the visit is for. */
const SAME_VISIT = ['checkIn', 'checkOut', 'start', 'attendeeId'] as const;

/**
 * The stay or visit as it was today before this person cancelled it or marked a no-show, from its stored
 * history: they did it today themselves, and its day and customer are unchanged since. Null in every other
 * case, so only their own mistake can be taken back this way. `customerId`: who it will be for again.
 */
async function beforeOwnChange<Row extends Doc<'bookings'> | Doc<'appointments'>>(ctx: QueryCtx, staff: Staff, row: Row, customerId: Id<'customers'> | undefined): Promise<Row | null> {
	const isStay = 'checkIn' in row, day = resortDayRange();
	const since = (entityType: string, from: number) => ctx.db.query('recordChanges')
		.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', entityType).eq('entityId', row._id).gte('recordedAt', from));
	let status: Row['status'] = row.status;
	for (const change of await since(isStay ? 'booking' : 'appointment', day.start).order('desc').take(UNDO_ROWS)) {
		const before = (change.before ?? {}) as Partial<Row>, after = (change.after ?? {}) as Partial<Row>;
		if (SAME_VISIT.some(field => field in before)) return null;
		if (before.status === undefined) continue;
		if (change.actor !== staff.email || after.status !== status) return null;
		status = before.status;
		const was: Row = { ...row, status };
		if (!('checkIn' in was ? stayToday(was, day.date) : appointmentToday(was, day))) continue;
		if (!isStay || !customerId) return was;
		// Cancelling takes an automatic link off a stay, so its first change of customer since says who it was for.
		const relinked = await since('bookingCustomer', change.recordedAt).first();
		const customer = relinked ? (relinked.before as { customerId?: Id<'customers'> | null } | undefined)?.customerId : row.customerId;
		return customer && (await groupIds(ctx, customerId))?.includes(customer) ? was : null;
	}
	return null;
}

/** Whether the phone or email on this row belongs to exactly this customer: the rule for linking someone who isn't here (exactCustomer). */
async function namesExactly(ctx: QueryCtx, row: Pick<Doc<'bookings'>, 'guestPhone' | 'guestEmail'>, customerId: Id<'customers'>) {
	const ids = await groupIds(ctx, customerId);
	for (const contact of [row.guestPhone, row.guestEmail]) {
		const found = await exactCustomer(ctx, contact);
		if (found && ids?.includes(found._id)) return true;
	}
	return false;
}

/**
 * For every command that changes when a stay or a visit is, brings a cancelled one back, or makes an unpaid
 * online stay count: "a visit today" opens a customer, so someone who opens only those may not put one they
 * don't reach onto today. Pass the stored row and what the command changes. Other days, and customers within
 * reach, are as without a list. Beside those:
 * - taking back their own cancellation or no-show of today, when that opens nobody it didn't open before;
 * - with `book`, an online stay of today to confirm or check in, and a stay or visit they made themselves to
 *   move to today, when nobody is linked or its phone or email is exactly that customer's (as for a new one).
 * Taking a payment is never refused here: it confirms the stay, and leaves its own trace.
 */
export async function requireMoveWithinReach<Row extends Doc<'bookings'> | Doc<'appointments'>>(ctx: QueryCtx, staff: Staff, row: Row, change: Partial<Row>) {
	if (!onlyToday(staff)) return;
	const day = resortDayRange();
	const isToday = (visit: Row) => 'checkIn' in visit ? stayToday(visit, day.date) : appointmentToday(visit, day);
	const opens = (visit: Row) => 'checkIn' in visit ? stayOpensCustomer(visit, day.date) : isToday(visit);
	const after: Row = { ...row, ...change };
	if (!isToday(after)) return;
	const reach = reachReader(ctx, staff), customerId = 'checkIn' in after ? after.customerId : after.attendeeId;
	if (await reach.customer(customerId)) return;
	if ((await erasingProfiles(ctx, [customerId])).size || !await worksAtResort(ctx, staff)) refuse('customer_unavailable', ASK);
	const before = isToday(row) ? row : await beforeOwnChange(ctx, staff, row, customerId);
	if (before && (!customerId || !opens(after) || opens(before))) return;
	const moved = row.createdBy === staff.email && isToday({ ...after, status: row.status });
	if (canCustomer(staff, 'book') && (before || moved) && (!customerId || await namesExactly(ctx, row, customerId))) return;
	refuse('customer_unavailable', ASK);
}

/** For taking the customer off a bill or replacing them: one within reach, or a bill this person opened today. */
export async function requirePayerWithinReach(ctx: QueryCtx, staff: Staff, order: Pick<Doc<'orders'>, 'customerId' | 'createdBy' | 'createdAt'>) {
	if (!onlyToday(staff) || !order.customerId) return;
	if (madeToday(staff, order)) return;
	if (!await reachReader(ctx, staff).customer(order.customerId)) refuse('customer_unavailable', ASK);
}

/** guestContact of a stay or an appointment named by id: its history is read without phone and email otherwise, also once the record is gone. */
export async function reachesContact(ctx: QueryCtx, staff: Staff, table: 'bookings' | 'appointments', id: string) {
	if (!hasOwnList(staff)) return await seesContacts(ctx, staff);
	const known = ctx.db.normalizeId(table, id), row = known && await ctx.db.get(known);
	return row ? await reachReader(ctx, staff).guestContact(row) : false;
}

/** requireReach for a list: the rows this person may see. */
export async function withinReach<T>(ctx: QueryCtx, staff: Staff, rows: readonly T[], customerOf: (row: T) => Id<'customers'>): Promise<T[]> {
	if (!hasOwnList(staff)) return await withoutErasing(ctx, rows, customerOf);
	const reach = reachReader(ctx, staff), kept: T[] = [];
	for (const row of rows) if (await reach.customer(customerOf(row))) kept.push(row);
	return kept;
}

/**
 * The stays and appointments Checkout may put on a bill: this bill's own ones and, for someone with their
 * own list, those of today and any of a customer they reach; for everyone else all but those of a customer
 * being erased.
 */
type Sources = { bookings: Map<Id<'bookings'>, Doc<'bookings'>>; appointments: Map<Id<'appointments'>, Doc<'appointments'>> };
export async function openSources(ctx: QueryCtx, staff: Staff, order: Doc<'orders'> | null, found: Sources): Promise<Sources> {
	if (!hasOwnList(staff)) {
		const erasing = erasingReader(ctx);
		const kept: Sources = { bookings: new Map(), appointments: new Map() };
		for (const [id, row] of found.bookings) if (id === order?.bookingId || id === order?.tripBookingId || !await erasing(row.customerId)) kept.bookings.set(id, row);
		for (const [id, row] of found.appointments) {
			const stay = row.bookingId && row.bookingId !== order?.bookingId ? await ctx.db.get(row.bookingId) : null;
			if (id === order?.appointmentId || !await erasing(row.attendeeId) && !await erasing(stay?.customerId)) kept.appointments.set(id, row);
		}
		return kept;
	}
	const reach = reachReader(ctx, staff);
	const bookings: Sources['bookings'] = new Map(), appointments: Sources['appointments'] = new Map();
	for (const [id, row] of found.bookings) if (id === order?.bookingId || id === order?.tripBookingId || await reach.visit(row)) bookings.set(id, row);
	for (const [id, row] of found.appointments) {
		// A visit booked for a stay comes with it; one that names a customer doesn't come with a stay anyone could have typed.
		const stay = row.bookingId && bookings.get(row.bookingId);
		if (id === order?.appointmentId || stay && (!row.attendeeId || !onlyTyped(stay) || await reach.customer(row.attendeeId)) || await reach.visit(row)) appointments.set(id, row);
	}
	return { bookings, appointments };
}

/**
 * openSources for the one stay or appointment a bill is about to be opened for, linked to or approved
 * for. The stored row decides, never what the browser sent beside it; one answer for "gone" and "not yours".
 */
export async function requireSource(ctx: QueryCtx, staff: Staff, order: Doc<'orders'> | null, source: OrderSource) {
	if (!hasOwnList(staff)) return;
	const bookings: Sources['bookings'] = new Map(), appointments: Sources['appointments'] = new Map();
	if ('bookingId' in source) {
		const row = await ctx.db.get(source.bookingId);
		if (row) bookings.set(row._id, row);
	} else {
		const row = await ctx.db.get(source.appointmentId);
		const stay = row?.bookingId ? await ctx.db.get(row.bookingId) : null;
		if (row) appointments.set(row._id, row);
		if (stay) bookings.set(stay._id, stay);
	}
	const open = await openSources(ctx, staff, order, { bookings, appointments });
	if (!('bookingId' in source ? open.bookings.size : open.appointments.size)) refuse('customer_unavailable', ASK);
}

/**
 * The kept profiles with a visit today, by name; none for someone who doesn't work at the resort branch.
 * `complete` is false when the day holds more than one read goes through: a search by name still finds
 * everyone (todayPage), and lists say so.
 */
export async function todayCustomers(ctx: QueryCtx, staff: Staff): Promise<{ customers: Doc<'customers'>[]; complete: boolean }> {
	if (!await worksAtResort(ctx, staff)) return { customers: [], complete: true };
	const now = Date.now(), day = resortDayRange(now);
	const earliest = addDays(day.date, -MAX_STAY_NIGHTS), evening = now - LATE_VISIT_MS;
	const [late, appointments, ...stays] = await Promise.all([
		// Until noon, also visits of last evening that are still in service (they end after they start).
		evening < day.start ? ctx.db.query('appointments').withIndex('by_status_and_end', q => q.eq('status', 'in_service').gt('end', evening)).take(TODAY_APPOINTMENTS + 1) : [],
		ctx.db.query('appointments').withIndex('by_start', q => q.gte('start', day.start).lt('start', day.end)).take(TODAY_APPOINTMENTS + 1),
		...STAY_STATUSES.map(status => ctx.db.query('bookings')
			.withIndex('by_status_checkIn', q => q.eq('status', status).gte('checkIn', earliest).lte('checkIn', day.date)).order('desc').take(TODAY_STAYS + 1)),
	]);
	const ids = new Set([
		...[...late, ...appointments].filter(row => appointmentToday(row, day, now)).map(row => row.attendeeId),
		...stays.flat().filter(row => stayOpensCustomer(row, day.date)).map(row => row.customerId),
	].filter(id => id !== undefined));
	for (const id of await erasingProfiles(ctx, [...ids])) ids.delete(id);
	const kept = new Map<Id<'customers'>, Doc<'customers'>>();
	for (const profile of await Promise.all([...ids].map(id => keptProfile(ctx, id)))) if (profile) kept.set(profile._id, profile);
	return {
		customers: [...kept.values()].sort((a, b) => a.name.localeCompare(b.name)),
		complete: late.length <= TODAY_APPOINTMENTS && appointments.length <= TODAY_APPOINTMENTS && stays.every(rows => rows.length <= TODAY_STAYS),
	};
}
