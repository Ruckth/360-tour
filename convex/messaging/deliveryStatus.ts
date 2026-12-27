// invariant-only: plain Errors here are webhook receipt invariants (maintenance asks Meta to retry). User-facing refusals use shared/refuse.
// Forward-only delivery receipts for Meta channels. Receipts never create channelEvents rows.
import { v, type Infer } from 'convex/values';
import { internalMutation, type MutationCtx } from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { classifyMetaError } from '../shared/metaErrors';
import { channelDisplayName } from '../shared/socialAccounts';
import { array, number, object, string, type SocialChannel } from './channels/adapter';
import { whatsappReceipt } from '../notifications/model';
import { patchChannelEvent } from './inboxProjection';
import { deliveryFailed } from './inboxState';

type MetaChannel = 'facebook' | 'instagram' | 'whatsapp';
const metaChannel = v.union(v.literal('facebook'), v.literal('instagram'), v.literal('whatsapp'));
const updateValidator = v.union(
  v.object({
    kind: v.literal('status'), providerMessageId: v.string(), status: v.union(v.literal('sent'), v.literal('delivered'), v.literal('read'), v.literal('failed')),
    at: v.optional(v.number()), errorCode: v.optional(v.number()), errorTitle: v.optional(v.string()),
    /** Only on a receipt for a booking message (notifications): the id we gave it, and how WhatsApp names its guest. */
    ours: v.optional(v.string()), userId: v.optional(v.string()), waId: v.optional(v.string()),
  }),
  v.object({ kind: v.literal('watermark'), recipient: v.string(), accountId: v.optional(v.string()), deliveredAt: v.optional(v.number()), readAt: v.optional(v.number()) }),
);
type DeliveryUpdate = Infer<typeof updateValidator>;
type StatusUpdate = Extract<DeliveryUpdate, { kind: 'status' }>;
type Status = StatusUpdate['status'];
/** Small batches keep one webhook's receipts from conflicting with the same conversation's ingress. */
export const DELIVERY_UPDATE_BATCH = 25;
/** A failed status can beat its row (multipart sends and follow-ups write rows after the provider answers). */
const UNKNOWN_FAILED_RETRY_MS = 30_000;
const MAX_IDS_PER_SEND = 20;
const MAX_ID_LENGTH = 256;

const RANK: Record<Exclude<Status, 'failed'>, number> = { sent: 1, delivered: 2, read: 3 };
/** sent < delivered < read; failed replaces sent or delivered (never read), and nothing replaces failed. */
export function statusAdvances(current: Status, next: Status) {
  if (current === 'failed') return false;
  if (next === 'failed') return current !== 'read';
  return RANK[next] > RANK[current];
}

