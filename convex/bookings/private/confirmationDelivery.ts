import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { getEffectiveSettings } from '../../settings/model';
import { normalizeEmail } from '../../shared/validation';
import { notifyStaff, notifyStay, staffTold, stayConfirmation } from '../../notifications/model';
import { bookingLocale, issueText, latestGuestEmail, needsProviderCheck, notificationEmail, queueGuestEmail, queueLifecycleGuestEmail, resendGuestEmail } from './deliveryJobs';
import type { StayEvent } from '../../shared/notifications/types';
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

/**
 * What last confirmed the stay to this person: the outbox's own confirmation, or the notifications engine's
 * message with its last email. An address corrected since then is confirmed to by the outbox.
 */
async function latestConfirmation(ctx: QueryCtx, booking: Doc<'bookings'>, recipient: Recipient) {
    const row = await latestGuestEmail(ctx, booking._id, OUTBOX_KIND[recipient]);
    const message = recipient === 'guest' ? await stayConfirmation(ctx, booking._id) : null;
    if (!message || (row && row.createdAt > message.createdAt)) return { row, message: null };
    return { row: await notificationEmail(ctx, message._id, message.tries.map(item => item.app).lastIndexOf('email')), message };
}
/** The engine still has this confirmation in hand: it goes, or waits for staff, without a second one. */
const inHand = (message: Doc<'notificationJobs'>) => message.state === 'due' || message.state === 'trying' || message.state === 'held';

type DeliverySummary = {
    recipient: Recipient;
    status: ReturnType<typeof jobSummary>['status'] | 'unknown' | 'unsent';
    issue?: string;
    generation?: string;
    attempt?: number;
};

export async function deliverySummaries(ctx: QueryCtx, booking: Doc<'bookings'>) {
    const latest = await Promise.all(recipients.map(recipient => latestConfirmation(ctx, booking, recipient)));
    const told = [null, await staffTold(ctx, booking._id)];
    return latest.flatMap(({ row, message }, index): DeliverySummary[] => {
        const recipient = recipients[index];
        // Another app told them, so an email that failed is nothing to send again.
        if (message?.state === 'sent' && row?.state !== 'sent') return [{ recipient, status: 'accepted' }];
        if (row) return [jobSummary(recipient, row)];
        if (message && inHand(message)) return [{ recipient, status: 'queued' }];
        if (recipient === 'guest' && !booking.guestEmail) return [];
        // Staff were told in its place: nothing is missing.
        if (recipient === 'owner' && told[index] === 'sent') return [];
        if (recipient === 'owner' && told[index] === 'coming') return [{ recipient, status: 'queued' }];
        return [{ recipient, status: hasUntrackedConfirmation(booking) ? 'unknown' : 'unsent' }];
    });
}

/** The stay's guest address or the owner's notification address, as it is now. */
async function currentAddress(ctx: QueryCtx, booking: Doc<'bookings'>, recipient: Recipient) {
    return (recipient === 'guest' ? booking.guestEmail : ownerNotificationEmail(await getEffectiveSettings(ctx)))?.trim() || undefined;
}

/** Queues one recipient's confirmation in the outbox; each is its own event, so the key is never reused. */
async function queueOutboxConfirmation(ctx: MutationCtx, booking: Doc<'bookings'>, recipient: Recipient, actor?: string, wait = 0) {
    const to = await currentAddress(ctx, booking, recipient);
    if (!to) return false;
    const kind = OUTBOX_KIND[recipient];
    return await queueGuestEmail(ctx, { key: `${kind}:${booking._id}:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`, kind, booking, recipient: to, locale: recipient === 'guest' ? bookingLocale(booking) : 'en', wait }, actor);
}

