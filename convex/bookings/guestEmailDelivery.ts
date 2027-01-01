import { ConvexError, v } from 'convex/values';
import { Resend } from 'resend';
import { internal } from '../_generated/api';
import { adminMutation, adminQuery, canAccessResortDesk, internalAction, internalMutation } from '../auth/model';
import {
	emailReturned, finishGuestEmail, issueText, needsProviderCheck, prepareGuestEmail, recoverGuestEmail,
	resendBlocker, resendGuestEmail, sweepGuestEmails, type PreparedGuestEmail,
} from './private/deliveryJobs';
import { seenOnArg } from '../shared/customerToday';
import { reachReader } from '../pos/model';
import { readEnv } from '../lib/env';
import { maintenancePaused } from '../lib/maintenance';

/**
 * The guest email outbox (shop plan W5a-1): the send pipeline for `guestEmailDeliveries`, and the staff
 * list of failed emails with an audited resend. Rows are queued by bookings code (private/deliveryJobs.ts).
 * No endpoint returns a stored message or link.
 */

const attemptArgs = { deliveryId: v.id('guestEmailDeliveries'), attempt: v.number() };

export const prepare = internalMutation({
	args: attemptArgs,
	handler: async (ctx, args): Promise<PreparedGuestEmail | null> => await prepareGuestEmail(ctx, args),
});

export const finish = internalMutation({
	args: { ...attemptArgs, providerId: v.optional(v.string()), issue: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		await finishGuestEmail(ctx, args);
		return null;
	},
});

export const recover = internalMutation({
	args: attemptArgs,
	returns: v.null(),
	handler: async (ctx, args) => {
		await recoverGuestEmail(ctx, args);
		return null;
	},
});

/** The provider's news can be faster than its answer to the send: then we look once more. */
const LOOK_AGAIN_MS = 2 * 60_000;
/** An email the provider took came back, could not be delivered, or was marked as spam. False when it isn't one of ours. */
export const cameBack = internalMutation({
	args: { emailId: v.string(), how: v.union(v.literal('returned'), v.literal('failed'), v.literal('complained')), again: v.optional(v.literal(true)) },
	returns: v.boolean(),
	handler: async (ctx, { emailId, how, again }) => {
		if (maintenancePaused()) throw new Error('Maintenance'); // invariant-only: the provider sends it again
		const known = await emailReturned(ctx, emailId, how);
		if (!known && !again) await ctx.scheduler.runAfter(LOOK_AGAIN_MS, internal.bookings.guestEmailDelivery.cameBack, { emailId, how, again: true });
		return known;
	},
});

function providerIssue(name: unknown) {
	return typeof name === 'string' && /^[a-z_]{1,48}$/.test(name) ? `provider:${name}` : 'provider_error';
}

/** One attempt: the stored email under the job's provider key, so an accepted send is never repeated. */
export const send = internalAction({
	args: attemptArgs,
	returns: v.null(),
	handler: async (ctx, args) => {
		const prepared: PreparedGuestEmail | null = await ctx.runMutation(internal.bookings.guestEmailDelivery.prepare, args);
		if (!prepared) return null;
		let providerId: string | undefined;
		let issue: string | undefined;
		try {
			const { data, error } = await new Resend(readEnv('RESEND_API_KEY')).emails.send(prepared.envelope, { idempotencyKey: prepared.idempotencyKey });
			providerId = data?.id;
			// The SDK reports a broken connection as an error of its own, without a status: that email may have gone out.
			if (!providerId) issue = prepared.kind === 'notification' && error?.statusCode === null ? 'no_response' : providerIssue(error?.name);
		} catch {
			issue = 'no_response';
		}
		await ctx.runMutation(internal.bookings.guestEmailDelivery.finish, { deliveryId: args.deliveryId, attempt: prepared.attempt, providerId, issue });
		return null;
	},
});


/** Restarts steps the scheduler lost; chains while batches are full. WIRE-2 runs it from crons.ts. */
export const sweep = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		if (await sweepGuestEmails(ctx)) await ctx.scheduler.runAfter(0, internal.bookings.guestEmailDelivery.sweep, {});
		return null;
	},
});

const FAILED_LIMIT = 50;

/** Guest and owner emails that ended without going out, newest first, for the bookings desk. */
export const failed = adminQuery({
	right: ['operations', 'bookings'],
	args: seenOnArg,
	handler: async (ctx) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) return [];
		const rows = await ctx.db.query('guestEmailDeliveries').withIndex('by_state_and_nextAt', (q) => q.eq('state', 'failed')).order('desc').take(FAILED_LIMIT);
		const reach = reachReader(ctx, ctx.operationsAccess);
		// A message staff already told the guest about themselves is not offered again.
		const jobs = await Promise.all(rows.map((row) => row.jobId ? ctx.db.get(row.jobId) : null));
		return await Promise.all(rows.filter((_, i) => !jobs[i]?.contacted).map(async (row) => {
			const bookingId = ctx.db.normalizeId('bookings', row.sourceId);
			const booking = bookingId ? await ctx.db.get(bookingId) : null;
			// A message about appointments: the same contact rules, on the appointment.
			const appointmentId = booking ? null : ctx.db.normalizeId('appointments', row.sourceId);
			const subject = booking ?? (appointmentId ? await ctx.db.get(appointmentId) : null);
			const lastResend = [...row.audit].reverse().find((entry) => entry.action === 'resend');
			return {
				id: row._id, kind: row.kind, message: row.message ?? null, sourceId: row.sourceId, bookingId, guestName: subject?.guestName ?? null, checkIn: booking?.checkIn ?? null,
				recipient: await (subject ? reach.guestContact(subject) : reach.billContact(undefined)) ? row.recipient : 'the guest', issue: issueText(row.issue) ?? 'The email did not go out.', attempts: row.attempts, endedAt: row.nextAt,
				// False when a resend would be refused now (booking deleted, cancelled, or its address changed).
				canResend: await resendBlocker(ctx, row) === null,
				needsProviderCheck: needsProviderCheck(row), lastResend: lastResend ? { at: lastResend.at, by: lastResend.by } : null,
			};
		}));
	},
});

/** Staff send an ended email again, only to the address it was queued for; recorded on the job. */
export const resend = adminMutation({
	right: ['operations', 'bookings'],
	args: { id: v.id('guestEmailDeliveries'), providerChecked: v.optional(v.boolean()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) throw new ConvexError('Email unavailable.');
		const row = await ctx.db.get(args.id);
		if (!row) throw new ConvexError('Email not found.');
		const refused = await resendGuestEmail(ctx, row, ctx.admin.email, args.providerChecked === true);
		if (refused) throw new ConvexError(refused);
		return null;
	},
});
