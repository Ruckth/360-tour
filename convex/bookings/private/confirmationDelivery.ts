import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { fromHeader, getEffectiveSettings, ownerNotificationEmail } from '../../settings/model';
import { guestConfirmation, ownerConfirmation } from './confirmationMessage';

type Delivery = Doc<'bookingConfirmationDeliveries'>;
type Recipient = Delivery['recipient'];
type Attempt = { deliveryId: Id<'bookingConfirmationDeliveries'>; generation: string; attempt: number };
const recipients = ['guest', 'owner'] as const;
const MAX_ATTEMPTS = 4;
// Resend keeps idempotency keys for 24 hours. Reserve an hour for clock drift and network delays.
const SAFE_REPLAY_MS = 23 * 60 * 60_000;
const LEASE_MS = 5 * 60_000;

function deliveryFor(ctx: QueryCtx, bookingId: Id<'bookings'>, recipient: Recipient) {
    return ctx.db.query('bookingConfirmationDeliveries').withIndex('by_bookingId_and_recipient',
        q => q.eq('bookingId', bookingId).eq('recipient', recipient)).unique();
}

export async function deliverySummaries(ctx: QueryCtx, booking: Doc<'bookings'>) {
    const rows = await Promise.all(recipients.map(recipient => deliveryFor(ctx, booking._id, recipient)));
    return rows.flatMap((row, index) => {
        const recipient = recipients[index];
        if (!row && recipient === 'guest' && !booking.guestEmail) return [];
        return [{ recipient, status: row?.status ?? (booking.confirmationEmailsQueuedAt ? 'unknown' as const : 'unsent' as const),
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
    const fields = { bookingId: booking._id, recipient, generation: crypto.randomUUID(), attempt: 0, status: 'queued' as const, details, guestPhone: recipient === 'owner' ? guestPhone : undefined };
    if (old) {
        await ctx.db.replace(old._id, fields);
        await enqueue(ctx, { ...fields, _id: old._id, _creationTime: old._creationTime });
    } else {
        const id = await ctx.db.insert('bookingConfirmationDeliveries', fields);
        await enqueue(ctx, (await ctx.db.get(id))!);
    }
}

export async function queueBookingEmails(ctx: MutationCtx, booking: Doc<'bookings'>, reopened = false) {
    if (booking.confirmationEmailsQueuedAt !== undefined && !reopened) return;
    const propertyName = (await ctx.db.get(booking.propertyId))?.name ?? 'Your stay';
    for (const recipient of recipients) {
        if (recipient === 'guest' && !booking.guestEmail) continue;
        const old = await deliveryFor(ctx, booking._id, recipient);
        if (!old || reopened) await createDelivery(ctx, booking, propertyName, recipient, old);
    }
    await ctx.db.patch(booking._id, { confirmationEmailsQueuedAt: Date.now() });
}

export async function retryConfirmation(ctx: MutationCtx, booking: Doc<'bookings'>, args: {
    recipient?: Recipient; expectedGeneration?: string; expectedAttempt?: number; providerChecked?: boolean;
}) {
    const propertyName = (await ctx.db.get(booking.propertyId))?.name ?? 'Your stay';
    for (const recipient of args.recipient ? [args.recipient] : recipients) {
        if (recipient === 'guest' && !booking.guestEmail) continue;
        const row = await deliveryFor(ctx, booking._id, recipient);
        if (args.recipient && (row?.generation !== args.expectedGeneration || row?.attempt !== args.expectedAttempt)) continue;
        if (row?.status === 'queued' || row?.status === 'sending') continue;
        // A broad retry only resubmits failed recipients. An explicit, reviewed recipient
        // can also receive another copy, including bookings whose old queued flag has no outcome.
        if (!args.recipient && (row?.status === 'accepted' || row?.status === 'review' || (!row && booking.confirmationEmailsQueuedAt))) continue;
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
        // Keep the suppression flag for automatic confirmations and older callers.
        if (booking.confirmationEmailsQueuedAt === undefined) await ctx.db.patch(booking._id, { confirmationEmailsQueuedAt: Date.now() });
    }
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
    for (const recipient of recipients) {
        const row = await deliveryFor(ctx, bookingId, recipient);
        if (row) await ctx.db.delete(row._id);
    }
}
