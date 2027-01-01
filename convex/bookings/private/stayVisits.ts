import { v, type Infer } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { assertFresh, cancelAppointmentRecord } from '../../services/model';
import { refuse } from '../../shared/refuse';
import { visitStays } from '../../shared/stayCancel';
import { MAX_STAY_APPOINTMENTS } from './stayAppointments';

const VISIT_STAYS = { over: 'was cancelled already', done: 'is already done', session: 'was paid with a package session', paid: 'was paid' } as const;

/** Spa visits of a stay that go with it, as staff saw them. */
export const visitsInput = v.array(v.object({ appointmentId: v.id('appointments'), expectedRevision: v.number() }));
export type Visits = Infer<typeof visitsInput>;

export function assertVisitsOnce(visits: Visits) {
	if (visits.length > MAX_STAY_APPOINTMENTS || new Set(visits.map(visit => visit.appointmentId)).size !== visits.length) refuse('refused', 'Choose each spa visit once.');
}

/** The spa visits staff ticked with their stay can all be cancelled with it, or it is refused. */
export async function checkStayVisits(ctx: MutationCtx, booking: Doc<'bookings'>, visits: Visits) {
	assertVisitsOnce(visits);
	const found: Doc<'appointments'>[] = [];
	for (const { appointmentId, expectedRevision } of visits) {
		const visit = await ctx.db.get(appointmentId);
		if (visit?.bookingId !== booking._id) refuse('refused', 'That spa visit belongs to another stay.');
		assertFresh(visit, expectedRevision);
		const stays = visitStays(visit);
		if (stays) refuse('refused', `${visit.serviceNameSnapshot ?? 'A spa visit'} ${VISIT_STAYS[stays]}. Untick it, then save again.`);
		found.push(visit);
	}
	return found;
}

/** Cancels the spa visits staff ticked with their stay, all or none. `tellGuest` false: staff said not to tell the guest of the stay either. */
export async function cancelStayVisits(ctx: MutationCtx, booking: Doc<'bookings'>, visits: Visits, input: { actor: string; reason?: string; tellGuest?: boolean }) {
	for (const visit of await checkStayVisits(ctx, booking, visits)) await cancelAppointmentRecord(ctx, visit, input);
}
