import { v } from 'convex/values';
import { assertTimeOffRange } from '../../shared/timeOff';
import { adminMutation } from '../../auth/model';
import { required, timeOffSnapshot } from '../private/administration';
import { bookedInside, timesOf } from '../private/timeOffSaves';
import { keepSave, savedBefore } from '../private/together';
import { refuse } from '../../shared/refuse';
import { appendRecordHistory } from '../../audit/model';

/** Changes time off, over bookings too, as addTimeOff adds it. `key` as there. */
export const updateTimeOff = adminMutation({
	args: { key: v.optional(v.string()), timeOffId: v.id('staffTimeOff'), start: v.number(), end: v.number(), label: v.string(), expected: v.optional(v.object({ start: v.number(), end: v.number(), label: v.string() })) },
	handler: async (ctx, { key, ...args }) => {
		const admin = ctx.admin, known = key === undefined ? null : await savedBefore(ctx, key, admin.email, args);
		if (known?.before) return;
		const row = await ctx.db.get(args.timeOffId);
		if (!row) refuse('not_found', 'Time off not found');
		if (args.expected && (row.start !== args.expected.start || row.end !== args.expected.end || row.label !== args.expected.label)) refuse('refused', 'This time off changed since you opened it. Review the latest details and try again.');
		assertTimeOffRange(args.start, args.end);
		const after = { start: args.start, end: args.end, label: required(args.label, 'Label') }, was = timesOf(row);
		if (known) await keepSave(ctx, known.save, [], { timeOff: [{ timeOffId: row._id, staffId: row.staffId, was, now: after, inside: await bookedInside(ctx, row.staffId, was) }] });
		await ctx.db.patch(row._id, after);
		await appendRecordHistory(ctx, { entityType: 'timeOff', entityId: row._id, actor: admin.email, kind: 'updated', effectiveAt: args.start, before: timeOffSnapshot(row), after: { staffId: row.staffId, ...after } });
	}
});
