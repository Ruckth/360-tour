import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { refuse } from '../../shared/refuse';

/** The booking one press of Create already made, when it is asked again; the same key with other details is refused. */
export async function createdBefore(ctx: MutationCtx, { key, actor, fingerprint }: { key: string; actor: string; fingerprint: string }): Promise<Id<'bookings'> | null> {
	const previous = await ctx.db.query('bookingCreateAttempts').withIndex('by_key', q => q.eq('key', key)).unique();
	if (!previous) return null;
	if (previous.actor !== actor || previous.fingerprint !== fingerprint) refuse('refused', 'This booking was already created with different details. Open it from the calendar to edit it.');
	if (!(await ctx.db.get(previous.bookingId))) refuse('refused', 'This booking was already created and later removed. Start a new booking if needed.');
	return previous.bookingId;
}

export const rememberCreated = async (ctx: MutationCtx, { key, actor, fingerprint, bookingId }: { key: string; actor: string; fingerprint: string; bookingId: Id<'bookings'> }) => {
	await ctx.db.insert('bookingCreateAttempts', { key, actor, bookingId, fingerprint, recordedAt: Date.now() });
};
