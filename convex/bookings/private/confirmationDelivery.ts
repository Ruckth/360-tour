import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { fromHeader, getEffectiveSettings, ownerNotificationEmail } from '../../settings/model';
import { normalizeEmail } from '../../shared/validation';
import { guestConfirmation, ownerConfirmation } from './confirmationMessage';
import {
    bookingLocale, issueText, latestGuestEmail, localizedGuestDeliveryEnabled, needsProviderCheck, queueGuestEmail, removeGuestEmails, resendGuestEmail,
} from './deliveryJobs';

type Delivery = Doc<'bookingConfirmationDeliveries'>;
type Recipient = Delivery['recipient'];
type Attempt = { deliveryId: Id<'bookingConfirmationDeliveries'>; generation: string; attempt: number };
const recipients = ['guest', 'owner'] as const;
/** The outbox job (deliveryJobs.ts) that carries each recipient's confirmation while `localizedGuestDelivery` is on. */
const OUTBOX_KIND = { guest: 'stay_confirmed', owner: 'owner_confirmed' } as const;
type Job = Doc<'guestEmailDeliveries'>;
const MAX_ATTEMPTS = 4;
// Resend keeps idempotency keys for 24 hours. Reserve an hour for clock drift and network delays.
const SAFE_REPLAY_MS = 23 * 60 * 60_000;
const LEASE_MS = 5 * 60_000;

function deliveryFor(ctx: QueryCtx, bookingId: Id<'bookings'>, recipient: Recipient) {
    return ctx.db.query('bookingConfirmationDeliveries').withIndex('by_bookingId_and_recipient',
        q => q.eq('bookingId', bookingId).eq('recipient', recipient)).unique();
}

function hasUntrackedConfirmation(booking: Doc<'bookings'>) {
    return booking.confirmationEmailsQueuedAt !== undefined && !booking.confirmationRecipientsTracked;
}

async function markTracked(ctx: MutationCtx, booking: Doc<'bookings'>) {
    await ctx.db.patch(booking._id, { confirmationEmailsQueuedAt: Date.now(), confirmationRecipientsTracked: true });
}

/** A job in the status words the booking sheet shows for a direct delivery; its provider key and attempt guard a stale retry. */
function jobSummary(recipient: Recipient, job: Job) {
    const status = job.state === 'sent' ? 'accepted' as const : job.state === 'sending' ? 'sending' as const
        : job.state === 'failed' ? (needsProviderCheck(job) ? 'review' as const : 'failed' as const) : 'queued' as const;
    return { recipient, status, issue: issueText(job.issue) ?? undefined, generation: job.sendKey, attempt: job.attempts };
}

/** The outbox job when it is newer than the recipient's direct delivery row: the path the latest confirmation took. */
function newerJob(job: Job | null, row: Delivery | null) {
    return job && (!row || job.createdAt > (row.queuedAt ?? row._creationTime)) ? job : null;
}

export async function deliverySummaries(ctx: QueryCtx, booking: Doc<'bookings'>) {
    const jobs = await Promise.all(recipients.map(recipient => latestGuestEmail(ctx, booking._id, OUTBOX_KIND[recipient])));
    const rows = await Promise.all(recipients.map(recipient => deliveryFor(ctx, booking._id, recipient)));
    return rows.flatMap((row, index) => {
        const recipient = recipients[index];
        const job = newerJob(jobs[index], row);
        if (job) return [jobSummary(recipient, job)];
        if (!row && recipient === 'guest' && !booking.guestEmail) return [];
        return [{ recipient, status: row?.status ?? (hasUntrackedConfirmation(booking) ? 'unknown' as const : 'unsent' as const),
            issue: row?.issue, generation: row?.generation, attempt: row?.attempt }];
    });
}

async function enqueue(ctx: MutationCtx, row: Delivery, delay = 0) {
    const attempt = row.attempt + 1;
    const delivery = { deliveryId: row._id, generation: row.generation, attempt };
    await ctx.db.patch(row._id, { attempt, status: 'queued' });
    if (row.recipient === 'guest') {
        await ctx.scheduler.runAfter(delay, internal.bookings.emails.sendBookingConfirmation, { ...row.details, delivery });
    } else {
        await ctx.scheduler.runAfter(delay, internal.bookings.emails.sendOwnerNotification, { ...row.details, guestPhone: row.guestPhone ?? '', delivery });
    }
    // Covers both a lost scheduled action and a worker stopping after the provider accepted it.
    await ctx.scheduler.runAfter(delay + LEASE_MS, internal.bookings.emails.recoverConfirmation, delivery);
}

