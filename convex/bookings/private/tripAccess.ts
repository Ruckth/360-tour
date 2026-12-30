import type { Doc, Id } from '../../_generated/dataModel';
import { customerIdSet } from '../../pos/model';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { randomSecret, SECRET_SHAPE, sha256 } from '../../shared/displayTokens';
import { canonicalPhone } from '../../shared/phone';
import { DAY_MS, resortMidnight } from '../../shared/time';
import { normalizeEmail } from '../../shared/validation';
import { flags } from '../../lib/env';
import { getGuestPolicy } from '../../settings/model';

/**
 * My trip secret links (shop plan W2a-1, contract C): random secrets stored only as hashes, one stay and
 * one scope each. This is the only place that issues or reads them. The old per-booking `accessToken`
 * (pay and success pages) is a different capability: it never opens a trip, and a trip link never opens
 * the pay page.
 */
export type TripLinkScope = Doc<'tripLinkGrants'>['scope'];

/** The full trip view stays open until the end of this many resort days after the check-out date. */
export const TRIP_VIEW_DAYS = 30;
/** Receipts stay open until the end of this many resort days after the check-out date. */
export const TRIP_RECEIPT_DAYS = 365;

/**
 * Earlier links of a stay keep opening while its email and phone are the same: a guest taps whichever
 * message they find. This many of a stay and scope are live at most; a newer one closes the oldest.
 */
export const MAX_LIVE_LINKS = 12;
/** Rows read, newest first, to find the live ones: withdrawn links leave no row, so this covers them all. */
const LIVE_SCAN = MAX_LIVE_LINKS + 4;

/**
 * The `guestTripView` switch (server-side, off unless `GUEST_TRIP_VIEW_ENABLED=true`). Off stops new links;
 * links already issued keep working until they expire, as the rollback plan asks (or close them at once
 * with the internal `bookings/trip:revokeTripLinks`).
 *
 * ENABLEMENT GATE (W13a-1 handed it to W2a): `/trip/<secret>` is the first page whose path carries a live
 * secret, so every host request log sees it. Do not set the switch until the host's request logs and every
 * log drain drop or redact `/trip/*` paths, verified on the real deployment, or until the link moves to a
 * fragment that the page exchanges by POST. Until then it stays off everywhere but tests.
 *
 * The same switch turns on "Find my trip" (W2a-2), which also needs `TRIP_RECOVERY_HASH_SECRET` and email
 * set up. Before setting it, also turn off click and open tracking for the Resend sending domain (otherwise
 * Resend rewrites the secret link through its tracking redirect).
 */
export function tripLinksEnabled(): boolean {
	return flags.guestTripView();
}

/** Purpose-labelled, so the hash of a trip secret can never match one stored for another kind of token. */
export function tripTokenHash(token: string): Promise<string> {
	return sha256(`my-trip-link:v1:${token}`);
}

/** Who the stay belongs to now: its email, phone and customer, salted per link so that two links never show they went to the same person. */
const contactMark = (tokenHash: string, { guestEmail, guestPhone, customerId }: Doc<'bookings'>) =>
	sha256(`my-trip-contact:v1:${JSON.stringify([tokenHash, normalizeEmail(guestEmail ?? ''), canonicalPhone(guestPhone) ?? guestPhone.trim(), customerId ?? null])}`);

/**
 * Whether this link was made for exactly the contact its stay has now; a customer profile since merged into the
 * stay's is the same person. False when that can't be shown.
 */
export async function isForContact(ctx: Pick<QueryCtx, 'db'>, grant: Pick<Doc<'tripLinkGrants'>, 'tokenHash' | 'sentTo'>, stay: Doc<'bookings'>): Promise<boolean> {
	if (grant.sentTo === undefined) return false;
	if (grant.sentTo === await contactMark(grant.tokenHash, stay)) return true;
	// The same email and phone from before the stay had a profile, or one that was merged into it since.
	for (const customerId of [undefined, ...stay.customerId ? await customerIdSet(ctx, stay.customerId) : []]) {
		if (grant.sentTo === await contactMark(grant.tokenHash, { ...stay, customerId })) return true;
	}
	return false;
}

