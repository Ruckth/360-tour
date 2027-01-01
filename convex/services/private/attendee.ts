import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { canCustomer, requireListed, worksAtResort, type StaffAccess } from '../../auth/model';
import { requireReach, requireVisitReach } from '../../pos/model';
import { refuse } from '../../shared/refuse';
import { afterRelink, relinkState, toldRule } from '../../visits/model';
import { loadAppointment } from './administration';
import { linkAppointmentCustomer } from './appointmentCommands';

/** Not in services/model: it asks the visit page, which asks services. */

/** A signed-in member of staff in an `adminMutation`. */
export type StaffCtx = MutationCtx & { operationsAccess: StaffAccess; admin: { email: string } };

/** Refuses anyone who may not say who a visit is for: this visit, and this customer. */
async function requireLinking(ctx: StaffCtx, appointmentId: Id<'appointments'>, customerId: Id<'customers'> | null) {
	if (!ctx.operationsAccess.capabilities.checkout || !await worksAtResort(ctx, ctx.operationsAccess)) refuse('not_authorized', 'Not authorized');
	// Their own list: linking takes `book`, and only a visit and a customer they may already open.
	requireListed(ctx.operationsAccess, 'book');
	await requireVisitReach(ctx, ctx.operationsAccess, await loadAppointment(ctx, appointmentId));
	if (customerId) await requireReach(ctx, ctx.operationsAccess, customerId);
}

/** The new person's doctor's rule, as this staff member may hear it. Asks and records nothing before the visit began. */
export const ruleToldFor = async (ctx: StaffCtx, appointmentId: Id<'appointments'>, before: Awaited<ReturnType<typeof relinkState>>) =>
	toldRule(await afterRelink(ctx, appointmentId, before, ctx.admin.email), canCustomer(ctx.operationsAccess, 'care'));

/** Links the actual attendee of one visit, with the rights that takes, and answers their doctor's rule. */
export async function setAttendee(ctx: StaffCtx, args: { appointmentId: Id<'appointments'>; expectedRevision: number; customerId: Id<'customers'> | null; reason: string }) {
	await requireLinking(ctx, args.appointmentId, args.customerId);
	const appointment: Doc<'appointments'> | null = await ctx.db.get(args.appointmentId);
	// The same person again changes nothing and says nothing.
	const changes = appointment?.attendeeId !== (args.customerId ?? undefined);
	const before = await relinkState(ctx, appointment);
	await linkAppointmentCustomer(ctx, args, ctx.admin.email);
	return changes ? await ruleToldFor(ctx, args.appointmentId, before) : null;
}
