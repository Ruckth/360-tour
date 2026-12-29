import { useMemo } from 'react';
import { useQuery } from 'convex/react';
import type { OptimisticLocalStore } from 'convex/browser';
import type { FunctionArgs } from 'convex/server';
import { api } from 'convex/_generated/api';
import type { Id } from 'convex/_generated/dataModel';
import { handoffAcceptedReply } from 'convex/shared/handoffCopy';
import { useLocale } from 'use-intl';
import type { ChatMessage } from '../chat-types';
import type { GuestCredentials } from './useGuestSession';

export function previousUserMessageFor(items: ChatMessage[], index: number) {
  return items.slice(0, index).findLast(message => message.role === 'user')?.content ?? '';
}
export function latestExchangeFromMessages(items: ChatMessage[]) {
  const index = items.findLastIndex(message => message.role === 'assistant');
  return index < 0 ? null : { userMessage: previousUserMessageFor(items, index), assistantMessage: items[index].content };
}
const SENDING_ID = 'sending:';
/**
 * Convex's optimistic update for a sent message: the guest reads their own words at once, marked as
 * sending. Convex takes this row away in the same step as the saved one arrives, or when the send is refused.
 */
export function showSending(store: OptimisticLocalStore, { sessionId, guestToken, clientMessageId, content }: FunctionArgs<typeof api.messaging.chat.sendMessage>) {
  const rows = store.getQuery(api.messaging.chat.getMessages, { sessionId, guestToken });
  if (!rows) return;
  const now = Date.now();
  store.setQuery(api.messaging.chat.getMessages, { sessionId, guestToken }, [...rows,
    { _id: `${SENDING_ID}${clientMessageId}` as Id<'messages'>, _creationTime: now, timestamp: now, sessionId, role: 'user', replyToMessageId: undefined, content, action: undefined }]);
}
type TranscriptRow = { _id: string; role: 'user' | 'assistant'; content: string; action?: ChatMessage['action']; payCard?: ChatMessage['payCard'] };

/**
 * Guest-visible rows carry no speaker: AI and staff replies share the resort's voice. An accepted
 * handoff adds one neutral notice under the latest guest message, unless a later reply already said it.
 */
function transcriptMessages(rows: TranscriptRow[], notice: string | null): ChatMessage[] {
  const latestGuest = rows.findLastIndex(row => row.role === 'user');
  const alreadySaid = !notice || rows.slice(latestGuest + 1).some(row => row.content.includes(notice));
  return rows.map((row, index) => ({ id: row._id, role: row.role, content: row.content,
    ...(row._id.startsWith(SENDING_ID) ? { sending: true } : {}),
    ...(row.action ? { action: row.action } : {}),
    ...(row.payCard ? { payCard: row.payCard } : {}),
    ...(!alreadySaid && index === latestGuest ? { staffReplyNotice: notice } : {}),
  }));
}

/** The subscription is the transcript. A send adds only the guest's own message (showSending), never a synthetic reply. */
export function useChatTranscript(credentials: GuestCredentials | null) {
  const locale = useLocale();
  const transcript = useQuery(api.messaging.chat.getMessages, credentials ?? 'skip');
  const session = useQuery(api.messaging.chat.getSession, credentials ?? 'skip');
  const notice = session?.handoffAccepted ? handoffAcceptedReply(locale, session.staffReplyHours) : null;
  const messages = useMemo(() => transcriptMessages(transcript ?? [], notice), [transcript, notice]);
  const pendingReplyMessageId = session?.pendingReplyMessageId;
  return {
    messages,
    isTyping: pendingReplyMessageId !== undefined,
    pendingReplyMessageId,
    handoffAccepted: !!session?.handoffAccepted,
    aiPaused: !!session?.aiPaused,
    pendingServiceConfirmation: Boolean(session?.pendingServiceConfirmation),
    whatsappUpdates: Boolean(session?.whatsappUpdates),
    loading: !!credentials && transcript === undefined,
  };
}
