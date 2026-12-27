import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalAction, internalMutation } from '../_generated/server';
import { maintenancePaused } from '../lib/maintenance';
import { claimStaffSend, finishStaffSend, type SendOutcome } from './private/staff/send';
import { pushLine } from './private/staff/linePush';
import { sendStaffEmail } from '../messaging/model';
import { loadSettings } from '../settings/model';

/** Sends staff messages, and guests' LINE messages. No argument, result or log here holds a name, a number or a message. */
const args = { sendId: v.id('staffSends'), attempt: v.number() };
const outcome = v.union(v.object({ state: v.literal('sent') }), v.object({ state: v.literal('failed'), code: v.string() }), v.object({ state: v.literal('retry') }));

export const claim = internalMutation({ args, handler: async (ctx, { sendId, attempt }) => await claimStaffSend(ctx, sendId, attempt) });

export const finish = internalMutation({
	args: { ...args, outcome },
	returns: v.null(),
	handler: async (ctx, { sendId, attempt, outcome }) => {
		await finishStaffSend(ctx, sendId, attempt, outcome);
		return null;
	},
});

/** The attempt never reported back: try again under the same key. */
export const recover = internalMutation({
	args,
	returns: v.null(),
	handler: async (ctx, { sendId, attempt }) => {
		await finishStaffSend(ctx, sendId, attempt, { state: 'retry' });
		return null;
	},
});

export const run = internalAction({
	args,
	returns: v.null(),
	handler: async (ctx, { sendId, attempt }) => {
		if (maintenancePaused()) return null;
		const claimed = await ctx.runMutation(internal.notifications.staffSend.claim, { sendId, attempt });
		if (!claimed) return null;
		const { send, message, audience } = claimed;
		let result: SendOutcome;
		if (send.app === 'line') {
			// A guest's messages may use the month's last free ones. So may a guest who needs help, who can't wait
			// for next month; staff's everyday news goes by email instead.
			// The first attempt decides: a later one may only be asking about a push LINE already has.
			result = await pushLine(send, { everyday: audience === 'staff' && message !== 'help' && send.attempts === 1 });
		} else {
			let refused = false;
			const delivered = await sendStaffEmail(await loadSettings(ctx), { to: send.to, subject: send.subject ?? '', html: send.html ?? '' }, 'staff notification email', `staff-notification/${send.retryKey}`, () => { refused = true; });
			result = delivered === 'sent' ? { state: 'sent' } : delivered === 'skipped' ? { state: 'failed', code: 'not_set_up' } : refused ? { state: 'failed', code: 'refused' } : { state: 'retry' };
		}
		await ctx.runMutation(internal.notifications.staffSend.finish, { sendId, attempt: send.attempts, outcome: result });
		return null;
	},
});