/** When the stay's trip view, then its receipts, close: the end of the resort day N days after check-out. */
export function tripWindows(booking: Pick<Doc<'bookings'>, 'checkOut'>) {
	const checkOutDay = resortMidnight(booking.checkOut);
	return {
		viewUntil: checkOutDay + (TRIP_VIEW_DAYS + 1) * DAY_MS,
		receiptsUntil: checkOutDay + (TRIP_RECEIPT_DAYS + 1) * DAY_MS,
	};
}

export type TripAccess = {
	booking: Doc<'bookings'>;
	/** `trip`: the whole page. `receipts`: a receipt grant, or a trip grant past its view window. */
	access: 'trip' | 'receipts';
	/** A trip grant whose view window has closed (receipts only for that reason, not by its scope). */
	viewClosed: boolean;
	viewUntil: number;
	receiptsUntil: number;
	/** The link itself: who it was made for and when. */
	grant: Doc<'tripLinkGrants'>;
};

/**
 * The stay a secret opens, and how much of it. Null for every link that does not work (malformed,
 * unknown, replaced, revoked, expired, or its stay gone): the caller answers all of them the same way.
 * The windows follow the stay as it is now, so an edit that moves check-out earlier closes the link
 * sooner; the grant's own `expiresAt` caps them, so a later move never stretches a link past it.
 */
export async function readTripLink(ctx: QueryCtx, token: string, now: number): Promise<TripAccess | null> {
	const shaped = SECRET_SHAPE.test(token);
	// A malformed secret is hashed too, so every refusal does the same work.
	const tokenHash = await tripTokenHash(shaped ? token : '');
	if (!shaped) return null;
	const grant = await ctx.db.query('tripLinkGrants').withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash)).first();
	if (!grant || grant.revokedAt !== undefined || now >= grant.expiresAt) return null;
	const booking = await ctx.db.get(grant.bookingId);
	if (!booking) return null;
	// A link made for another email or phone than the stay has now may be in somebody else's hands.
	if (grant.sentTo !== undefined && !await isForContact(ctx, grant, booking)) return null;
	const windows = tripWindows(booking);
	const viewUntil = Math.min(windows.viewUntil, grant.expiresAt);
	const receiptsUntil = Math.min(windows.receiptsUntil, grant.expiresAt);
	if (now >= receiptsUntil) return null;
	const viewClosed = grant.scope === 'trip_view' && now >= viewUntil;
	const access = grant.scope === 'trip_view' && !viewClosed ? 'trip' : 'receipts';
	return { booking, access, viewClosed, viewUntil, receiptsUntil, grant };
}

export type IssuedTripLink = { token: string; grantId: Id<'tripLinkGrants'>; version: number; expiresAt: number };

/**
 * A new secret for one stay and scope; the stay's earlier ones for the same email and phone stay live, but for
 * the oldest past the limit.
 * The secret is returned once, for the caller to put in the link it sends; only its hash is kept. Null while
 * the `guestTripView` switch is off, for a missing stay, or once its receipts have closed. Callers decide who
 * may receive it: only the booking's own stored contact, never an address typed by a visitor.
 */
export async function issueTripLink(
	ctx: MutationCtx,
	input: { bookingId: Id<'bookings'>; scope: TripLinkScope; actor: string },
	now = Date.now(),
): Promise<IssuedTripLink | null> {
	if (!tripLinksEnabled()) return null;
	const booking = await ctx.db.get(input.bookingId);
	if (!booking) return null;
	const { receiptsUntil } = tripWindows(booking);
	if (now >= receiptsUntil) return null;
	const recent = await stayGrants(ctx, booking._id, input.scope).take(LIVE_SCAN);
	const token = randomSecret();
	const version = (recent[0]?.version ?? 0) + 1, tokenHash = await tripTokenHash(token);
	const grantId = await ctx.db.insert('tripLinkGrants', {
		tokenHash,
		sentTo: await contactMark(tokenHash, booking),
		bookingId: booking._id,
		scope: input.scope,
		version,
		issuedAt: now,
		issuedBy: input.actor,
		expiresAt: receiptsUntil,
	});
	const live = [];
	for (const grant of recent.filter((item) => item.revokedAt === undefined)) {
		// The contact changed since it was made: it never opens again, also should the old one come back. An old link that
		// doesn't say whom it was for closes at a new one, as it always did.
		if (!await isForContact(ctx, grant, booking)) await ctx.db.patch(grant._id, { revokedAt: now, revokedReason: grant.sentTo === undefined ? 'replaced' : 'revoked' });
		else live.push(grant);
	}
	for (const oldest of live.slice(MAX_LIVE_LINKS - 1)) await ctx.db.patch(oldest._id, { revokedAt: now, revokedReason: 'replaced', replacedBy: grantId });
	return { token, grantId, version, expiresAt: receiptsUntil };
}

