import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { restoreCouponBooking } from '../../marketing/model';
import { holdStayNews, takeBackStayNews } from '../../notifications/model';
import { openOrderCharging } from '../../pos/model';
import { cancelPeople, keepSave, loadSave as loadVisitSave, undoSave as undoVisitSave } from '../../services/model';
import { attemptKey, bookingRevision, type BookingPatch } from '../../shared/bookingMoney';
import { stayDates } from '../../shared/dates';
import { sha256 } from '../../shared/displayTokens';
import { refuse } from '../../shared/refuse';
import { keepsNights } from '../../shared/stayHold';
import { resortTodayIso } from '../../shared/time';
import { blockBookingDates, releaseBookingDates } from './availabilityWrites';
import { assertStayFree } from './bookingWrites';
import { holdGuestEmails, takeBackGuestEmails } from './deliveryJobs';
import { restoreGuestLink } from './guestLinks';
import { moveStayingGuests } from './guestRegister';
import { writeBooking } from './money';
import { readStayAppointments } from './stayAppointments';
import { assertBookingEditable, deleteBookingRecord, recordsBlocker } from './stays';
import { checkStayVisits, type Visits } from './stayVisits';

/**
 * What the hotel calendar saved in one go, and the way back right after. A save with a key keeps a `staySaves` row, and
 * its messages wait until the time for Undo is over, so what is taken back was never told. Undo gives back what was
 * there, or refuses: the server decides, never the screen.
 */

/** Undo is for right after. The messages of the save wait exactly as long. */
export const STAY_UNDO_MS = 5 * 60_000;
const UNDO_LATE = 'Too late to undo. Open the stay and change it there.';
const UNDO_CHANGED = 'Can’t undo: this stay was changed since. Open it to see what is there now.';
const UNDO_TOLD = 'Can’t undo: the guest was already told. Change the stay, and they hear of that too.';
const KEY_USED = 'This was saved already with other details. Look at the calendar, then start again.';

type Save = Doc<'staySaves'>;
export type StaySave = Pick<Save, 'key' | 'actor' | 'fingerprint'>;

/** The key of one press, and whether that press was saved already: asked again after a lost answer it saves nothing twice. */
export async function stayPress(ctx: MutationCtx, key: string | undefined, actor: string, args: object): Promise<{ save: StaySave | null; done: Save | null }> {
	if (key === undefined) return { save: null, done: null };
	const save = { key: attemptKey(key), actor, fingerprint: await sha256(JSON.stringify(args)) };
	const done = await ctx.db.query('staySaves').withIndex('by_key', q => q.eq('key', save.key)).unique();
	if (done && (done.actor !== actor || done.fingerprint !== save.fingerprint)) refuse('refused', KEY_USED);
	return { save, done };
}

/** Nights another site's calendar closes here though the stay has them: such a clash was there before, so Undo may go back to it. */
export async function feedNights(ctx: MutationCtx, { propertyId, checkIn, checkOut }: Pick<Doc<'bookings'>, 'propertyId' | 'checkIn' | 'checkOut'>) {
	const nights = new Set<string>();
	for (const date of stayDates(checkIn, checkOut)) {
		for await (const row of ctx.db.query('availability').withIndex('by_property_date', q => q.eq('propertyId', propertyId).eq('date', date))) {
			if (row.icalSourceId !== undefined && row.bookingId === undefined && row.status !== 'available') nights.add(date);
		}
	}
	return [...nights];
}

/** Keeps the save for a retry and for Undo, with the stay as it is now: call it last. What earlier saves would tell waits for it. */
export async function keepStaySave(ctx: MutationCtx, save: StaySave, bookingId: Id<'bookings'>, kind: Save['kind'], more: Pick<Save, 'nightPrices' | 'feedNights' | 'extras' | 'visits' | 'movedFrom'> = {}) {
	const booking = (await ctx.db.get(bookingId))!, savedAt = Date.now();
	await holdStayNews(ctx, bookingId, savedAt + STAY_UNDO_MS);
	await holdGuestEmails(ctx, bookingId, savedAt + STAY_UNDO_MS);
	const change = kind === 'new' ? null : await ctx.db.query('recordChanges')
		.withIndex('by_entityType_and_entityId_and_kind', q => q.eq('entityType', 'booking').eq('entityId', bookingId).eq('kind', kind === 'changed' ? 'edited' : 'cancelled')).order('desc').first();
	const guests = more.movedFrom ? await registerRows(ctx, booking) : undefined;
	await ctx.db.insert('staySaves', { ...save, savedAt, bookingId, kind, revision: bookingRevision(booking), ...(change ? { changeId: change._id } : {}), ...(guests ? { guests } : {}), ...more });
}

