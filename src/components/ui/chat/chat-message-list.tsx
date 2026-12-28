import * as React from "react";
import { ArrowDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { followTranscript, readPast } from "@/lib/chat/transcript-scroll";
import { cn } from "@/lib/utils";

const isAtBottom = (node: HTMLElement) => node.scrollHeight - node.scrollTop - node.clientHeight < 96;

export const ChatMessageList = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & {
    contentKey?: string | number;
    /** How many messages in it are the guest's own. */
    asked?: number;
  }
>(({ className, children, contentKey, asked = 0, onScroll, ...props }, forwardedRef) => {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = React.useState(true);
  const pinnedRef = React.useRef(true);
  const askedRef = React.useRef(asked);
  // Where the guest was last known to be, and how far past their newest question they have read on by themselves.
  const placedRef = React.useRef(0);
  const pastRef = React.useRef(0);

  React.useImperativeHandle(forwardedRef, () => scrollRef.current!);

  const follow = React.useCallback(() => {
    const node = scrollRef.current;
    if (!node || !pinnedRef.current) return;
    followTranscript(node, pastRef.current);
    placedRef.current = node.scrollTop;
    if (pastRef.current) pastRef.current = readPast(node);
    // What waits below shows the arrow, also when nothing moved.
    setAtBottom(isAtBottom(node));
  }, []);

  const scrollToBottom = React.useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
    pinnedRef.current = true;
    setAtBottom(true);
  }, []);

  React.useLayoutEffect(() => {
    // What the guest just asked always comes into view, wherever they were reading, and its answer after it.
    if (asked > askedRef.current) pinnedRef.current = true;
    if (asked !== askedRef.current) pastRef.current = 0;
    askedRef.current = asked;
    follow();
  }, [contentKey, asked, follow]);

  React.useEffect(() => {
    const node = scrollRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(node.firstElementChild ?? node);
    return () => observer.disconnect();
  }, [follow]);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        {...props}
        ref={scrollRef}
        onScroll={(event) => {
          const node = event.currentTarget;
          const nextAtBottom = isAtBottom(node);
          // Still where they were, the guest didn't scroll: the browser tells of our own moves late, when more may
          // have come below already.
          if (node.scrollTop !== placedRef.current) {
            pinnedRef.current = nextAtBottom;
            placedRef.current = node.scrollTop;
            pastRef.current = readPast(node);
          }
          setAtBottom(nextAtBottom);
          onScroll?.(event);
        }}
        className={cn("h-full overflow-y-auto", className)}
      >
        <div className="flex flex-col gap-3">{children}</div>
      </div>
      {!atBottom ? (
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="absolute bottom-2 left-1/2 z-10 h-9 w-9 -translate-x-1/2 rounded-full shadow-md"
          aria-label="Scroll to bottom"
          onClick={scrollToBottom}
        >
          <ArrowDown className="h-4 w-4" />
        </Button>
      ) : null}
    </div>
  );
});
ChatMessageList.displayName = "ChatMessageList";
