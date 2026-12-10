import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { getEffectiveSettings } from '../../settings/model';
import { normalizeEmail } from '../../shared/validation';
import { bookingLocale, issueText, latestGuestEmail, needsProviderCheck, queueGuestEmail, resendGuestEmail } from './deliveryJobs';
import { ownerNotificationEmail } from '../../lib/email';

type Recipient = 'guest' | 'owner';
const recipients = ['guest', 'owner'] as const;
/** The outbox job (deliveryJobs.ts) that carries each recipient's confirmation. */
const OUTBOX_KIND = { guest: 'stay_confirmed', owner: 'owner_confirmed' } as const;
type Job = Doc<'guestEmailDeliveries'>;

function hasUntrackedConfirmation(booking: Doc<'bookings'>) {
    return booking.confirmationEmailsQueuedAt !== undefined && !booking.confirmationRecipientsTracked;
}

async function markTracked(ctx: MutationCtx, booking: Doc<'bookings'>) {
    await ctx.db.patch(booking._id, { confirmationEmailsQueuedAt: Date.now(), confirmationRecipientsTracked: true });
}

/** A job in the status words the booking sheet shows; its provider key and attempt guard a stale retry. */
function jobSummary(recipient: Recipient, job: Job) {
    const status = job.state === 'sent' ? 'accepted' as const : job.state === 'sending' ? 'sending' as const
        : job.state === 'failed' ? (needsProviderCheck(job) ? 'review' as const : 'failed' as const) : 'queued' as const;
    return { recipient, status, issue: issueText(job.issue) ?? undefined, generation: job.sendKey, attempt: job.attempts };
}

type DeliverySummary = {
    recipient: Recipient;
    status: ReturnType<typeof jobSummary>['status'] | 'unknown' | 'unsent';
    issue?: string;
    generation?: string;
    attempt?: number;
};

export async function deliverySummaries(ctx: QueryCtx, booking: Doc<'bookings'>) {
    const jobs = await Promise.all(recipients.map(recipient => latestGuestEmail(ctx, booking._id, OUTBOX_KIND[recipient])));
    return jobs.flatMap((job, index): DeliverySummary[] => {
        const recipient = recipients[index];
        if (job) return [jobSummary(recipient, job)];
        if (recipient === 'guest' && !booking.guestEmail) return [];
        return [{ recipient, status: hasUntrackedConfirmation(booking) ? 'unknown' : 'unsent' }];
    });
}

/** The stay's guest address or the owner's notification address, as it is now. */
async function currentAddress(ctx: QueryCtx, booking: Doc<'bookings'>, recipient: Recipient) {
    return (recipient === 'guest' ? booking.guestEmail : ownerNotificationEmail(await getEffectiveSettings(ctx)))?.trim() || undefined;
}

/** Queues one recipient's confirmation in the outbox; each is its own event, so the key is never reused. */
async function queueOutboxConfirmation(ctx: MutationCtx, booking: Doc<'bookings'>, recipient: Recipient, actor?: string) {
    const to = await currentAddress(ctx, booking, recipient);
    if (!to) return false;
    const kind = OUTBOX_KIND[recipient];
    return await queueGuestEmail(ctx, { key: `${kind}:${booking._id}:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`, kind, booking, recipient: to, locale: recipient === 'guest' ? bookingLocale(booking) : 'en' }, actor);
}

/** Confirms a stay to the guest and the owner once per confirmation (again on reopen), through the outbox. */
export async function queueBookingEmails(ctx: MutationCtx, written: Doc<'bookings'>, reopened = false) {
    // Read the stay as this transaction left it: callers confirm it just before, and the outbox checks its status now.
    const booking = (await ctx.db.get(written._id)) ?? written;
    if (hasUntrackedConfirmation(booking) && !reopened) return;
    // Tracked only once a confirmation is on record: a stay whose sends were all skipped stays unsent, never unknown.
    let tracked = false;
    for (const recipient of recipients) {
        if (recipient === 'guest' && !booking.guestEmail) continue;
        if (!reopened && await latestGuestEmail(ctx, booking._id, OUTBOX_KIND[recipient])) {
            tracked = true;
            continue;
        }
        tracked = await queueOutboxConfirmation(ctx, booking, recipient) || tracked;
    }
    if (tracked && (reopened || booking.confirmationEmailsQueuedAt === undefined)) await markTracked(ctx, booking);
}

/**
 * A staff retry of an outbox confirmation. A job only ever goes
 * to its own address; when staff corrected the booking's address since, a named retry confirms to the new
 * one as a new, recorded job.
 */
async function retryJob(ctx: MutationCtx, booking: Doc<'bookings'>, recipient: Recipient, job: Job, actor: string,
    args: { recipient?: Recipient; expectedGeneration?: string; expectedAttempt?: number; providerChecked?: boolean }) {
    if (args.recipient && (job.sendKey !== args.expectedGeneration || job.attempts !== args.expectedAttempt)) return false;
    const address = await currentAddress(ctx, booking, recipient);
    if (address && normalizeEmail(address) !== normalizeEmail(job.recipient)) return args.recipient ? await queueOutboxConfirmation(ctx, booking, recipient, actor) : false;
    if (!args.recipient && (job.state === 'sent' || needsProviderCheck(job))) return false;
    return await resendGuestEmail(ctx, job, actor, args.providerChecked === true) === null;
}

export async function retryConfirmation(ctx: MutationCtx, booking: Doc<'bookings'>, actor: string, args: {
    recipient?: Recipient; expectedGeneration?: string; expectedAttempt?: number; providerChecked?: boolean;
}) {
    let queued = false;
    for (const recipient of args.recipient ? [args.recipient] : recipients) {
        if (recipient === 'guest' && !booking.guestEmail) continue;
        const job = await latestGuestEmail(ctx, booking._id, OUTBOX_KIND[recipient]);
        if (job) {
            queued = await retryJob(ctx, booking, recipient, job, actor, args) || queued;
            continue;
        }
        // A recipient without a job may already have received a confirmation queued before tracking began.
        if (hasUntrackedConfirmation(booking) && !(args.recipient && args.providerChecked)) continue;
        queued = await queueOutboxConfirmation(ctx, booking, recipient, actor) || queued;
    }
    if (queued && booking.confirmationEmailsQueuedAt === undefined) await markTracked(ctx, booking);
}
