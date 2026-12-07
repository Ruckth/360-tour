import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { randomSecret, sha256 } from '../../shared/displayTokens';
import { DAY_MS, resortMidnight } from '../../shared/time';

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

/** `randomSecret()`: 32 random bytes, base64url. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
/** Only the newest grant of a stay and scope is live, so the last few rows cover every one to replace. */
const REPLACE_SCAN = 5;

/**
 * The `guestTripView` switch (server-side, off unless `GUEST_TRIP_VIEW_ENABLED=true`). Off stops new links;
 * links already issued keep working until they expire, as the rollback plan asks.
 */
export function tripLinksEnabled(): boolean {
	return process.env.GUEST_TRIP_VIEW_ENABLED === 'true';
}

/** Purpose-labelled, so the hash of a trip secret can never match one stored for another kind of token. */
export function tripTokenHash(token: string): Promise<string> {
	return sha256(`my-trip-link:v1:${token}`);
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
	viewUntil: number;
	receiptsUntil: number;
};

/**
 * The stay a secret opens, and how much of it. Null for every link that does not work (malformed,
 * unknown, replaced, revoked, expired, or its stay gone): the caller answers all of them the same way.
 * The windows follow the stay as it is now, so an edit that moves check-out earlier closes the link
 * sooner; the grant's own `expiresAt` caps them, so a later move never stretches a link past it.
 */
export async function readTripLink(ctx: QueryCtx, token: string, now: number): Promise<TripAccess | null> {
	const shaped = TOKEN_SHAPE.test(token);
	// A malformed secret is hashed too, so every refusal does the same work.
	const tokenHash = await tripTokenHash(shaped ? token : '');
	if (!shaped) return null;
	const grant = await ctx.db.query('tripLinkGrants').withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash)).first();
	if (!grant || grant.revokedAt !== undefined || now >= grant.expiresAt) return null;
	const booking = await ctx.db.get(grant.bookingId);
	if (!booking) return null;
	const windows = tripWindows(booking);
	const viewUntil = Math.min(windows.viewUntil, grant.expiresAt);
	const receiptsUntil = Math.min(windows.receiptsUntil, grant.expiresAt);
	if (now >= receiptsUntil) return null;
	const access = grant.scope === 'trip_view' && now < viewUntil ? 'trip' : 'receipts';
	return { booking, access, viewUntil, receiptsUntil };
}

export type IssuedTripLink = { token: string; version: number; expiresAt: number };

/**
 * A new secret for one stay and scope, replacing that stay's previous one in the same transaction (the
 * old link then gets the same "no longer works" answer as any wrong link). The secret is returned once,
 * for the caller to put in the link it sends; only its hash is kept. Null while the `guestTripView`
 * switch is off, for a missing stay, or once its receipts have closed. Callers decide who may receive
 * it: only the booking's own stored contact, never an address typed by a visitor.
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
	const previous = await ctx.db
		.query('tripLinkGrants')
		.withIndex('by_bookingId_and_scope_and_version', (q) => q.eq('bookingId', booking._id).eq('scope', input.scope))
		.order('desc')
		.take(REPLACE_SCAN);
	for (const grant of previous) {
		if (grant.revokedAt === undefined) await ctx.db.patch(grant._id, { revokedAt: now, revokedReason: 'replaced' });
	}
	const token = randomSecret();
	const version = (previous[0]?.version ?? 0) + 1;
	await ctx.db.insert('tripLinkGrants', {
		tokenHash: await tripTokenHash(token),
		bookingId: booking._id,
		scope: input.scope,
		version,
		issuedAt: now,
		issuedBy: input.actor,
		expiresAt: receiptsUntil,
	});
	return { token, version, expiresAt: receiptsUntil };
}
