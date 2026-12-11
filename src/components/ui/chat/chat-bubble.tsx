import { ConciergeBell } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

type ChatBubbleVariant = "received" | "sent";

export const ChatBubble = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & { variant?: ChatBubbleVariant }
>(({ className, variant = "received", ...props }, ref) => (
  <div
    ref={ref}
    className={cn(
      "group relative flex max-w-[90%] items-end gap-2 sm:max-w-[85%]",
      variant === "sent" ? "ml-auto flex-row-reverse" : "mr-auto",
      className,
    )}
    {...props}
  />
));
ChatBubble.displayName = "ChatBubble";

export function ChatBubbleAvatar() {
  return (
    <span
      aria-hidden="true"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gold/15 text-xs font-semibold text-foreground"
    >
      <ConciergeBell className="size-4" />
    </span>
  );
}

export const ChatBubbleMessage = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & {
    variant?: ChatBubbleVariant;
    isLoading?: boolean;
    loadingLabel?: string;
    /** Shown beside the dots while loading, e.g. a holding reply during a slow answer. */
    loadingText?: string;
  }
>(
  (
    {
      className,
      variant = "received",
      isLoading,
      loadingLabel,
      loadingText,
      children,
      ...props
    },
    ref,
  ) => (
    <div
      ref={ref}
      role={isLoading ? "status" : undefined}
      aria-label={isLoading ? loadingLabel : undefined}
      className={cn(
        "min-w-0 max-w-full break-words rounded-2xl px-3 py-2 text-sm leading-relaxed",
        variant === "sent"
          ? "bg-primary text-primary-foreground"
          : "bg-muted text-foreground",
        className,
      )}
      {...props}
    >
      {isLoading ? (
        <>
          <span className="sr-only">{loadingText ?? loadingLabel}</span>
          <span data-chat-loading-contents className="flex items-center gap-2.5" aria-hidden="true">
            <span className="flex shrink-0 items-center gap-1.5">
              {[0, 1, 2].map((index) => (
                <span
                  key={index}
                  className="h-2 w-2 rounded-full bg-current motion-safe:animate-bounce"
                  style={{ animationDelay: `${index * 140}ms` }}
                />
              ))}
            </span>
            {loadingText ? (
              <span
                data-testid="chat-holding-reply"
                className="text-muted-foreground transition-[opacity,translate] delay-150 duration-300 ease-out starting:-translate-x-1 starting:opacity-0 motion-reduce:transition-none"
              >
                {loadingText}
              </span>
            ) : null}
          </span>
        </>
      ) : (
        children
      )}
    </div>
  ),
);
ChatBubbleMessage.displayName = "ChatBubbleMessage";

export function ChatBubbleTimestamp({
  className,
  ...props
}: React.TimeHTMLAttributes<HTMLTimeElement>) {
  return (
    <time
      className={cn(
        "mt-1 block text-right text-xs text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}
