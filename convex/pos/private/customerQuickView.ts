import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { maskContact } from '../../shared/phone';
import { tierValidator } from '../../shared/customerValue';
import { tagColorValidator } from '../../shared/customerTags';
import { lastUsableAt } from '../../shared/commerce/validity';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import type { CustomerLens } from '../../shared/customerLens';
import { ReadBudgetExceeded } from '../../lib/readBudget';
import { valueSummary } from './customerValue';
import { valueRow } from './customerValueQueue';
import { rowTags, tagReader } from './customerTagModel';
import { readUnpaid } from './openBills';
import { canReadCheckoutOrder } from './checkoutAccess';
import { creditUsable } from './customerCredit';
import { coversBranch, spendableCredit } from './creditSpend';
import { grantUsable } from './benefitUse';
import { budgetedReads, mergedProfiles } from './customerReads';

/**
 * Checkout's quick view (Customers redesign PR 6): the front-desk part of a customer, and nothing more.
 * Every field the browser may receive is in `quickViewValidator`; the endpoint declares it as its
 * `returns:`, so a field added here without being allowed fails, and customers.quickView.test.ts walks
 * the response for each role. Money is only what open bills still owe (priced live, never order.due)
 * and the credit and sessions the viewer's till could use. No spend, notes, consent, chats or history.
 */

/** Rows a list shows; more marks the view partial. */
const QUICK_ROWS = 5;
/** Credit accounts read to find the branches the customer holds credit at. */
const CREDIT_ACCOUNTS_READ = 20;
/** Live package grants read per profile of the merge chain. */
const GRANTS_READ = 50;
const OPEN_VISIT = ['booked', 'arrived', 'in_service'] as const;

const billState = v.union(v.literal('due'), v.literal('paying'), v.literal('checkPayment'), v.literal('awaitingApproval'), v.literal('couponReview'), v.literal('reviewRows'), v.literal('unchecked'));

/** shared/phone maskContact's result. */
const maskedContact = v.union(
	v.object({ kind: v.literal('phone'), last4: v.string() }), v.object({ kind: v.literal('email'), masked: v.string() }),
	v.object({ kind: v.literal('phoneOnFile') }), v.object({ kind: v.literal('none') }),
);

const activeView = v.object({
	status: v.literal('active'),
	_id: v.id('customers'),
	name: v.string(),
	/** The earned tier only (no score, margin, VIP or spend); null before it is first worked out. */
	tier: v.union(tierValidator, v.null()),
	/** Masked contact, as the directory and a cashier's phone-ending search show it. */
	contact: maskedContact,
	/** Full contact for the lens's quickContact only (every role but cashiers, as Checkout search). */
	phone: v.optional(v.string()),
	email: v.optional(v.string()),
	tags: v.union(v.null(), v.array(v.object({ _id: v.id('customerTags'), name: v.string(), color: tagColorValidator }))),
	/** Current and upcoming stays: villa, dates and status. */
	stays: v.union(v.null(), v.array(v.object({
		villa: v.string(), checkIn: v.string(), checkOut: v.string(),
		status: v.union(v.literal('pending'), v.literal('confirmed'), v.literal('completed')), checkedIn: v.boolean(),
	}))),
	/** Today's and upcoming visits still to happen: service, start and status. */
	visits: v.union(v.null(), v.array(v.object({
		service: v.string(), start: v.number(), status: v.union(...OPEN_VISIT.map(status => v.literal(status))),
	}))),
	/** Open bills this till may open, with what is due when Checkout can price them (null while blocked). */
	bills: v.union(v.null(), v.array(v.object({ _id: v.id('orders'), title: v.string(), due: v.union(v.number(), v.null()), currency: v.string(), state: billState }))),
	balances: v.union(v.null(), v.object({
		/** Credit usable at each of the viewer's branches, as the Credit tender shows it; null when credit is off for them. */
		credit: v.union(v.null(), v.array(v.object({ branch: v.string(), available: v.number() }))),
		/** A profile merge is moving records: credit waits until it finishes, as at payment. */
		creditMerging: v.boolean(),
		/** Package sessions usable now at the viewer's branches. */
		packages: v.array(v.object({ name: v.string(), branch: v.string(), sessions: v.number(), validThrough: v.number() })),
	})),
	/** A list was cut at QUICK_ROWS or a read cap: there may be more. */
	partial: v.boolean(),
});

export const quickViewValidator = v.union(
	v.null(),
	/** Merged: only the name, and the kept profile when this viewer could open it from Checkout search. */
	v.object({ status: v.literal('merged'), name: v.string(), keptId: v.union(v.id('customers'), v.null()) }),
	/** Archived: can't be linked to a sale, so nothing beyond the name. */
	v.object({ status: v.literal('archived'), name: v.string() }),
	activeView,
);
type QuickView = Infer<typeof quickViewValidator>;
type Active = Infer<typeof activeView>;