const registerRows = async (ctx: MutationCtx, booking: Pick<Doc<'bookings'>, '_id' | 'propertyId'>) =>
	(await ctx.db.query('stayingGuests').withIndex('by_bookingId_and_propertyId', q => q.eq('bookingId', booking._id).eq('propertyId', booking.propertyId)).take(200))
		.filter(row => row.status !== 'removed').map(row => ({ guestId: row._id, revision: row.revision }));

/** Cancels the visits of a stay so that Undo of the stay's save brings them back too. */
export async function cancelVisitsForUndo(ctx: MutationCtx, save: StaySave, booking: Doc<'bookings'>, visits: Visits, input: { reason?: string; told: boolean }) {
	await checkStayVisits(ctx, booking, visits);
	const { rows, more } = await cancelPeople(ctx, visits, { actor: save.actor, ...input });
	await keepSave(ctx, { ...save, key: visitsKey(save.key) }, rows, more);
}
const visitsKey = (key: string) => `${key}:visits`;

/** A cancelled stay leaves its unpaid bill, and only the till can put it on one again: then there is no exact way back. */
export const onOpenBill = async (ctx: MutationCtx, bookingId: Id<'bookings'>) => await openOrderCharging(ctx, { bookingId }) !== null;

/** What the last save changed, as it was before, field by field. */
async function fieldsBefore(ctx: MutationCtx, { changeId, nightPrices }: Save): Promise<BookingPatch> {
	const change = changeId ? await ctx.db.get(changeId) : null;
	if (!change?.before || typeof change.before !== 'object') refuse('refused', UNDO_CHANGED);
	return { ...Object.fromEntries(Object.entries(change.before as Record<string, unknown>).map(([field, value]) => [field, value ?? undefined])), nightPrices };
}

/** Its old nights again, as they were held. Refused when something newer stands there. */
async function takeNightsBack(ctx: MutationCtx, booking: Doc<'bookings'>, back: Doc<'bookings'>, known: readonly string[]) {
	const still = booking.propertyId === back.propertyId && keepsNights(booking) ? stayDates(booking.checkIn, booking.checkOut) : [];
	await releaseBookingDates(ctx, booking);
	try {
		if (keepsNights(back)) await blockBookingDates(ctx, back, booking._id, new Set([...known, ...still]));
		else await assertStayFree(ctx, back.propertyId, back.checkIn, back.checkOut, booking._id);
	} catch {
		refuse('refused', 'Can’t undo: its old nights were taken since. Open the stay to see what is there now.');
	}
}

async function undoNew(ctx: MutationCtx, save: Save, booking: Doc<'bookings'>) {
	const visits = await readStayAppointments(ctx, booking._id);
	if (booking.stayStatus || booking.activeTransferCheckId || visits.length || (booking.amountPaid ?? 0) > 0) refuse('refused', UNDO_CHANGED);
	if (save.extras && !await ctx.runMutation(internal.pos.stayExtraRows.takeBack, { ...save.extras, bookingId: booking._id, actor: save.actor })) refuse('refused', UNDO_CHANGED);
	const kept = await recordsBlocker(ctx, booking);
	if (kept) refuse('refused', `Can’t undo: ${kept}`);
	// Everything a confirmed stay counts for (coupon, value, points) lets go of it first.
	const gone = booking.status === 'pending' ? booking : await writeBooking(ctx, booking, { status: 'cancelled' }, { actor: save.actor, kind: 'cancelled', reason: 'Undone right after booking' });
	await deleteBookingRecord(ctx, gone, save.actor);
}

