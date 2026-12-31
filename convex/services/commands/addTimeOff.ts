import { assertTimeOffRange } from '../../shared/timeOff';
import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import { adminMutation } from '../../auth/model';
import { createTimeOff, required } from '../private/administration';
import { bookingsWhileAway } from '../private/cover';
import { refuse } from '../../shared/refuse';

/**
 * Adds the same time off for one or more staff, also over bookings: nobody new can be booked then, and those
 * already there (`conflicts`) keep their time until they are given to others (private/cover).
 */
export const addTimeOff = adminMutation({
	args: { staffId: v.optional(v.id('staff')), staffIds: v.optional(v.array(v.id('staff'))), start: v.number(), end: v.number(), label: v.string() },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const staffIds = [...new Set([...(args.staffId ? [args.staffId] : []), ...(args.staffIds ?? [])])];
		if (!staffIds.length) refuse('refused', 'Choose at least one staff member');
		if (staffIds.length > 200) refuse('refused', 'Choose at most 200 staff members');
		assertTimeOffRange(args.start, args.end);
		const label = required(args.label, 'Label');
		const people = await Promise.all(staffIds.map((id) => ctx.db.get(id)));
		if (people.some((person) => !person)) refuse('not_found', 'Staff member not found');
		const results: Array<{ staffId: Id<'staff'>; name: string; timeOffId: Id<'staffTimeOff'>; conflicts: Array<{ appointmentId: Id<'appointments'>; start: number }> }> = [];
		for (const person of people as Doc<'staff'>[]) {
			const conflicts = (await bookingsWhileAway(ctx, person._id, [args], Date.now())).map(({ _id, start }) => ({ appointmentId: _id, start }));
			const timeOffId = await createTimeOff(ctx, admin.email, person, { start: args.start, end: args.end, label });
			results.push({ staffId: person._id, name: person.name, timeOffId, conflicts });
		}
		return results;
	}
});
