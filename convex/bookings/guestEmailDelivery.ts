import { ConvexError, v } from 'convex/values';
import { Resend } from 'resend';
import { internal } from '../_generated/api';
import { adminMutation, adminQuery, canAccessResortDesk, internalAction, internalMutation } from '../auth/model';
import {
	finishGuestEmail, issueText, needsProviderCheck, prepareGuestEmail, queueLifecycleGuestEmail, recoverGuestEmail,
	resendBlocker, resendGuestEmail, sweepGuestEmails, type PreparedGuestEmail,
} from './private/deliveryJobs';
import { getEffectiveSettings } from '../settings/model';

/**
 * The guest email outbox (shop plan W5a-1): the send pipeline for `guestEmailDeliveries`, and the staff
 * list of failed emails with an audited resend. Rows are queued by bookings code (private/deliveryJobs.ts)
 * while `localizedGuestDelivery` is on. No endpoint returns a stored message or link.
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
			const { data, error } = await new Resend(process.env.RESEND_API_KEY).emails.send(prepared.envelope, { idempotencyKey: prepared.idempotencyKey });
			providerId = data?.id;
			if (!providerId) issue = providerIssue(error?.name);
		} catch {
			issue = 'no_response';
		}
		await ctx.runMutation(internal.bookings.guestEmailDelivery.finish, { deliveryId: args.deliveryId, attempt: prepared.attempt, providerId, issue });
		return null;
	},
});

/** A lifecycle email the direct action was asked to send, queued in the outbox instead (switch on). */
export const queueLifecycle = internalMutation({
	args: { bookingId: v.id('bookings'), kind: v.union(v.literal('cancellation'), v.literal('preArrival'), v.literal('review'), v.literal('updated')) },
	returns: v.boolean(),
	handler: async (ctx, args) => await queueLifecycleGuestEmail(ctx, args.bookingId, args.kind),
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
	args: {},
	handler: async (ctx) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) return [];
		const rows = await ctx.db.query('guestEmailDeliveries').withIndex('by_state_and_nextAt', (q) => q.eq('state', 'failed')).order('desc').take(FAILED_LIMIT);
		const settings = await getEffectiveSettings(ctx);
		return await Promise.all(rows.map(async (row) => {
			const bookingId = ctx.db.normalizeId('bookings', row.sourceId);
			const booking = bookingId ? await ctx.db.get(bookingId) : null;
			const lastResend = [...row.audit].reverse().find((entry) => entry.action === 'resend');
			return {
				id: row._id, kind: row.kind, bookingId, guestName: booking?.guestName ?? null, checkIn: booking?.checkIn ?? null,
				recipient: row.recipient, issue: issueText(row.issue) ?? 'The email did not go out.', attempts: row.attempts, endedAt: row.nextAt,
				// False when a resend would be refused now (booking deleted, cancelled, or its address changed).
				canResend: resendBlocker(row, booking, settings) === null,
				needsProviderCheck: needsProviderCheck(row), lastResend: lastResend ? { at: lastResend.at, by: lastResend.by } : null,
			};
		}));
	},
});

/** Staff send an ended email again, only to the address it was queued for; recorded on the job. */
export const resend = adminMutation({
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