/** The kept profile of a merged one, when it is a live customer (Checkout search finds only those). */
async function keptProfile(ctx: QueryCtx, customer: Doc<'customers'>) {
	const kept = customer.mergedInto ? await ctx.db.get(customer.mergedInto) : null;
	return kept && !kept.mergedInto && !kept.archivedAt ? kept._id : null;
}

async function currentStays(ctx: QueryCtx, customerId: Id<'customers'>, today: string, cut: () => void) {
	const [earlier, upcoming] = await Promise.all([
		ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId).lte('checkIn', today)).order('desc').take(QUICK_ROWS + 1),
		ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId).gt('checkIn', today)).order('asc').take(QUICK_ROWS + 1),
	]);
	if (upcoming.length > QUICK_ROWS) cut();
	// In house or arriving today: started, not yet over, not checked out. The latest few check-ins hold any current stay.
	const current = earlier.filter(booking => booking.checkOut >= today).reverse();
	const open = [...current, ...upcoming].filter(booking => booking.status !== 'cancelled' && booking.stayStatus !== 'checked_out');
	if (open.length > QUICK_ROWS) cut();
	const shown = open.slice(0, QUICK_ROWS);
	const villas = new Map<Id<'properties'>, Promise<string>>();
	const villa = (id: Id<'properties'>) => {
		if (!villas.has(id)) villas.set(id, ctx.db.get(id).then(property => property?.name ?? 'Villa'));
		return villas.get(id)!;
	};
	return await Promise.all(shown.map(async booking => ({
		villa: await villa(booking.propertyId), checkIn: booking.checkIn, checkOut: booking.checkOut,
		status: booking.status as Exclude<Doc<'bookings'>['status'], 'cancelled'>, checkedIn: booking.stayStatus === 'checked_in',
	})));
}

async function openVisits(ctx: QueryCtx, owners: readonly Id<'customers'>[], from: number, cut: () => void) {
	const found: Doc<'appointments'>[] = [];
	for (const attendeeId of owners) for (const status of OPEN_VISIT) {
		const rows = await ctx.db.query('appointments').withIndex('by_attendeeId_and_status_and_end', q => q.eq('attendeeId', attendeeId).eq('status', status).gte('end', from)).take(QUICK_ROWS + 1);
		if (rows.length > QUICK_ROWS) cut();
		found.push(...rows.slice(0, QUICK_ROWS));
	}
	found.sort((a, b) => a.start - b.start);
	if (found.length > QUICK_ROWS) cut();
	return found.slice(0, QUICK_ROWS).map(visit => ({ service: visit.serviceNameSnapshot, start: visit.start, status: visit.status as (typeof OPEN_VISIT)[number] }));
}

async function branchName(ctx: QueryCtx, names: Map<Id<'branches'>, Promise<string>>, id: Id<'branches'>) {
	if (!names.has(id)) names.set(id, ctx.db.get(id).then(branch => branch?.name ?? 'Branch'));
	return await names.get(id)!;
}

/**
 * What the viewer's till could take from the customer: credit at each branch they work at (amount
 * only, Checkout's own spend rule), and package sessions usable now at those branches. Packages of
 * profiles merged into this one count, as on the profile's Balances.
 */
