import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { assertTimeOffFits, required, timeOffSnapshot } from '../private/administration';
import { refuse } from '../../shared/refuse';
import { assertTimeOffAsSeen, timeOffSeen } from '../private/timeOffSeen';
import { appendRecordHistory } from '../../audit/model';

export const updateTimeOff = adminMutation({
	args: { timeOffId: v.id('staffTimeOff'), start: v.number(), end: v.number(), label: v.string(), expected: timeOffSeen },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const row = await ctx.db.get(args.timeOffId);
		if (!row) refuse('not_found', 'Time off not found');
		assertTimeOffAsSeen(row, args.expected);
		await assertTimeOffFits(ctx, row.staffId, args.start, args.end);
		const after = { start: args.start, end: args.end, label: required(args.label, 'Label') };
		await ctx.db.patch(row._id, after);
		await appendRecordHistory(ctx, { entityType: 'timeOff', entityId: row._id, actor: admin.email, kind: 'updated', effectiveAt: args.start, before: timeOffSnapshot(row), after: { staffId: row.staffId, ...after } });
	}
});
