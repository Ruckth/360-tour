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
 * Only the newest grant of a stay and scope is live, plus at most one recovery link in flight (an unsent
 * one is deleted, not revoked), so the last few rows cover every one to replace.
 */
const REPLACE_SCAN = 5;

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
	for (const customerId of stay.customerId ? await customerIdSet(ctx, stay.customerId) : []) {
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
 * A new secret for one stay and scope. By default it replaces that stay's previous one in the same
 * transaction (the old link then gets the same "no longer works" answer as any wrong link). With
 * `replace: false` the older link keeps working until `confirmTripLink` retires it, or the new one is
 * withdrawn: recovery uses this, so a send that never goes out leaves the guest's link alone. The secret
 * is returned once, for the caller to put in the link it sends; only its hash is kept. Null while the
 * `guestTripView` switch is off, for a missing stay, or once its receipts have closed. Callers decide who
 * may receive it: only the booking's own stored contact, never an address typed by a visitor.
 */
export async function issueTripLink(
	ctx: MutationCtx,
	input: { bookingId: Id<'bookings'>; scope: TripLinkScope; actor: string; replace?: boolean },
	now = Date.now(),
): Promise<IssuedTripLink | null> {
	if (!tripLinksEnabled()) return null;
	const booking = await ctx.db.get(input.bookingId);
	if (!booking) return null;
	const { receiptsUntil } = tripWindows(booking);
	if (now >= receiptsUntil) return null;
	const latestVersion = input.replace === false
		? ((await stayGrants(ctx, booking._id, input.scope).first())?.version ?? 0)
		: (await closeStayLinks(ctx, booking._id, input.scope, 'replaced', now)).latestVersion;
	const token = randomSecret();
	const version = latestVersion + 1, tokenHash = await tripTokenHash(token);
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
	return { token, grantId, version, expiresAt: receiptsUntil };
}

/**
 * The link from `issueTripLink(..., { replace: false })` has reached the guest: the stay's older links
 * of that scope stop working now. False, closing nothing, when that grant is gone or a newer issue has
 * already replaced it. A withdrawn grant leaves no row, so the stay's live links are always among the
 * newest few below it.
 */
export async function confirmTripLink(ctx: MutationCtx, grantId: Id<'tripLinkGrants'>, now = Date.now()): Promise<boolean> {
	const grant = await ctx.db.get(grantId);
	if (!grant || grant.revokedAt !== undefined) return false;
	await closeStayLinks(ctx, grant.bookingId, grant.scope, 'replaced', now, grant);
	return true;
}

/**
 * A link that was never delivered: deleted, so it opens nothing and the stay's older link stays live. When it
 * seemed delivered at first (its email came back later), the older link it had closed opens again, unless
 * another link took over, somebody closed it, or the stay is cancelled or over. Only for the contact the stay has
 * now: an older link may have gone to a wrong address, or to the guest who had the stay before.
 */
export async function withdrawTripLink(ctx: MutationCtx, grantId: Id<'tripLinkGrants'>, now = Date.now()): Promise<void> {
	const grant = await ctx.db.get(grantId);
	if (!grant) return;
	await ctx.db.delete(grantId);
	const closed = (await stayGrants(ctx, grant.bookingId, grant.scope, grant.version).take(REPLACE_SCAN)).filter((older) => older.replacedBy === grantId);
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

/**
 * Closes the live links of one stay and scope (only the newest few can be live), in the caller's
 * transaction; with `newer`, only those older than that grant. Returns how many it closed and the
 * newest version seen, so a replacement numbers after it.
 */
export async function closeStayLinks(
	ctx: MutationCtx,
	bookingId: Id<'bookings'>,
	scope: TripLinkScope,
	reason: NonNullable<Doc<'tripLinkGrants'>['revokedReason']>,
	now: number,
	newer?: Pick<Doc<'tripLinkGrants'>, '_id' | 'version'>,
): Promise<{ closed: number; latestVersion: number }> {
	const recent = await stayGrants(ctx, bookingId, scope, newer?.version).take(REPLACE_SCAN);
	let closed = 0;
	for (const grant of recent) {
		if (grant.revokedAt !== undefined) continue;
		await ctx.db.patch(grant._id, { revokedAt: now, revokedReason: reason, ...(newer ? { replacedBy: newer._id } : {}) });
		closed += 1;
	}
	return { closed, latestVersion: recent[0]?.version ?? 0 };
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
