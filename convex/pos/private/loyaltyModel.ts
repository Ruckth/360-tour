// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readCommerceSettings } from '../../commerce/model';
import { pointsExpireOn } from '../../shared/commerce/settings';
import { pointsFor, type LoyaltyRule, type PointsEntryKind } from '../../shared/loyalty';
import { stayMoney } from '../../shared/stayMoney';
import { stayState } from '../../shared/customerValue';
import { recordAt } from '../../settings/model';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import { keptCustomer } from './guestIdentity';
import { matchesStayIdentity } from './guestSession';
import { readProgram } from './loyaltyQueue';

/**
 * The points ledger (shared/loyalty for the rules). Every change is an entry in `pointsEntries` and
 * the account row is updated in the same transaction, so a balance always equals its entries.
 *
 * Earning is reconciled per finished stay or service (its `sourceKey`) against `pointsHoldings`, one
 * row per customer the source has given points to: `total` given (net of reversals, including points
 * that later ended) and `live` (still in the balance). A re-check works out what the source should
 * hold for whom and writes only the difference:
 * - a refund, cancellation or a source that stops qualifying takes back only that source's own live
 *   points, never other earnings; points that already ended stay ended;
 * - a re-link, a merge or an archive moves the live points to the new owner, and points that ended
 *   under the old owner count as given, so they are never awarded again;
 * - the rule, programme revision and earning date are the source's first earning, so a rate change
 *   or switching the programme off and on never re-prices or drops past earnings.
 * When the whole balance ends, the account's `epoch` moves on: every holding from before holds
 * nothing live, without touching each one.
 */

export type Program = Doc<'loyaltyProgram'>;
type Dates = { now: number; today: string; expiryMonths: number };

export { readProgram };

export async function pointsAccount(ctx: QueryCtx, customerId: Id<'customers'>) {
	return ctx.db.query('pointsAccounts').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();
}

type EntryInput = {
	customerId: Id<'customers'>; kind: PointsEntryKind; points: number; label: string; at: number; today: string;
	/** Earnings only: the resort date the points count as earned on (the source's first earning). */
	earnedOn?: string;
	sourceKey?: string; bookingId?: Id<'bookings'>; appointmentId?: Id<'appointments'>;
	basis?: { amount: number; rule: LoyaltyRule; programRevision: number };
};

/**
 * Writes one entry and its account change and returns the account's epoch after it. `points` is
 * signed (earned positive; reversed, expired and redeemed negative). An earning moves the balance's
 * end date out from its earning date (never back), with the commerce `pointsExpiryMonths` term; an
 * expiry starts a new epoch.
 */
export async function writeEntry(ctx: MutationCtx, input: EntryInput, expiryMonths: number) {
	const account = await pointsAccount(ctx, input.customerId);
	const epoch = account?.epoch ?? 0;
	if (!Number.isSafeInteger(input.points) || input.points === 0) return epoch;
	const base = account ?? { balance: 0, earned: 0, reversed: 0, expired: 0, redeemed: 0, lastEarnedOn: null, expiresOn: null };
	const balance = base.balance + input.points;
	if (balance < 0) throw new Error('Points balance cannot go below zero');
	const earning = input.kind === 'earned';
	const earnedOn = input.earnedOn ?? input.today;
	const lastEarnedOn = earning && (!base.lastEarnedOn || earnedOn > base.lastEarnedOn) ? earnedOn : base.lastEarnedOn;
	const totals = {
		earned: base.earned + (earning ? input.points : 0),
		reversed: base.reversed + (input.kind === 'reversed' ? -input.points : 0),
		expired: base.expired + (input.kind === 'expired' ? -input.points : 0),
		redeemed: base.redeemed + (input.kind === 'redeemed' ? -input.points : 0),
	};
	const expiresOn = balance === 0 ? null : earning || !base.expiresOn ? pointsExpireOn(lastEarnedOn ?? input.today, { pointsExpiryMonths: expiryMonths }) : base.expiresOn;
	const nextEpoch = input.kind === 'expired' ? epoch + 1 : epoch;
	const fields = { balance, ...totals, lastEarnedOn, expiresOn, epoch: nextEpoch, updatedAt: input.at };
	if (account) await ctx.db.patch(account._id, fields);
	else await ctx.db.insert('pointsAccounts', { customerId: input.customerId, ...fields });
	await ctx.db.insert('pointsEntries', {
		customerId: input.customerId, kind: input.kind, points: input.points, label: input.label, at: input.at, businessDate: input.today,
		sourceKey: input.sourceKey, bookingId: input.bookingId, appointmentId: input.appointmentId, basis: input.basis,
	});
	return nextEpoch;
}