async function createDelivery(ctx: MutationCtx, booking: Doc<'bookings'>, propertyName: string, recipient: Recipient, old: Delivery | null) {
    const { guestName, guestPhone, checkIn, checkOut, nights, guests, total, currency } = booking;
    const details = { guestName, guestEmail: booking.guestEmail ?? '', propertyName, checkIn, checkOut, nights, guests, total, currency };
    const fields = { bookingId: booking._id, recipient, generation: crypto.randomUUID(), attempt: 0, status: 'queued' as const, details,
        guestPhone: recipient === 'owner' ? guestPhone : undefined, queuedAt: Date.now() };
    if (old) {
        await ctx.db.replace(old._id, fields);
        await enqueue(ctx, { ...fields, _id: old._id, _creationTime: old._creationTime });
    } else {
        const id = await ctx.db.insert('bookingConfirmationDeliveries', fields);
        await enqueue(ctx, (await ctx.db.get(id))!);
    }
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

/**
 * Confirms a stay to the guest and the owner once per confirmation (again on reopen). With the switch on
 * it goes through the outbox; either way a recipient already confirmed on the other path is not mailed again.
 */
export async function queueBookingEmails(ctx: MutationCtx, written: Doc<'bookings'>, reopened = false) {
    // Read the stay as this transaction left it: callers confirm it just before, and the outbox checks its status now.
    const booking = (await ctx.db.get(written._id)) ?? written;
    if (hasUntrackedConfirmation(booking) && !reopened) return;
    const outbox = localizedGuestDeliveryEnabled();
    const propertyName = (await ctx.db.get(booking.propertyId))?.name ?? 'Your stay';
    // Tracked only once a confirmation is on record: a stay whose sends were all skipped stays unsent, never unknown.
    let tracked = false;
    for (const recipient of recipients) {
        if (recipient === 'guest' && !booking.guestEmail) continue;
        const old = await deliveryFor(ctx, booking._id, recipient);
        const job = await latestGuestEmail(ctx, booking._id, OUTBOX_KIND[recipient]);
        if ((old || job) && !reopened) {
            tracked = true;
            continue;
        }
        if (outbox) {
            tracked = await queueOutboxConfirmation(ctx, booking, recipient) || tracked;
        } else {
            await createDelivery(ctx, booking, propertyName, recipient, old);
            tracked = true;
        }
    }
    if (tracked && (reopened || booking.confirmationEmailsQueuedAt === undefined)) await markTracked(ctx, booking);
}

/**
 * A staff retry of an outbox confirmation, with the same guards the direct delivery rows have. A job only ever goes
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
    const propertyName = (await ctx.db.get(booking.propertyId))?.name ?? 'Your stay';
    let queued = false;
    for (const recipient of args.recipient ? [args.recipient] : recipients) {
        if (recipient === 'guest' && !booking.guestEmail) continue;
        const row = await deliveryFor(ctx, booking._id, recipient);
        const job = newerJob(await latestGuestEmail(ctx, booking._id, OUTBOX_KIND[recipient]), row);
        // A confirmation the outbox carried last is retried there, whether or not the switch is still on.
        if (job) {
            queued = await retryJob(ctx, booking, recipient, job, actor, args) || queued;
            continue;
        }
        if (!row && localizedGuestDeliveryEnabled()) {
            if (hasUntrackedConfirmation(booking) && !(args.recipient && args.providerChecked)) continue;
            queued = await queueOutboxConfirmation(ctx, booking, recipient, actor) || queued;
            continue;
        }
        if (args.recipient && (row?.generation !== args.expectedGeneration || row?.attempt !== args.expectedAttempt)) continue;
        if (row?.status === 'queued' || row?.status === 'sending') continue;
        // A recipient without a delivery record may already have received the previously queued confirmation.
        if (!row && hasUntrackedConfirmation(booking) && !(args.recipient && args.providerChecked)) continue;
        if (!args.recipient && (row?.status === 'accepted' || row?.status === 'review')) continue;
        const expired = row?.firstSendAt !== undefined && Date.now() - row.firstSendAt >= SAFE_REPLAY_MS;
        if ((row?.status === 'review' || expired && row?.status === 'failed') && !args.providerChecked) {
            if (row) await ctx.db.patch(row._id, { status: 'review', issue: 'Check provider history before sending a new copy.' });
            continue;
        }
        if (row?.status === 'failed' && !expired) {
            await enqueue(ctx, row);
        } else {
            await createDelivery(ctx, booking, propertyName, recipient, row);
        }
        queued = true;
    }
    if (queued && booking.confirmationEmailsQueuedAt === undefined) await markTracked(ctx, booking);
}

async function currentAttempt(ctx: QueryCtx, args: Attempt) {
    const row = await ctx.db.get(args.deliveryId);
    return row?.generation === args.generation && row.attempt === args.attempt ? row : null;
}

export async function prepareDelivery(ctx: MutationCtx, args: Attempt): Promise<NonNullable<Delivery['envelope']> | null> {
    const row = await currentAttempt(ctx, args);
    if (!row || row.status !== 'queued') return null;
    const booking = await ctx.db.get(row.bookingId);
    if (!booking || (booking.status !== 'confirmed' && booking.status !== 'completed')) {
        await ctx.db.patch(row._id, { status: 'failed', issue: 'Booking is no longer confirmed.' });
        return null;
    }
    if (row.recipient === 'guest' && row.details.guestEmail !== booking.guestEmail) {
        await ctx.db.patch(row._id, { status: 'review', issue: 'Guest email changed. Review the address before sending again.' });
        return null;
    }
    if (row.firstSendAt !== undefined && Date.now() - row.firstSendAt >= SAFE_REPLAY_MS) {
        await ctx.db.patch(row._id, { status: 'review', issue: 'Check provider history before sending a new copy.' });
        return null;
    }
    const settings = await getEffectiveSettings(ctx);
    const from = process.env.EMAIL_FROM;
    const to = row.recipient === 'guest' ? row.details.guestEmail : ownerNotificationEmail(settings);
    if (row.recipient === 'owner' && row.envelope && row.envelope.to !== to) {
        await ctx.db.patch(row._id, { status: 'review', issue: 'Owner notification email changed. Check provider history before sending again.' });
        return null;
    }
    if (!process.env.RESEND_API_KEY || (!row.envelope && (!from || !to))) {
        await ctx.db.patch(row._id, { status: 'failed', issue: 'Email delivery is not configured for this recipient.' });
        return null;
    }
    const envelope = row.envelope ?? { from: fromHeader(from!, settings), to: to!,
        ...(row.recipient === 'guest' ? guestConfirmation(row.details, settings) : ownerConfirmation({ ...row.details, guestPhone: row.guestPhone ?? '' })) };
    await ctx.db.patch(row._id, { status: 'sending', envelope, firstSendAt: row.firstSendAt ?? Date.now(), issue: undefined });
    return envelope;
}

async function retryOrStop(ctx: MutationCtx, row: Delivery, issue: string) {
    await ctx.db.patch(row._id, { status: 'failed', issue: issue.slice(0, 240) });
    if (row.attempt < MAX_ATTEMPTS) await enqueue(ctx, row, 60_000 * 2 ** (row.attempt - 1));
}

export async function finishDelivery(ctx: MutationCtx, args: Attempt & { providerId?: string; issue?: string }) {
    const row = await currentAttempt(ctx, args);
    if (!row || row.status !== 'sending') return;
    if (args.providerId) {
        await ctx.db.patch(row._id, { status: 'accepted', providerId: args.providerId, issue: undefined, envelope: undefined });
    } else {
        await retryOrStop(ctx, row, args.issue ?? 'Email provider did not confirm the send.');
    }
}

export async function recoverDelivery(ctx: MutationCtx, args: Attempt) {
    const row = await currentAttempt(ctx, args);
    if (row && (row.status === 'sending' || row.status === 'queued')) await retryOrStop(ctx, row, 'Email worker stopped before recording an outcome.');
}

export async function removeBookingDeliveries(ctx: MutationCtx, bookingId: Id<'bookings'>) {
    await removeGuestEmails(ctx, bookingId);
    for (const recipient of recipients) {
        const row = await deliveryFor(ctx, bookingId, recipient);
        if (row) await ctx.db.delete(row._id);
    }
}