/** Confirms a stay to the guest and the owner once per confirmation (again on reopen), through the outbox. `wait`: how long the messages stay unsent, while whoever saved can still take it back. */
export async function queueBookingEmails(ctx: MutationCtx, written: Doc<'bookings'>, reopened = false, wait = 0) {
    // Read the stay as this transaction left it: callers confirm it just before, and the outbox checks its status now.
    const booking = (await ctx.db.get(written._id)) ?? written;
    if (hasUntrackedConfirmation(booking) && !reopened) return;
    // Tracked only once a confirmation is on record: a stay whose sends were all skipped stays unsent, never unknown.
    let tracked = false;
    for (const recipient of recipients) {
        const { row, message } = reopened ? { row: null, message: null } : await latestConfirmation(ctx, booking, recipient);
        const told = row !== null || message !== null;
        // On the guest's own apps when the owner has started that; otherwise by email, as always.
        if (recipient === 'guest' && !told && await notifyStay(ctx, booking._id, 'confirmed', { again: reopened, wait })) {
            tracked = true;
            continue;
        }
        // The people the owner chose for new bookings are told, instead of the owner's email.
        if (recipient === 'owner' && !told && ((!reopened && await staffTold(ctx, booking._id)) || await notifyStaff(ctx, { type: 'stay', bookingId: booking._id, wait }))) {
            tracked = true;
            continue;
        }
        if (recipient === 'guest' && !booking.guestEmail) continue;
        if (told) {
            tracked = true;
            continue;
        }
        tracked = await queueOutboxConfirmation(ctx, booking, recipient, undefined, wait) || tracked;
    }
    if (tracked && (reopened || booking.confirmationEmailsQueuedAt === undefined)) await markTracked(ctx, booking);
}

/** The owner's email after all: nobody chosen for new bookings could be told of this one. */
export async function queueOwnerNotice(ctx: MutationCtx, bookingId: Doc<'bookings'>['_id'], event: string) {
    const booking = await ctx.db.get(bookingId);
    const to = booking && await currentAddress(ctx, booking, 'owner');
    if (booking && to) await queueGuestEmail(ctx, { key: `owner_confirmed:${bookingId}:${event}`, kind: 'owner_confirmed', booking, recipient: to, locale: 'en' });
}

/** A part payment, or a corrected one, changed what a confirmed guest was told: the stay's details and money as they are now. */
export async function tellPaymentChanged(ctx: MutationCtx, bookingId: Doc<'bookings'>['_id']) {
    const booking = await ctx.db.get(bookingId);
    if (!booking || booking.guestEmailsOff || await notifyStay(ctx, bookingId, 'changed') || !booking.guestEmail) return;
    await ctx.scheduler.runAfter(0, internal.bookings.emails.sendBookingUpdated, { bookingId });
}

/** Emails the guest an event the notifications engine had not told them about when the owner stopped it. */
export async function emailStayEvent(ctx: MutationCtx, bookingId: Doc<'bookings'>['_id'], event: StayEvent) {
    const booking = await ctx.db.get(bookingId);
    if (!booking?.guestEmail || booking.guestEmailsOff) return;
    if (event === 'confirmed') await queueOutboxConfirmation(ctx, booking, 'guest');
    else await queueLifecycleGuestEmail(ctx, bookingId, event === 'changed' ? 'updated' : 'cancellation');
}

/** The engine's own arrival and after-stay messages count as today's emails, so none is sent twice when it is stopped. */
export async function markLifecycleEmail(ctx: MutationCtx, bookingId: Doc<'bookings'>['_id'], message: 'before' | 'after', now: number) {
    await ctx.db.patch(bookingId, message === 'before' ? { preArrivalEmailQueuedAt: now } : { reviewEmailQueuedAt: now });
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
        const { row: job, message } = await latestConfirmation(ctx, booking, recipient);
        if (job) {
            queued = await retryJob(ctx, booking, recipient, job, actor, args) || queued;
            continue;
        }
        if (message && inHand(message)) continue;
        if (recipient === 'owner' && await staffTold(ctx, booking._id)) continue;
        // A recipient without a job may already have received a confirmation queued before tracking began.
        if (hasUntrackedConfirmation(booking) && !(args.recipient && args.providerChecked)) continue;
        queued = await queueOutboxConfirmation(ctx, booking, recipient, actor) || queued;
    }
    if (queued && booking.confirmationEmailsQueuedAt === undefined) await markTracked(ctx, booking);
}