async function usableBalances(ctx: QueryCtx, customer: Doc<'customers'>, owners: readonly Id<'customers'>[], staff: StaffActor, now: number, cut: () => void) {
	const names = new Map<Id<'branches'>, Promise<string>>();
	const merging = await Promise.all([
		ctx.db.query('customerMergeJobs').withIndex('by_sourceId', q => q.eq('sourceId', customer._id)).take(1),
		ctx.db.query('customerMergeJobs').withIndex('by_destinationId_and_status', q => q.eq('destinationId', customer._id).eq('status', 'running')).take(1),
	]).then(([asSource, asKept]) => asSource.some(job => job.status === 'running') || asKept.length > 0);
	let credit: { branch: string; available: number }[] | null = null;
	if (await creditUsable(ctx, staff)) {
		credit = [];
		if (!merging) {
			const accounts = await ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', customer._id).eq('source.kind', 'credit')).take(CREDIT_ACCOUNTS_READ + 1);
			if (accounts.length > CREDIT_ACCOUNTS_READ) cut();
			const branches = [...new Set(accounts.slice(0, CREDIT_ACCOUNTS_READ).map(account => account.branchId))].filter(id => coversBranch(staff, id));
			for (const branchId of branches) {
				const branch = await ctx.db.get(branchId);
				if (!branch || branch.state !== 'active') continue;
				const { available } = await spendableCredit(ctx, customer._id, branchId);
				if (available > 0) credit.push({ branch: branch.name, available });
			}
		}
	}
	const packages: { name: string; branch: string; sessions: number; validThrough: number }[] = [];
	const versions = new Map<Id<'packageVersions'>, Promise<string>>();
	for (const ownerId of owners) {
		const grants = await ctx.db.query('sessionGrants').withIndex('by_ownerId_and_expiresAt', q => q.eq('ownerId', ownerId).gt('expiresAt', now)).take(GRANTS_READ + 1);
		if (grants.length > GRANTS_READ) cut();
		for (const grant of grants.slice(0, GRANTS_READ)) {
			const sessions = grant.paidUnits + grant.goodwillUnits;
			if (!grantUsable(grant, now) || sessions <= 0 || !coversBranch(staff, grant.branchId)) continue;
			if (!versions.has(grant.packageVersionId)) versions.set(grant.packageVersionId, ctx.db.get(grant.packageVersionId).then(version => version?.name ?? 'Package'));
			packages.push({ name: await versions.get(grant.packageVersionId)!, branch: await branchName(ctx, names, grant.branchId), sessions, validThrough: lastUsableAt(grant.expiresAt) });
		}
	}
	packages.sort((a, b) => a.validThrough - b.validThrough);
	if (packages.length > QUICK_ROWS * 2) cut();
	return { credit, creditMerging: merging && credit !== null, packages: packages.slice(0, QUICK_ROWS * 2) };
}

const DAY = 86_400_000;

/**
 * The resort date the quick view reads for: the caller's, held within one day of the server's resort
 * date at `now` (a till's clock may be off by a little, never by more), so a tampered date can't
 * reach past stays, visits or bills.
 */
export function quickViewDate(asked: string, now: number) {
	const earliest = resortTodayIso(now - DAY);
	const latest = resortTodayIso(now + DAY);
	return asked < earliest ? earliest : asked > latest ? latest : asked;
}

/**
 * The quick view of `customer` for `staff`, each section only when its lens flag is on. `today`: the
 * resort date (quickViewDate); `now`: the server time packages must be usable at.
 */
export async function readQuickView(ctx: QueryCtx, customer: Doc<'customers'>, staff: StaffActor, lens: CustomerLens, today: string, now: number): Promise<QuickView> {
	if (customer.mergedInto) return { status: 'merged', name: customer.name, keptId: await keptProfile(ctx, customer) };
	if (customer.archivedAt) return { status: 'archived', name: customer.name };
	let partial = false;
	const cut = () => { partial = true; };
	const midnight = resortMidnight(today);
	// Visits and package grants keep a merged profile's id, so they follow the merge chain (within the read budget).
	const aliases: Doc<'customers'>[] = [];
	if (lens.quickStays || lens.quickBalances) {
		try {
			await mergedProfiles(ctx, customer._id, budgetedReads(ctx, cut), aliases);
		} catch (error) {
			if (!(error instanceof ReadBudgetExceeded)) throw error;
			cut();
		}
	}
	const owners = [customer._id, ...aliases.map(alias => alias._id)];
	const row = await valueRow(ctx, customer._id);
	const summary = row ? valueSummary(row, today) : null;
	const view: Active = {
		status: 'active', _id: customer._id, name: customer.name,
		tier: summary?.counted ? summary.tier : null,
		contact: maskContact(customer.phone, customer.email),
		...(lens.quickContact ? { phone: customer.phone, email: customer.email } : {}),
		tags: lens.tagsView ? await rowTags(ctx, customer._id, tagReader(ctx)) : null,
		stays: lens.quickStays ? await currentStays(ctx, customer._id, today, cut) : null,
		visits: lens.quickStays ? await openVisits(ctx, owners, midnight, cut) : null,
		bills: null,
		balances: lens.quickBalances ? await usableBalances(ctx, customer, owners, staff, now, cut) : null,
		partial: false,
	};
	if (lens.quickDue) {
		const { bills, more } = await readUnpaid(ctx, customer._id, staff, today, order => canReadCheckoutOrder(staff, order));
		if (more) cut();
		view.bills = bills.slice(0, QUICK_ROWS * 2).map(bill => ({
			_id: bill._id, title: bill.title, currency: bill.currency, state: bill.state,
			due: bill.state === 'due' || bill.state === 'paying' ? bill.due : null,
		}));
		if (bills.length > QUICK_ROWS * 2) cut();
	}
	// Optional contact fields leave the object when absent, so the response never carries an undefined key.
	if (view.phone === undefined) delete view.phone;
	if (view.email === undefined) delete view.email;
	return { ...view, partial };
}
