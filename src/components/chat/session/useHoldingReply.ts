import { useEffect, useState } from 'react';
import { holdingReply, nextHoldingReplyIndex } from 'convex/shared/holdingReplyCopy';

/** After this long without an answer, the typing bubble also says what is happening. */
export const HOLDING_REPLY_DELAY_MS = 8_000;

// Remembered for the page visit, so the next slow answer shows a different line.
let lastHoldingIndex: number | undefined;

/**
 * A holding reply once the AI has been answering for 8 seconds. It lives with the chat session, so
 * closing and reopening the chat keeps the same wait and the same line. It is display-only: nothing is
 * saved or sent.
 */
export function useHoldingReply(pendingMessageId: string | undefined, locale: string): string | undefined {
  const [holdingIndex, setHoldingIndex] = useState<number>();
  const [previousMessageId, setPreviousMessageId] = useState(pendingMessageId);
  if (previousMessageId !== pendingMessageId) {
    setPreviousMessageId(pendingMessageId);
    setHoldingIndex(undefined);
  }
  useEffect(() => {
    if (!pendingMessageId) return;
    const timer = window.setTimeout(() => {
      lastHoldingIndex = nextHoldingReplyIndex(lastHoldingIndex);
      setHoldingIndex(lastHoldingIndex);
    }, HOLDING_REPLY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [pendingMessageId]);
  return pendingMessageId && holdingIndex !== undefined ? holdingReply(locale, holdingIndex) : undefined;
}