/**
 * What one finished stay or service should hold. `finished`: completed, not cancelled or refunded.
 * `completedAt` selects the historical programme rule for the first award. `customerId` null
 * means no owner (unlinked, archived or a broken merge chain).
 */
export type SourceTarget = {
	sourceKey: string; label: string; customerId: Id<'customers'> | null; amount: number; currency: string; finished: boolean; completedAt: number | null;
	bookingId?: Id<'bookings'>; appointmentId?: Id<'appointments'>;
};

/** Customers one source has ever given points to: a re-link or merge adds one. More is refused loudly, not guessed. */
const SOURCE_HOLDERS = 100;

/** Points of a holding still in its customer's balance: none once the balance has ended since. */
function liveOf(holding: Doc<'pointsHoldings'>, account: Doc<'pointsAccounts'> | null) {
	if (!account || (account.epoch ?? 0) !== holding.epoch) return 0;
	return Math.max(0, Math.min(holding.live, account.balance));
}

type Basis = { rule: LoyaltyRule; programRevision: number; earnedOn: string };

async function basisAt(ctx: QueryCtx, program: Program, completedAt: number | null): Promise<Basis | null> {
	if (completedAt === null || !Number.isFinite(completedAt)) return null;
	const change = await recordAt(ctx, 'loyaltyProgram', 'default', completedAt);
	if (change) {
		const revision = change.after as { status: Program['status']; rule: LoyaltyRule; revision: number };
		return revision.status === 'on'
			? { rule: revision.rule, programRevision: revision.revision, earnedOn: resortTodayIso(completedAt) }
			: null;
	}
	if (program.status !== 'on' || completedAt < program.updatedAt) return null;
	return { rule: program.rule, programRevision: program.revision, earnedOn: resortTodayIso(completedAt) };
}

/**
 * Reconciles one source. The first award uses the rule in effect at completion, even if scheduled
 * after a rate change or suspension. Existing holdings keep their original basis for corrections.
 */
export async function reconcileSource(ctx: MutationCtx, program: Program, target: SourceTarget, dates: Dates) {
	const holdings = await ctx.db.query('pointsHoldings').withIndex('by_sourceKey_and_customerId', q => q.eq('sourceKey', target.sourceKey)).take(SOURCE_HOLDERS + 1);
	if (holdings.length > SOURCE_HOLDERS) {
		console.error(`Points not reconciled: ${target.sourceKey} has more than ${SOURCE_HOLDERS} holders`);
		return null;
	}
	const first = holdings[0];
	const qualifiedOwner = target.finished ? target.customerId : null;
	const basis = first
		? { rule: first.rule, programRevision: first.programRevision, earnedOn: first.earnedOn }
		: qualifiedOwner ? await basisAt(ctx, program, target.completedAt) : null;
	if (!basis) return 0;
	const qualifies = qualifiedOwner !== null;
	const want = qualifies ? pointsFor(target.amount, target.currency, basis.rule) : 0;
	if (!first && want === 0) {
		// Earned nothing (yet): still pin the rule and window it finished under, for a later payment correction.
		await ctx.db.insert('pointsHoldings', { sourceKey: target.sourceKey, customerId: target.customerId!, total: 0, live: 0, epoch: 0, ...basis, updatedAt: dates.now });
		return 0;
	}
	// An overdue holding must expire before an ownership change can transfer it or a refund
	// can convert it into a reversal. The hourly expiry pass may not have run yet.
	const accounts = new Map<Id<'customers'>, Doc<'pointsAccounts'> | null>();
	for (const id of new Set([...holdings.map(holding => holding.customerId), ...(target.customerId ? [target.customerId] : [])])) {
		const account = await pointsAccount(ctx, id);
		accounts.set(id, account && !await expireAccount(ctx, account, dates) ? account : null);
	}

	const entry = { label: target.label, at: dates.now, today: dates.today, sourceKey: target.sourceKey, bookingId: target.bookingId, appointmentId: target.appointmentId };
	let written = 0;
	const save = async (customerId: Id<'customers'>, holding: Doc<'pointsHoldings'> | undefined, change: { total: number; live: number; epoch: number }) => {
		if (holding) await ctx.db.patch(holding._id, { ...change, updatedAt: dates.now });
		else await ctx.db.insert('pointsHoldings', { sourceKey: target.sourceKey, customerId, ...change, ...basis, updatedAt: dates.now });
	};

	// Everyone but the owner gives back what is still live; whatever ended under them stays given.
	let endedElsewhere = 0;
	let own: Doc<'pointsHoldings'> | undefined;
	for (const holding of holdings) {
		if (holding.customerId === target.customerId) {
			own = holding;
			continue;
		}
		const live = liveOf(holding, accounts.get(holding.customerId) ?? null);
		const take = Math.min(live, Math.max(0, holding.total));
		if (take > 0) {
			const epoch = await writeEntry(ctx, { ...entry, customerId: holding.customerId, kind: 'reversed', points: -take }, dates.expiryMonths);
			await save(holding.customerId, holding, { total: holding.total - take, live: live - take, epoch });
			written++;
		}
		endedElsewhere += Math.max(0, holding.total - take);
	}
	if (!target.customerId) return written;

	// The owner holds `want` less what ended elsewhere: never more, and never by taking other earnings.
	const ownLive = own ? liveOf(own, accounts.get(target.customerId) ?? null) : 0;
	const ownTotal = own?.total ?? 0;
	const given = ownTotal + endedElsewhere;
	if (given > want) {
		const take = Math.min(ownLive, given - want);
		if (take > 0) {
			const epoch = await writeEntry(ctx, { ...entry, customerId: target.customerId, kind: 'reversed', points: -take }, dates.expiryMonths);
			await save(target.customerId, own, { total: ownTotal - take, live: ownLive - take, epoch });
			written++;
		}
	} else if (given < want) {
		const add = want - given;
		const epoch = await writeEntry(ctx, {
			...entry, customerId: target.customerId, kind: 'earned', points: add, earnedOn: basis.earnedOn,
			basis: { amount: target.amount, rule: basis.rule, programRevision: basis.programRevision },
		}, dates.expiryMonths);
		await save(target.customerId, own, { total: ownTotal + add, live: ownLive + add, epoch });
		const account = await pointsAccount(ctx, target.customerId);
		if (account) await expireAccount(ctx, account, dates);
		written++;
	}
	return written;
}

