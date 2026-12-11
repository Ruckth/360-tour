import { useMemo } from 'react';
import { useQuery } from 'convex/react';
import { api } from 'convex/_generated/api';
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
type TranscriptRow = { _id: string; role: 'user' | 'assistant'; content: string; action?: ChatMessage['action'] };

/**
 * Guest-visible rows carry no speaker: AI and staff replies share the resort's voice. An accepted
 * handoff adds one neutral notice under the latest guest message, unless a later reply already said it.
 */
function transcriptMessages(rows: TranscriptRow[], notice: string | null): ChatMessage[] {
  const latestGuest = rows.findLastIndex(row => row.role === 'user');
  const alreadySaid = !notice || rows.slice(latestGuest + 1).some(row => row.content.includes(notice));
  return rows.map((row, index) => ({ id: row._id, role: row.role, content: row.content,
    ...(row.action ? { action: row.action } : {}),
    ...(!alreadySaid && index === latestGuest ? { staffReplyNotice: notice } : {}),
  }));
}

/** The subscription is the transcript. Sends never append a synthetic connected reply. */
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
    loading: !!credentials && transcript === undefined,
  };
}