async function undoChange(ctx: MutationCtx, save: Save, booking: Doc<'bookings'>, staff: StaffActor) {
	assertBookingEditable(booking);
	const before = await fieldsBefore(ctx, save), back = { ...booking, ...before } as Doc<'bookings'>;
	for (const visit of await readStayAppointments(ctx, booking._id)) {
		const day = resortTodayIso(visit.start);
		if (visit.status !== 'cancelled' && (day < back.checkIn || day > back.checkOut) && day >= booking.checkIn && day <= booking.checkOut) refuse('refused', 'Can’t undo: a massage was booked for this stay on its new days.');
	}
	if (save.movedFrom) {
		const now = await registerRows(ctx, booking);
		if (JSON.stringify(now) !== JSON.stringify(save.guests)) refuse('refused', 'Can’t undo: the guest register of this stay was changed since.');
	}
	await takeNightsBack(ctx, booking, back, save.feedNights ?? []);
	if (before.promotion) await restoreCouponBooking(ctx, booking, before.promotion);
	await writeBooking(ctx, booking, {
		...before,
		// As every change of a stay does: a pay link opened since asks for the price as it is now.
		stripeCheckoutSessionId: undefined, stripeCheckoutUrl: undefined, stripeCheckoutExpiresAt: undefined, stripeCheckoutAmount: undefined, checkoutRequest: undefined,
	}, { actor: save.actor, kind: 'edited', reason: 'Undo' });
	if (save.movedFrom) await moveStayingGuests(ctx, booking, save.movedFrom, staff, true);
}

async function undoCancel(ctx: MutationCtx, save: Save, booking: Doc<'bookings'>) {
	const before = await fieldsBefore(ctx, save), back = { ...booking, ...before } as Doc<'bookings'>;
	await takeNightsBack(ctx, booking, back, save.feedNights ?? []);
	if (booking.promotion) await restoreCouponBooking(ctx, booking, booking.promotion);
	const reopened = await writeBooking(ctx, booking, {
		...before, nightPrices: booking.nightPrices,
		cancelledAt: undefined, cancelledBy: undefined, cancelReason: undefined, noShow: undefined, cancellationException: undefined, cancellationEmailQueuedAt: undefined,
	}, { actor: save.actor, kind: 'reopened', reason: 'Undo' });
	await restoreGuestLink(ctx, reopened, booking.customerLinkChangeId, save.savedAt, save.actor);
}

/** Takes a save back, once, all of it or nothing. Asked again it answers the same. `offBill`: massages that could not go back on the unpaid bill they were on. */
export async function undoStaySave(ctx: MutationCtx, key: string, actor: string, staff: StaffActor): Promise<{ offBill: string[] }> {
	const save = await ctx.db.query('staySaves').withIndex('by_key', q => q.eq('key', attemptKey(key))).unique();
	if (!save || save.actor !== actor) refuse('refused', UNDO_LATE);
	if (save.undoneAt !== undefined) return { offBill: save.offBill ?? [] };
	const booking = await ctx.db.get(save.bookingId);
	if (!booking || bookingRevision(booking) !== save.revision) refuse('refused', UNDO_CHANGED);
	if (Date.now() - save.savedAt >= STAY_UNDO_MS) refuse('refused', UNDO_LATE);
	if (!await takeBackStayNews(ctx, booking._id, save.savedAt) || !await takeBackGuestEmails(ctx, booking._id, save.savedAt)) refuse('refused', UNDO_TOLD);
	if (save.kind === 'new') await undoNew(ctx, save, booking);
	else if (save.kind === 'changed') await undoChange(ctx, save, booking, staff);
	else await undoCancel(ctx, save, booking);
	const offBill: string[] = [];
	if (save.visits) {
		const { rows } = await undoVisitSave(ctx, await loadVisitSave(ctx, visitsKey(save.key), actor));
		for (const row of rows) if (row.offBill) offBill.push((await ctx.db.get(row.appointmentId))?.serviceNameSnapshot ?? 'A massage');
	}
	await ctx.db.patch(save._id, { undoneAt: Date.now(), offBill });
	return { offBill };
}
