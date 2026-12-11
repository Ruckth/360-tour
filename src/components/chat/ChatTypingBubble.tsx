import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "use-intl";
import { holdingReply, nextHoldingReplyIndex } from "convex/shared/holdingReplyCopy";
import {
  ChatBubble,
  ChatBubbleAvatar,
  ChatBubbleMessage,
} from "@/components/ui/chat/chat-bubble";

/** After this long without an answer, the typing bubble also says what is happening. */
export const HOLDING_REPLY_DELAY_MS = 8_000;

// Remembered for the page visit, so the next slow answer shows a different line.
let lastHoldingIndex: number | undefined;

const prefersReducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The concierge's typing bubble. A slow answer adds a holding reply; nothing is saved to the chat. */
export function ChatTypingBubble({ label }: { label: string }) {
  const locale = useLocale();
  const [holdingIndex, setHoldingIndex] = useState<number>();
  const bubble = useRef<HTMLDivElement>(null);
  const size = useRef<DOMRect | null>(null);

  // Mounted only while the answer is pending, so a fast answer unmounts this before the timer fires.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      lastHoldingIndex = nextHoldingReplyIndex(lastHoldingIndex);
      setHoldingIndex(lastHoldingIndex);
    }, HOLDING_REPLY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // The bubble grows from the dots to its new size instead of jumping.
  useLayoutEffect(() => {
    const element = bubble.current;
    if (!element) return;
    const previous = size.current;
    const next = element.getBoundingClientRect();
    size.current = next;
    if (!previous || holdingIndex === undefined || prefersReducedMotion() || typeof element.animate !== "function") return;
    element.animate(
      [
        { width: `${previous.width}px`, height: `${previous.height}px` },
        { width: `${next.width}px`, height: `${next.height}px` },
      ],
      { duration: 320, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  }, [holdingIndex]);

  return (
    <ChatBubble variant="received">
      <ChatBubbleAvatar />
      <ChatBubbleMessage
        ref={bubble}
        isLoading
        loadingLabel={label}
        loadingText={holdingIndex === undefined ? undefined : holdingReply(locale, holdingIndex)}
        className="overflow-hidden"
      />
    </ChatBubble>
  );
}
