import { Fragment, forwardRef, useEffect, useState, type CSSProperties } from "react";
import { ChatBookingCard } from "@/components/chat/ChatBookingCard";
import { ChatTypingBubble } from "@/components/chat/ChatTypingBubble";
import { ChatVillaTourCard } from "@/components/chat/ChatVillaTourCard";
import { AnalyticsConsentChoice } from "@/components/global/AnalyticsConsent";
import {
  ChatBubble,
  ChatBubbleAvatar,
  ChatBubbleMessage,
} from "@/components/ui/chat/chat-bubble";
import { ChatMessageList } from "@/components/ui/chat/chat-message-list";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type {
  ChatMessage,
  ChatMessageActionCard,
  ChatSuggestion,
} from "@/components/chat/chat-types";
import { cn } from "@/lib/utils";
import { useTranslations } from "use-intl";

export function SuggestionChips({
  suggestions,
  onSelect,
  disabled = false,
  variant = "compact",
}: {
  suggestions: ChatSuggestion[];
  onSelect: (suggestion: ChatSuggestion) => void;
  disabled?: boolean;
  variant?: "compact" | "initial";
}) {
  if (!suggestions.length) return null;

  return (
    <div
      data-testid="chat-suggestions"
      className={cn(
        "mt-2 flex flex-wrap",
        variant === "initial" ? "justify-center gap-3" : "gap-2",
      )}
    >
      {suggestions.map((item) => (
        <button
          key={item.id}
          type="button"
          data-suggestion-id={item.id}
          disabled={disabled}
          onClick={() => onSelect(item)}
          className={cn(
            "max-w-full rounded-full border border-border bg-background/85 font-medium text-slate-700 shadow-sm shadow-black/5 transition hover:border-gold/60 hover:bg-gold/10 hover:text-foreground disabled:pointer-events-none disabled:opacity-60 dark:border-white/15 dark:bg-background/60 dark:text-slate-300 dark:hover:text-white",
            variant === "initial"
              ? "min-h-11 px-4 py-2.5 text-center text-sm leading-snug sm:px-5 sm:text-[15px]"
              : "inline-flex items-center px-3 py-1.5 text-left text-[11px] leading-tight [overflow-wrap:anywhere] pointer-coarse:min-h-11 pointer-coarse:py-2 pointer-coarse:text-xs",
          )}
        >
          {item.text}
        </button>
      ))}
    </div>
  );
}

/** The "How do I get here?" answer's map, the one address off this site that is made tappable. */
const MAP_SEARCH = "https://www.google.com/maps/search/?api=1&";

/** Not URL.parse: the older phones this app is built for don't have it. */
function originOf(address: string) {
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

/** This site's own addresses become links; any other address stays as text. */
function linked(text: string) {
  return text.split(/(https?:\/\/[^\s<>"'()]+)/g).map((part, index) => {
    if (index % 2 === 0) return part;
    // A full stop or comma after an address belongs to the sentence.
    const address = part.replace(/[.,!?;:。、]+$/, "");
    if (originOf(address) !== window.location.origin && !address.startsWith(MAP_SEARCH)) return part;
    return (
      <Fragment key={index}>
        {/* The map's address is the resort's name and street again, coded: its site's name says enough. */}
        <a href={address} className="underline underline-offset-2 [overflow-wrap:anywhere]">{address.startsWith(MAP_SEARCH) ? "google.com/maps" : address}</a>
        {part.slice(address.length)}
      </Fragment>
    );
  });
}

/** What can be paid under a reply: the card chat apps get, with the same button. */
function PayCard({ items }: { items: NonNullable<ChatMessage["payCard"]> }) {
  return (
    <div className="mt-2 grid gap-2">
      {items.map((item) => (
        <Card key={item.url} className="gap-2 p-3 text-sm">
          <p className="font-semibold [overflow-wrap:anywhere]">{item.title}</p>
          <ul className="text-xs text-muted-foreground">
            {item.lines.map((line, index) => <li key={index}>{line}</li>)}
          </ul>
          {/* The pay page asks them to confirm; nothing is booked or charged by opening it. */}
          <Button asChild className="min-h-11 w-full">
            <a href={item.url}>{item.label}</a>
          </Button>
        </Card>
      ))}
    </div>
  );
}

function renderMessage(content: string) {
  const lines = content.split("\n");
  return lines.map((line, lineIndex) => (
    <span key={`${line}-${lineIndex}`}>
      {line.split(/(\*\*[^*]+\*\*)/g).map((part, partIndex) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={`${part}-${partIndex}`} className="font-semibold">
            {part.slice(2, -2)}
          </strong>
        ) : (
          <span key={`${part}-${partIndex}`}>{linked(part)}</span>
        ),
      )}
      {lineIndex < lines.length - 1 ? <br /> : null}
    </span>
  ));
}

/** Says a message is still on its way, but only once that takes a second (a weak signal), so a normal send never flickers. */
function SendingNote() {
  const t = useTranslations("Chat");
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 1000);
    return () => window.clearTimeout(timer);
  }, []);
  return slow ? <p role="status" className="mt-1 text-right text-xs text-muted-foreground">{t("sending")}</p> : null;
}

