import { assertTimeOffRange } from '../../shared/timeOff';
import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { createTimeOff, required } from '../private/administration';
import { addedTimeOff, bookedInside } from '../private/timeOffSaves';
import { keepSave, savedBefore } from '../private/together';
import { refuse } from '../../shared/refuse';

/**
 * Adds the same time off for one or more staff, also over bookings: nobody new can be booked then, and those
 * already there (`conflicts`) keep their time until they are given to others (private/cover). With `key` it is saved
 * once however often it is sent, and undoTogether takes it back.
 */
export const addTimeOff = adminMutation({
	args: { key: v.optional(v.string()), staffId: v.optional(v.id('staff')), staffIds: v.optional(v.array(v.id('staff'))), start: v.number(), end: v.number(), label: v.string() },
	handler: async (ctx, { key, ...args }) => {
		const actor = ctx.admin.email;
		const staffIds = [...new Set([...(args.staffId ? [args.staffId] : []), ...(args.staffIds ?? [])])];
		if (!staffIds.length) refuse('refused', 'Choose at least one staff member');
		if (staffIds.length > 200) refuse('refused', 'Choose at most 200 staff members');
		const known = key === undefined ? null : await savedBefore(ctx, key, actor, args);
		if (known?.before) return await addedTimeOff(ctx, known.before.timeOff ?? []);
		assertTimeOffRange(args.start, args.end);
		const now = { start: args.start, end: args.end, label: required(args.label, 'Label') };
		const people = await Promise.all(staffIds.map((id) => ctx.db.get(id)));
		const added = [], left = [];
		for (const person of people) {
			if (!person) refuse('not_found', 'Staff member not found');
			// A page from before `key` can't show who needs cover, so there whoever is booked is still left out, and named. One release.
			if (!known && (await bookedInside(ctx, person._id, now)).length) left.push({ staffId: person._id, now });
			else added.push({ staffId: person._id, timeOffId: await createTimeOff(ctx, actor, person, now), now });
		}
		if (known) await keepSave(ctx, known.save, [], { timeOff: added });
		return await addedTimeOff(ctx, [...added, ...left]);
	}
});