/** How far back the hourly sweep re-checks finished work by date; later changes come through `schedulePointsSource` (loyaltyQueue). */
export const LOOKBACK_DAYS = 30;

/** The kept customer a stay or service belongs to, or null (unlinked, broken or archived). */
async function owner(ctx: QueryCtx, customerId: Id<'customers'> | undefined) {
	if (!customerId) return null;
	const kept = await keptCustomer(ctx, await ctx.db.get(customerId));
	return kept && kept.archivedAt === undefined ? kept._id : null;
}

/** A desk's phone-only customer suggestion does not establish who earned a stay. */
async function stayPointsOwner(ctx: QueryCtx, booking: Doc<'bookings'>) {
	if (!booking.customerId) return null;
	const customer = await keptCustomer(ctx, await ctx.db.get(booking.customerId));
	if (!customer || customer.archivedAt !== undefined) return null;
	if (booking.customerLink?.source === 'staff') return customer._id;
	const binding = await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', customer._id)).unique();
	return matchesStayIdentity(booking, customer.emailNormalized, binding?.stayIdentityName ?? customer.name, binding?.previousEmails, binding?.laterStayNames) ? customer._id : null;
}

/** Earns on net paid THB: cancelled, fully refunded or unfinished stays hold nothing. */
export async function stayTarget(ctx: QueryCtx, booking: Doc<'bookings'>, today: string): Promise<SourceTarget> {
	const property = await ctx.db.get(booking.propertyId);
	const money = stayMoney(booking);
	return {
		sourceKey: `stay:${booking._id}`, label: `Stay · ${property?.name ?? 'Villa'}`, customerId: await stayPointsOwner(ctx, booking),
		amount: Math.max(0, money.net), currency: booking.currency, bookingId: booking._id,
		finished: stayState(booking, today) === 'completed' && booking.status !== 'cancelled' && booking.paymentStatus !== 'refunded',
		completedAt: booking.stayStatus === 'checked_out' && booking.stayStatusTransition?.at !== undefined
			? booking.stayStatusTransition.at : resortMidnight(booking.checkOut),
	};
}