const finiteTime = (value: unknown) => {
  const parsed = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

/** Booking messages carry an id of ours, so their receipts find them also before Meta's answer to the send is stored. */
function ourSend(status: Record<string, unknown>) {
  const ours = string(status.biz_opaque_callback_data), userId = string(status.recipient_user_id), waId = string(status.recipient_id);
  return ours ? { ours: ours.slice(0, MAX_ID_LENGTH), ...(userId ? { userId } : {}), ...(waId && /^\d{6,15}$/.test(waId) ? { waId } : {}) } : {};
}

/** Pure parse of the receipts in a signed webhook body: WhatsApp statuses[] and Messenger/Instagram delivery/read. */
export function deliveryUpdates(channel: SocialChannel, body: unknown): DeliveryUpdate[] {
  const entries = array(object(body).entry).map(object);
  if (channel === 'whatsapp') {
    const changes = entries.flatMap(entry => array(entry.changes)).map(object).filter(change => change.field === 'messages');
    return changes.flatMap(change => array(object(change.value).statuses)).flatMap(raw => {
      const status = object(raw), id = string(status.id), name = string(status.status);
      const mapped = name === 'played' ? 'read' : name;
      if (!id || (mapped !== 'sent' && mapped !== 'delivered' && mapped !== 'read' && mapped !== 'failed')) return [];
      const seconds = finiteTime(status.timestamp), error = object(array(status.errors)[0]);
      const errorCode = number(error.code), errorTitle = (string(error.title) ?? string(error.message))?.slice(0, 120);
      return [{
        kind: 'status' as const, providerMessageId: id, status: mapped,
        ...(seconds ? { at: seconds * 1000 } : {}),
        ...(mapped === 'failed' && errorCode !== undefined ? { errorCode } : {}),
        ...(mapped === 'failed' && errorTitle ? { errorTitle } : {}),
        ...ourSend(status),
      }];
    });
  }
  if (channel === 'line') return [];
  // One watermark per guest per webhook, keeping the newest delivery and read times.
  const marks = new Map<string, Extract<DeliveryUpdate, { kind: 'watermark' }>>();
  for (const entry of entries) {
    for (const raw of array(entry.messaging)) {
      const event = object(raw), recipient = string(object(event.sender).id);
      if (!recipient || (!event.delivery && !event.read)) continue;
      const accountId = string(object(event.recipient).id) ?? string(entry.id);
      // Messenger sends a watermark; Instagram's messaging_seen sends only the event time.
      const deliveredAt = event.delivery ? finiteTime(object(event.delivery).watermark) ?? finiteTime(event.timestamp) : undefined;
      const readAt = event.read ? finiteTime(object(event.read).watermark) ?? finiteTime(event.timestamp) : undefined;
      const key = `${accountId ?? ''}\n${recipient}`;
      const mark = marks.get(key) ?? { kind: 'watermark' as const, recipient, ...(accountId ? { accountId } : {}) };
      if (deliveredAt && deliveredAt > (mark.deliveredAt ?? 0)) mark.deliveredAt = deliveredAt;
      if (readAt && readAt > (mark.readAt ?? 0)) mark.readAt = readAt;
      if (mark.deliveredAt || mark.readAt) marks.set(key, mark);
    }
  }
  return [...marks.values()];
}

type SentLink = { channelEventId?: Id<'channelEvents'>; messageId?: Id<'messages'>; replyToMessageId?: Id<'messages'> };
/**
 * Records every provider message id we sent so later receipts can find it. Idempotent per id; ids are bounded.
 * Only a row with `messageId` (the transcript reply) can escalate a later failure to staff.
 */
export async function recordProviderMessages(ctx: MutationCtx, sessionId: Id<'conversations'>, providerMessageIds: string[] | undefined, link: SentLink = {}) {
  const ids = [...new Set(providerMessageIds ?? [])].filter(id => id.length > 0 && id.length <= MAX_ID_LENGTH).slice(0, MAX_IDS_PER_SEND);
  if (!ids.length) return;
  const session = await ctx.db.get(sessionId);
  const channel = session?.channel;
  if (channel !== 'facebook' && channel !== 'instagram' && channel !== 'whatsapp') return;
  const now = Date.now();
  for (const providerMessageId of ids) {
    if (await providerMessage(ctx, channel, providerMessageId)) continue;
    await ctx.db.insert('providerMessages', { channel, providerMessageId, sessionId, ...link, status: 'sent', statusAt: now, createdAt: now });
  }
}

function providerMessage(ctx: MutationCtx, channel: MetaChannel, providerMessageId: string) {
  return ctx.db.query('providerMessages').withIndex('by_channel_and_providerMessageId', q => q.eq('channel', channel).eq('providerMessageId', providerMessageId)).first();
}

/** Patches only when a watermark moves forward, so repeated receipts cause no reactive writes. */
async function advanceWatermarks(ctx: MutationCtx, session: Doc<'conversations'> | null, deliveredAt?: number, readAt?: number) {
  if (!session) return;
  const delivered = Math.max(deliveredAt ?? 0, readAt ?? 0);
  const patch = {
    ...(delivered > (session.guestDeliveredAt ?? 0) ? { guestDeliveredAt: delivered } : {}),
    ...(readAt && readAt > (session.guestReadAt ?? 0) ? { guestReadAt: readAt } : {}),
  };
  if (Object.keys(patch).length) await ctx.db.patch(session._id, patch);
}

/** Returns false when the id is not ours (yet). */
async function applyStatus(ctx: MutationCtx, channel: MetaChannel, update: StatusUpdate) {
  const row = await providerMessage(ctx, channel, update.providerMessageId);
  if (!row) return channel === 'whatsapp' && update.ours !== undefined && await whatsappReceipt(ctx, update);
  if (!statusAdvances(row.status, update.status)) return true;
  const at = update.at ?? Date.now();
  await ctx.db.patch(row._id, {
    status: update.status, statusAt: at,
    ...(update.errorCode !== undefined ? { errorCode: update.errorCode } : {}),
    ...(update.errorTitle ? { errorTitle: update.errorTitle } : {}),
  });
  if (update.status !== 'failed') {
    await advanceWatermarks(ctx, await ctx.db.get(row.sessionId), at, update.status === 'read' ? at : undefined);
    return true;
  }
  // The provider accepted the send but could not deliver it. The code stays ahead of the title so it survives the cut.
  const classified = classifyMetaError(400, { error: { code: update.errorCode } });
  const error = `${channelDisplayName(channel)} could not deliver this reply. ${classified.reason}${update.errorTitle ? ` ${update.errorTitle}.` : ''}`.slice(0, 300);
  const event = row.channelEventId ? await ctx.db.get(row.channelEventId) : null;
  // An uncertain or already-failed turn keeps its own, more specific state.
  if (event?.dispatchState === 'sent') await patchChannelEvent(ctx, event._id, { dispatchState: 'rejected', error, updatedAt: Date.now() });
  if (row.messageId) await deliveryFailed(ctx, row.sessionId, { messageId: row.messageId, replyToMessageId: row.replyToMessageId, sentAt: row.createdAt }, error);
  return true;
}

async function applyWatermark(ctx: MutationCtx, channel: MetaChannel, update: Extract<DeliveryUpdate, { kind: 'watermark' }>) {
  let session = await ctx.db.query('conversations')
    .withIndex('by_channel_and_channelAccountId_and_channelRecipientId', q => q.eq('channel', channel).eq('channelAccountId', update.accountId).eq('channelRecipientId', update.recipient))
    .order('desc').first();
  if (!session) {
    // Legacy rows keyed only by `${channel}:${recipient}` (same bounded rule as ingress session resolution).
    const candidates = await ctx.db.query('conversations').withIndex('by_visitor', q => q.eq('visitorId', `${channel}:${update.recipient}`)).order('desc').take(10);
    session = candidates.find(row => {
      const stored = row.channelAccountId ?? row.lastDeliveryStatus?.accountId;
      return row.channel === channel && (!update.accountId || !stored || stored === update.accountId)
        && (!row.channelRecipientId || row.channelRecipientId === update.recipient);
    }) ?? null;
  }
  await advanceWatermarks(ctx, session, update.deliveredAt, update.readAt);
}

export const apply = internalMutation({
  args: { channel: metaChannel, updates: v.array(updateValidator), retried: v.optional(v.boolean()) },
  handler: async (ctx, { channel, updates, retried }) => {
    if (maintenancePaused()) throw new Error('Maintenance');
    const unknownFailures: StatusUpdate[] = [];
    for (const update of updates.slice(0, DELIVERY_UPDATE_BATCH)) {
      if (update.kind === 'watermark') await applyWatermark(ctx, channel, update);
      else if (!await applyStatus(ctx, channel, update) && update.status === 'failed') {
        // Who it is about stays out of the job's arguments: the retry looks for the message only.
        unknownFailures.push({ ...update, userId: undefined, waId: undefined });
      }
    }
    // One bounded retry; ids from other apps on the same number never match and are then dropped.
    if (unknownFailures.length && !retried) {
      await ctx.scheduler.runAfter(UNKNOWN_FAILED_RETRY_MS, internal.messaging.deliveryStatus.apply, { channel, updates: unknownFailures, retried: true });
    }
    return null;
  },
});