/** Whether the link that has just reached the guest still opens: false when it was withdrawn or closed meanwhile. */
export async function tripLinkStands(ctx: Pick<QueryCtx, 'db'>, grantId: Id<'tripLinkGrants'>): Promise<boolean> {
	const grant = await ctx.db.get(grantId);
	return grant !== null && grant.revokedAt === undefined;
}

/**
 * A link that was never delivered: deleted, so it opens nothing. A link it had closed to stay within the limit
 * opens again, unless the stay is cancelled or over, and only for the contact the stay has now.
 */
export async function withdrawTripLink(ctx: MutationCtx, grantId: Id<'tripLinkGrants'>, now = Date.now()): Promise<void> {
	const grant = await ctx.db.get(grantId);
	if (!grant) return;
	await ctx.db.delete(grantId);
	const closed = (await stayGrants(ctx, grant.bookingId, grant.scope, grant.version).take(LIVE_SCAN)).filter((older) => older.replacedBy === grantId);
	const stay = closed.length ? await ctx.db.get(grant.bookingId) : null;
	const live = grant.revokedAt === undefined && stay !== null && stay.status !== 'cancelled' && now < tripWindows(stay).receiptsUntil;
	for (const older of closed) await ctx.db.patch(older._id, live && await isForContact(ctx, older, stay) ? { revokedAt: undefined, revokedReason: undefined, replacedBy: undefined } : { replacedBy: grant.replacedBy });
}

/** One stay's grants of one scope, newest first; with `belowVersion`, only those older than it. */
function stayGrants(ctx: Pick<QueryCtx, 'db'>, bookingId: Id<'bookings'>, scope: TripLinkScope, belowVersion?: number) {
	return ctx.db
		.query('tripLinkGrants')
		.withIndex('by_bookingId_and_scope_and_version', (q) => {
			const stay = q.eq('bookingId', bookingId).eq('scope', scope);
			return belowVersion === undefined ? stay : stay.lt('version', belowVersion);
		})
		.order('desc');
}

/** Closes the live links of one stay and scope, in the caller's transaction. Returns how many it closed. */
export async function closeStayLinks(ctx: MutationCtx, bookingId: Id<'bookings'>, scope: TripLinkScope, now: number): Promise<number> {
	// An expired one opens nothing and keeps its record as it is.
	const live = (await stayGrants(ctx, bookingId, scope).take(LIVE_SCAN)).filter((grant) => grant.revokedAt === undefined && grant.expiresAt > now);
	for (const grant of live) await ctx.db.patch(grant._id, { revokedAt: now, revokedReason: 'revoked' });
	return live.length;
}

/**
 * A stay's check-in and check-out times and its calendar identity. My trip and the booking success page
 * both use it, so their calendar files carry the same UID and times and a newer download replaces the older.
 */
export async function stayCalendar(ctx: QueryCtx, booking: Doc<'bookings'>) {
	const policy = booking.policySnapshot ?? await getGuestPolicy(ctx);
	return {
		checkInLocal: policy.checkInLocal,
		checkOutLocal: policy.checkOutLocal,
		calendarId: (await sha256(`my-trip-calendar:v1:${booking._id}`)).slice(0, 32),
		calendarSequence: booking.revision ?? 0,
	};
}