/** Earns on net paid THB for a completed service. */
export async function serviceTarget(ctx: QueryCtx, appointment: Doc<'appointments'>, now: number): Promise<SourceTarget> {
	return {
		sourceKey: `service:${appointment._id}`, label: appointment.serviceNameSnapshot, customerId: await owner(ctx, appointment.attendeeId),
		amount: Math.max(0, appointment.amountPaid - appointment.amountRefunded), currency: appointment.currency, appointmentId: appointment._id, bookingId: appointment.bookingId,
		finished: appointment.status === 'completed' && appointment.end <= now && appointment.paymentStatus !== 'refunded',
		completedAt: appointment.end,
	};
}

/** A holding's source as it is now; a deleted stay or service holds nothing. */
export async function targetForKey(ctx: QueryCtx, sourceKey: string, dates: Dates): Promise<SourceTarget> {
	const [kind, raw] = sourceKey.split(':');
	if (kind === 'stay') {
		const id = ctx.db.normalizeId('bookings', raw ?? '');
		const booking = id ? await ctx.db.get(id) : null;
		if (booking) return stayTarget(ctx, booking, dates.today);
		return { sourceKey, label: 'Stay', customerId: null, amount: 0, currency: 'THB', finished: false, completedAt: null, ...(id ? { bookingId: id } : {}) };
	}
	const id = kind === 'service' ? ctx.db.normalizeId('appointments', raw ?? '') : null;
	const appointment = id ? await ctx.db.get(id) : null;
	if (appointment) return serviceTarget(ctx, appointment, dates.now);
	return { sourceKey, label: 'Service', customerId: null, amount: 0, currency: 'THB', finished: false, completedAt: null, ...(id ? { appointmentId: id } : {}) };
}

export async function sweepDates(ctx: QueryCtx, now = Date.now()): Promise<Dates> {
	const settings = await readCommerceSettings(ctx);
	return { now, today: resortTodayIso(now), expiryMonths: settings.pointsExpiryMonths };
}

/** Ends balances whose last day has passed: one `expired` entry for the whole remaining balance. */
export async function expireAccount(ctx: MutationCtx, account: Doc<'pointsAccounts'>, dates: Dates) {
	if (!account.expiresOn || account.expiresOn >= dates.today) return false;
	if (account.balance <= 0) {
		await ctx.db.patch(account._id, { expiresOn: null, updatedAt: dates.now });
		return false;
	}
	await writeEntry(ctx, { customerId: account.customerId, kind: 'expired', points: -account.balance, label: 'Points ended', at: dates.now, today: dates.today }, dates.expiryMonths);
	return true;
}

/** Sources re-checked per customer step. */
const CUSTOMER_PAGE = 50;
export type CustomerPhase = 'holdings' | 'stays' | 'services';
const CUSTOMER_PHASES: readonly CustomerPhase[] = ['holdings', 'stays', 'services'];

/**
 * One step of a customer re-check: a page of the sources the customer holds points from, then of
 * their stays, then of their completed services. Returns the next step, or null when done. Each
 * source is reconciled to its current owner, so re-running any step is harmless.
 */
export async function reconcileCustomerPage(ctx: MutationCtx, customerId: Id<'customers'>, phase: CustomerPhase, cursor: string | null) {
	const program = await readProgram(ctx);
	if (!program) return null;
	const dates = await sweepDates(ctx);
	const paginationOpts = { numItems: CUSTOMER_PAGE, cursor };
	let page: { isDone: boolean; continueCursor: string };
	if (phase === 'holdings') {
		const rows = await ctx.db.query('pointsHoldings').withIndex('by_customerId', q => q.eq('customerId', customerId)).paginate(paginationOpts);
		for (const holding of rows.page) await reconcileSource(ctx, program, await targetForKey(ctx, holding.sourceKey, dates), dates);
		page = rows;
	} else if (phase === 'stays') {
		const rows = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId)).paginate(paginationOpts);
		for (const booking of rows.page) await reconcileSource(ctx, program, await stayTarget(ctx, booking, dates.today), dates);
		page = rows;
	} else {
		const rows = await ctx.db.query('appointments').withIndex('by_attendeeId_and_status_and_end', q => q.eq('attendeeId', customerId).eq('status', 'completed')).paginate(paginationOpts);
		for (const appointment of rows.page) await reconcileSource(ctx, program, await serviceTarget(ctx, appointment, dates.now), dates);
		page = rows;
	}
	if (!page.isDone) return { phase, cursor: page.continueCursor };
	const following = CUSTOMER_PHASES[CUSTOMER_PHASES.indexOf(phase) + 1];
	return following ? { phase: following, cursor: null } : null;
}