export const ChatMessages = forwardRef<
  HTMLDivElement,
  {
    messages: ChatMessage[];
    resortName: string;
    messageActionCards: ChatMessageActionCard[];
    latestAssistantIndex: number;
    canShowMessageSuggestions: boolean;
    visibleSuggestions: ChatSuggestion[];
    onSuggestionSelect: (suggestion: ChatSuggestion) => void;
    chatInputDisabled: boolean;
    isTyping: boolean;
    initialPrompt: string;
    thinkingLabel: string;
    /** Shown in the typing bubble once the AI has been answering for a while. */
    holdingText?: string;
    mode: "overlay" | "page";
    style?: CSSProperties;
  }
>(function ChatMessages(
  {
    messages,
    resortName,
    messageActionCards,
    latestAssistantIndex,
    canShowMessageSuggestions,
    visibleSuggestions,
    onSuggestionSelect,
    chatInputDisabled,
    isTyping,
    initialPrompt,
    thinkingLabel,
    holdingText,
    mode,
    style,
  },
  ref,
) {
  return (
    <ChatMessageList
      ref={ref}
      contentKey={`${messages.length}-${isTyping}-${visibleSuggestions.map((item) => item.id).join(",")}`}
      asked={messages.filter((message) => message.role === "user").length}
      data-testid="chat-messages"
      role="log"
      aria-label={resortName}
      className={cn(
        "px-5 py-5 md:px-4 md:py-4",
        mode === "page" && "overscroll-contain pb-6",
      )}
      style={style}
    >
      {mode === "page" ? <AnalyticsConsentChoice inline /> : null}
      {messages.length === 0 ? (
        <div
          data-testid="chat-initial-prompts"
          className="mx-auto flex w-full max-w-4xl flex-col items-center px-1 pt-7 text-center sm:pt-10"
        >
          {!isTyping ? (
            <>
              <h2 className="text-xl font-semibold text-foreground sm:text-2xl">
                {initialPrompt}
              </h2>
              <SuggestionChips
                suggestions={visibleSuggestions}
                onSelect={onSuggestionSelect}
                disabled={chatInputDisabled}
                variant="initial"
              />
            </>
          ) : null}
        </div>
      ) : null}
      {messages.map((message, index) => {
        // A reply with something to pay shows that, not a second booking form beside it.
        const actionCard = message.payCard ? ({ type: "none" } as const) : messageActionCards[index] ?? { type: "none" };
        const hasActionCard =
          message.role === "assistant" && (actionCard.type !== "none" || Boolean(message.payCard));
        return (
          <Fragment key={`${message.role}-${index}`}>
            <ChatBubble
              data-chat-role={message.role}
              variant={message.role === "user" ? "sent" : "received"}
              className={
                hasActionCard ? "w-full max-w-[96%] md:max-w-[85%]" : undefined
              }
            >
              {message.role === "assistant" ? (
                <ChatBubbleAvatar />
              ) : null}
              <div className={cn("min-w-0", hasActionCard && "flex-1")}>
                <ChatBubbleMessage
                  variant={message.role === "user" ? "sent" : "received"}
                  className={message.sending ? "opacity-60" : undefined}
                >
                  {renderMessage(message.content)}
                </ChatBubbleMessage>
                {message.sending ? <SendingNote /> : null}
                {message.payCard ? <PayCard items={message.payCard} /> : null}
                {actionCard.type === "booking" ? (
                  <ChatBookingCard context={actionCard.context} />
                ) : null}
                {actionCard.type === "tour" ? (
                  <ChatVillaTourCard propertySlug={actionCard.propertySlug} />
                ) : null}
                {message.role === "assistant" &&
                index === latestAssistantIndex &&
                canShowMessageSuggestions ? (
                  <SuggestionChips
                    suggestions={visibleSuggestions}
                    onSelect={onSuggestionSelect}
                    disabled={chatInputDisabled}
                  />
                ) : null}
              </div>
            </ChatBubble>
            {message.staffReplyNotice ? (
              <p role="status" className="mx-auto my-3 max-w-sm text-center text-xs text-muted-foreground">
                {message.staffReplyNotice}
              </p>
            ) : null}
          </Fragment>
        );
      })}
      {isTyping ? <ChatTypingBubble label={thinkingLabel} holdingText={holdingText} /> : null}
    </ChatMessageList>
  );
});
