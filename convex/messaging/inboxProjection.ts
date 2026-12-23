import type { Infer } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { clipText } from '../shared/clipText';
import { deliverySummaryDocument } from './validators';
import { inboxNeedsStaff } from './inboxState';
import { getAdminChatSortAt } from './adminChatMetadata';

type DeliverySummary = Infer<typeof deliverySummaryDocument>;
const SUMMARY_KEYS = Object.keys(deliverySummaryDocument.fields) as (keyof DeliverySummary)[];
/** The chat list shows at most 120 characters of the text and 260 of the error. */
const CLIP = { messageText: 200, postbackData: 200, error: 400 } as const;
/** A patch that touches none of these cannot change the summary, so it skips the refresh (leases, counters, tool results). */
const PROJECTED_KEYS = new Set<string>([...SUMMARY_KEYS, 'sessionId']);

/** Accepts a full event or a summary (legacy rows hold full events) and keeps only the summary fields. */
export function deliverySummary(event: DeliverySummary): DeliverySummary {
  const summary: Record<string, unknown> = {};
  for (const key of SUMMARY_KEYS) if (event[key] !== undefined) summary[key] = event[key];
  for (const [key, max] of Object.entries(CLIP)) {
    const text = summary[key];
    if (typeof text === 'string') summary[key] = clipText(text, max);
  }
  return summary as DeliverySummary;
}

/** Empty read heads are initialized by every session creator, including evals and seeds. */
export function initialInboxProjection(now: number) {
  return { lastMessagePreview: null, lastDeliveryStatus: null, lastActivityAt: now, inboxState: 'processing' as const };
}

/** Internal read heads preserve existing admin fields; Web delivery stays on its event only. */
export async function inboxProjection(ctx: QueryCtx, session: Doc<'conversations'>) {
  const [lastMessagePreview, lastDeliveryStatus] = await Promise.all([
    ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', session._id)).order('desc').first(),
    session.channel === 'web' || session.channel === 'email' || session.channel === 'sms' ? Promise.resolve(null) : ctx.db.query('channelEvents').withIndex('by_channel_and_sessionId', q => q.eq('channel', session.channel as Doc<'channelEvents'>['channel']).eq('sessionId', session._id)).order('desc').first(),
  ]);
  return {
    lastMessagePreview, lastDeliveryStatus: lastDeliveryStatus && deliverySummary(lastDeliveryStatus),
    lastActivityAt: getAdminChatSortAt(session),
    inboxState: session.inboxState ?? (inboxNeedsStaff(session, lastMessagePreview) ? 'needs_staff' as const : undefined),
  };
}

/** The indexed head is authoritative even if an older turn completes after a newer ingress. */
async function refreshDeliveryProjection(ctx: MutationCtx, channel: Doc<'channelEvents'>['channel'], sessionId?: Id<'conversations'>) {
  if (!sessionId || channel === 'web') return;
  const session = await ctx.db.get(sessionId);
  if (!session) return;
  const head = await ctx.db.query('channelEvents').withIndex('by_channel_and_sessionId', q => q.eq('channel', channel).eq('sessionId', sessionId)).order('desc').first();
  const lastDeliveryStatus = head && deliverySummary(head), stored = session.lastDeliveryStatus;
  // Compared in summary key order (not storage order); a legacy full event is always replaced.
  const same = stored && lastDeliveryStatus && !('eventKey' in stored) ? JSON.stringify(deliverySummary(stored)) === JSON.stringify(lastDeliveryStatus) : stored === lastDeliveryStatus;
  if (!same) await ctx.db.patch(sessionId, { lastDeliveryStatus });
}

export async function insertChannelEvent(ctx: MutationCtx, fields: Omit<Doc<'channelEvents'>, '_id' | '_creationTime'>) {
  const id = await ctx.db.insert('channelEvents', fields);
  await refreshDeliveryProjection(ctx, fields.channel, fields.sessionId);
  return id;
}

/** An early draft is kept only while its line still has to be answered: once there is a reply or the line is closed, it goes. */
export async function patchChannelEvent(ctx: MutationCtx, id: Id<'channelEvents'>, patch: Partial<Omit<Doc<'channelEvents'>, '_id' | '_creationTime'>>) {
  const answered = patch.responseText !== undefined || (patch.status !== undefined && patch.status !== 'received' && patch.status !== 'processing');
  await ctx.db.patch(id, answered ? { ...patch, draft: undefined } : patch);
  if (!Object.keys(patch).some(key => PROJECTED_KEYS.has(key))) return;
  const event = await ctx.db.get(id);
  if (event) await refreshDeliveryProjection(ctx, event.channel, event.sessionId);
}
