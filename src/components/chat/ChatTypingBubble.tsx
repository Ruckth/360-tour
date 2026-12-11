import { useLayoutEffect, useRef } from "react";
import {
  ChatBubble,
  ChatBubbleAvatar,
  ChatBubbleMessage,
} from "@/components/ui/chat/chat-bubble";

const prefersReducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The concierge's typing bubble. During a slow answer it grows to show a holding reply. */
export function ChatTypingBubble({ label, holdingText }: { label: string; holdingText?: string }) {
  const bubble = useRef<HTMLDivElement>(null);
  const size = useRef<DOMRect | null>(null);

  // The bubble grows from the dots to its new size instead of jumping. The contents keep their final
  // layout while the bubble's edge reveals them, so nothing reflows or hides the dots mid-animation.
  useLayoutEffect(() => {
    const element = bubble.current;
    if (!element) return;
    const previous = size.current;
    const next = element.getBoundingClientRect();
    size.current = next;
    if (!previous || !holdingText || prefersReducedMotion() || typeof element.animate !== "function") return;
    const contents = element.querySelector<HTMLElement>("[data-chat-loading-contents]");
    if (contents) contents.style.width = `${contents.getBoundingClientRect().width}px`;
    const growth = element.animate(
      [
        { width: `${previous.width}px`, height: `${previous.height}px` },
        { width: `${next.width}px`, height: `${next.height}px` },
      ],
      { duration: 320, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
    const settle = () => contents?.style.removeProperty("width");
    growth.onfinish = settle;
    return () => {
      growth.cancel();
      settle();
    };
  }, [holdingText]);

  return (
    <ChatBubble variant="received">
      <ChatBubbleAvatar />
      <ChatBubbleMessage
        ref={bubble}
        isLoading
        loadingLabel={label}
        loadingText={holdingText}
        className="overflow-hidden"
      />
    </ChatBubble>
  );
}
