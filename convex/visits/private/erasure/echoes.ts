/**
 * Replies staff sent from Meta's own app are kept as channel events without a chat (messaging/ingress). They are
 * part of the chat with the same channel, account and recipient. Erasing takes that id off the chat first,
 * so the job remembers it (`careErasureJobs.chats`) until it is done.
 */
import type { Doc } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { findSocialSession } from '../../../messaging/model';
import { otherProfiles } from './others';
import type { Row } from './paths';

type Event = Doc<'channelEvents'>;
type Chat = Doc<'conversations'>;

const keyOf = (channel: string, account: string | undefined, recipient: string) => `${channel}:${account ?? ''}:${recipient}`;
/** A chat or event that names no account goes with any: the second key is for those. */
const keys = (channel: string, account: string | undefined, recipient: string) => [keyOf(channel, account, recipient), keyOf(channel, '*', recipient)];
const recipientsOf = (event: Event) => [event.recipient, event.previousRecipient].filter(id => id !== undefined && id !== '') as string[];
const remember = (chats: Set<string>, channel: string, account: string | undefined, recipients: readonly string[]) => {
  for (const recipient of recipients) for (const key of keys(channel, account, recipient)) chats.add(key);
};

/** Who the chat is with, before that is taken off it. */
export function rememberChat(chats: Set<string>, row: Row) {
  const { channel, channelAccountId, channelRecipientId, visitorId } = row as unknown as Chat;
  if (channel === 'web') return;
  const written = visitorId?.startsWith(`${channel}:`) ? visitorId.slice(visitorId.lastIndexOf(':') + 1) : undefined;
  remember(chats, channel, channelAccountId, [channelRecipientId, written].filter(id => id !== undefined && id !== '') as string[]);
}
/** A WhatsApp chat kept under a user id also gets replies sent to its number, unless another customer has that too. */
export async function rememberNumber(ctx: QueryCtx, subject: { ids: ReadonlySet<string>; chats: Set<string> }, row: Row) {
  const { channel, channelAccountId, visitorPhone } = row as unknown as Chat;
  if (channel !== 'whatsapp' || !visitorPhone || (await otherProfiles(ctx, subject.ids, [visitorPhone], [])).length) return;
  remember(subject.chats, channel, channelAccountId, [visitorPhone.replace(/\D/g, '')]);
}
/** Ids their chat went by before: they are on its older events. */
export function rememberEvent(chats: Set<string>, row: Row) {
  const event = row as unknown as Event;
  if (event.channel !== 'web') remember(chats, event.channel, event.accountId, recipientsOf(event));
}

/** What closes a chat, beside dropping its guestTokenHash: a later message from the same number starts a new one of nobody's. */
export const closedChat = (id: string) => ({ visitorId: `erased:${id}`, adminStatus: 'resolved', inboxState: 'done', aiPaused: true }) as const;

/** The chat an event without one belongs to, as long as that still says who it is with. */
export async function chatOf(ctx: QueryCtx, row: Row): Promise<Row | null> {
  const event = row as unknown as Event;
  if (event.channel === 'web') return null;
  for (const recipient of recipientsOf(event)) {
    const chat = await findSocialSession(ctx, event.channel, { recipient, recipientPhone: event.recipientPhone, accountId: event.accountId });
    if (chat) return chat as unknown as Row;
  }
  return null;
}

/** Whether the event belongs to a chat of theirs that this job closed; not when a later chat with the same id has begun. */
export async function ofClosedChat(ctx: QueryCtx, chats: ReadonlySet<string>, row: Row) {
  const { channel, accountId } = row as unknown as Event;
  const known = recipientsOf(row as unknown as Event).some(id => accountId ? chats.has(keyOf(channel, accountId, id)) || chats.has(keyOf(channel, undefined, id)) : chats.has(keyOf(channel, '*', id)));
  if (!known) return false;
  const later = await chatOf(ctx, row);
  return !later || row._creationTime < later._creationTime;
}
