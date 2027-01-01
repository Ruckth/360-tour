import { ListChecks, Send, Sparkles } from "lucide-react";
import { MAX_MESSAGE_CHARS, NO_GUIDE } from "convex/shared/staffAssistant";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { ChatBubble, ChatBubbleMessage } from "@/components/ui/chat/chat-bubble";
import { ChatInput } from "@/components/ui/chat/chat-input";
import { Spinner } from "@/components/ui/spinner";
import { knownReasonText, taskText, useCardFormat, type CardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import { refusalOf } from "./ask-ai-errors";
import type { AskAiChange, AskAiTask } from "./ask-ai-types";
import { undoRoleOf } from "./card-state";
import { chatTimeline, openChoices, type ChatItem } from "./chat-timeline";
import { HowToAnswer, warmGuide } from "./HowToAnswer";
import { useAskAiWords, type ChatMessage, type ChatThread } from "./use-ask-ai-chat";

/** Starter chips on an empty chat: a how-to question while guides are on, one per task that has a sample request, then "undo my last change". */
export function starterKeys(tasks: readonly AskAiTask[] | undefined, has: CardFormat["has"], howTo = false): string[] {
  const keys = (tasks ?? []).map((task) => `chat.starters.${task.kind}`).filter(has);
  return [...(howTo ? ["chat.starters.howTo"] : []), ...keys, "chat.starters.undo"];
}

/**
 * Why a message did not send: the chat's own words for a code first (rate limits differ from the cards'), then the
 * cards' (with their aliases, so MAINTENANCE reads as maintenance on), then a generic line.
 */
function chatReasonText(format: CardFormat, error: unknown): string {
  const code = refusalOf(error)?.reasonKey;
  if (code && format.has(`chat.reasons.${code}`)) return format.t(`chat.reasons.${code}`);
  return (code && knownReasonText(format, code)) || format.t("errors.generic");
}

const itemKey = (item: ChatItem) => (item.type === "card" ? `card:${item.change.id}` : `message:${item.message.id}`);

/** What the live region reads for a row that just arrived: the AI's reply or notice, or a new card. Own messages are not read. */
function arrivalText(item: ChatItem, format: CardFormat): string | null {
  if (item.type === "card") {
    const task = taskText(format, item.change.kind, "title");
    const role = undoRoleOf(item.change);
    return format.t("chat.newCard", { title: role ? format.t(`card.titles.${role}`, { title: task }) : task });
  }
  return item.message.role === "assistant" ? `${format.t("chat.label")}: ${messageText(item.message, format)}` : null;
}

type AskAiChatProps = {
  /** The open thread: undefined while it loads, null for a new chat. */
  thread: ChatThread | null | undefined;
  tasks: readonly AskAiTask[] | undefined;
  renderCard: (change: AskAiChange) => ReactNode;
  onSend: (text: string) => Promise<void>;
  onOpenTasks: () => void;
  /** Bumped by the page to move the keyboard to the message box (New chat, whose button is then disabled). */
  focusBox?: number;
};

/**
 * The Ask AI chat: messages, the cards made in it, and the message box. The AI only ever prepares a card; Confirm lives
 * on the card. Messages flow with the page and the box stays pinned to the bottom, above the phone tab bar.
 */
export function AskAiChat({ thread, tasks, renderCard, onSend, onOpenTasks, focusBox = 0 }: AskAiChatProps) {
  const format = useCardFormat();
  const { t } = format;
  const howTo = useStaffAccess().howTo === true;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const conversationId = useId();
  const endRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Each announcement is a new child of the live region, so the same words said twice are read twice.
  const [arrival, setArrival] = useState<{ text: string; count: number }>({ text: "", count: 0 });

  const messages = thread?.messages ?? [];
  const items = useMemo(() => (thread ? chatTimeline(thread.messages, thread.changes) : []), [thread]);
  // The server clears pendingSince when the turn answers, and closes a turn that never does after TURN_STALE_MS, so this
  // follows the server alone: a device clock ahead of or behind the server changes nothing.
  const pending = thread ? thread.pendingSince !== null : false;
  // While the chat list or the thread is still loading, nothing sends: a send then would start a new chat by mistake.
  const busy = sending || pending || thread === undefined;
  const choices = openChoices(messages, busy);
  const empty = thread !== undefined && items.length === 0 && !pending;

  // One guide plays at a time: each is a copy of the app. The newest plays as it arrives; an old chat opens quietly.
  const newestGuide = howTo ? messages.findLast((message) => message.howTo && message.howTo.guide !== NO_GUIDE)?.id : undefined;
  const threadId = thread?.id ?? null;
  const [playing, setPlaying] = useState<{ thread: string | null; newest?: string; id?: string; arrived?: true }>({ thread: threadId, newest: newestGuide });
  if (playing.thread !== threadId) setPlaying({ thread: threadId, newest: newestGuide });
  else if (playing.newest !== newestGuide) setPlaying({ thread: threadId, newest: newestGuide, id: newestGuide, arrived: true });

  const thinking = howTo && (sending || pending);
  useEffect(() => { if (thinking) warmGuide(); }, [thinking]);

  useEffect(() => {
    if (focusBox) inputRef.current?.focus();
  }, [focusBox]);

  // Follow the conversation as it grows (not when a thread first opens, so the page does not jump on load). The end mark
  // sits below the message box: with the page scrolled to it the box is in its own place, not pinned over a new card's
  // Confirm. The newest row counts too: a reply takes the typing row's place, so the count alone would miss it.
  const newest = items.at(-1);
  const shown = { thread: thread?.id ?? null, count: items.length + (pending ? 1 : 0), last: pending ? "typing" : newest ? itemKey(newest) : "" };
  const last = useRef(shown);
  useEffect(() => {
    const before = last.current;
    last.current = shown;
    if (before.thread === shown.thread && (shown.count > before.count || shown.last !== before.last)) {
      // A guide is taller than a phone's screen: start at its answer, not at its end.
      if (newest?.type === "message" && newest.message.id === newestGuide && !pending) listRef.current?.lastElementChild?.scrollIntoView?.({ block: "start" });
      else endRef.current?.scrollIntoView?.({ block: "nearest" });
    }
  });

  // Announce rows that arrive while the thread is open (a reply, a notice, a new card); a thread that opens is read silently.
  const seen = useRef<{ thread: string; keys: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    if (!thread) return;
    const before = seen.current;
    seen.current = { thread: thread.id, keys: new Set(items.map(itemKey)) };
    if (before?.thread !== thread.id) return;
    const said = items.filter((item) => !before.keys.has(itemKey(item))).map((item) => arrivalText(item, format)).filter((line) => line !== null);
    if (said.length) setArrival((current) => ({ text: said.join(" "), count: current.count + 1 }));
  }, [thread, items, format]);

  async function send(value: string, fromBox: boolean) {
    const message = value.trim();
    if (!message || busy) return;
    // A chip goes away once it is used, and Send is disabled while it sends and once the box is empty: keep the
    // keyboard in the message box either way (Enter already has it there).
    if (document.activeElement !== inputRef.current) inputRef.current?.focus();
    setSending(true);
    setError(null);
    try {
      await onSend(message);
      if (fromBox) setText("");
    } catch (failure) {
      setError(chatReasonText(format, failure));
    } finally {
      setSending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(text, true);
  }

  return (
    <div className="@container grid gap-4">
      <p aria-live="polite" aria-atomic="true" className="sr-only">{arrival.count ? <span key={arrival.count}>{arrival.text}</span> : null}</p>
      {thread === undefined ? (
        <p role="status" className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Spinner aria-hidden className="size-4" />{t("page.loading")}</p>
      ) : empty ? (
        <div className="mx-auto grid max-w-md justify-items-center gap-3 px-4 py-8 text-center">
          <span aria-hidden className="grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground"><Sparkles className="size-6" /></span>
          <h2 className="text-lg font-semibold">{t("chat.empty.title")}</h2>
          <p className="text-sm text-muted-foreground">{t("chat.empty.body")}</p>
          <div role="group" aria-label={t("chat.starters.label")} className="flex flex-wrap justify-center gap-2">
            {starterKeys(tasks, format.has, howTo).map((key) => (
              <Button key={key} type="button" variant="secondary" size="sm" className="h-auto min-h-8 max-w-full rounded-full py-1.5 text-start whitespace-normal [overflow-wrap:anywhere] max-sm:min-h-10" disabled={busy} onClick={() => void send(t(key), false)}>
                {t(key)}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <>
        <h2 id={conversationId} className="sr-only">{t("chat.conversation")}</h2>
        {/* A card that takes focus (a new undo card) scrolls clear of the message box pinned below it. */}
        <ol ref={listRef} aria-labelledby={conversationId} className="grid grid-cols-[minmax(0,1fr)] gap-4 [&_[data-change]]:scroll-mb-[calc(var(--admin-tab-bar,0px)+8rem)]">
          {items.map((item) => item.type === "card" ? <ChatRow key={item.change.id} item={item} format={format} renderCard={renderCard} /> : (
            <ChatRow key={item.message.id} item={item} format={format} renderCard={renderCard}>
              {howTo && item.message.howTo ? <HowToAnswer shown={item.message.howTo} plays={item.message.id === playing.id} arrived={item.message.id === playing.id && playing.arrived === true}
                onPlay={() => setPlaying({ thread: threadId, newest: newestGuide, id: item.message.id })} /> : null}
            </ChatRow>
          ))}
          {thread && pending ? <PendingRow threadId={thread.id} format={format} endRef={endRef} /> : null}
        </ol>
        </>
      )}

      {choices.length > 0 ? (
        <div role="group" aria-label={t("chat.choicesLabel")} className="flex flex-wrap gap-2">
          {choices.map((choice) => (
            <Button key={choice} type="button" variant="secondary" size="sm" className="h-auto min-h-8 max-w-full rounded-full py-1.5 text-start whitespace-normal [overflow-wrap:anywhere] max-sm:min-h-10" onClick={() => void send(choice, false)}>
              {choice}
            </Button>
          ))}
        </div>
      ) : null}

      {/* Pinned, except with very large text, where it would cover most of the chat: there it stands at the end. */}
      <form
        onSubmit={submit}
        className="bottom-[var(--admin-tab-bar,0px)] z-10 -mx-4 grid gap-0.5 border-t border-border bg-background/95 px-4 pt-2 backdrop-blur @[14rem]:sticky supports-[backdrop-filter]:bg-background/80 sm:mx-0 sm:px-0"
      >
        {error ? <p id={errorId} role="alert" className="text-sm font-medium text-destructive">{error}</p> : null}
        <div className="flex items-end gap-2">
          <ChatInput
            ref={inputRef}
            value={text}
            maxLength={MAX_MESSAGE_CHARS}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send(text, true);
              }
            }}
            placeholder={t("chat.placeholder")}
            enterKeyHint="send"
            aria-label={t("chat.inputLabel")}
            aria-describedby={error ? errorId : undefined}
          />
          <Button type="submit" size="icon" disabled={busy || !text.trim()} aria-label={t("chat.send")} className="h-12 w-12 shrink-0 rounded-2xl md:h-10 md:w-10 md:rounded-lg">
            {sending ? <Spinner aria-hidden className="text-current" /> : <Send aria-hidden className="size-4" />}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-2">
          <Button type="button" variant="ghost" size="sm" className="-ml-3 max-sm:h-11" onClick={onOpenTasks}>
            <ListChecks aria-hidden className="size-4" />
            {t("page.tasks")}
          </Button>
          <p className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground">{t("chat.disclaimer")}</p>
        </div>
      </form>
      {/* Cancels its own grid gap; its scroll margin keeps the box above the phone tab bar. */}
      <div ref={endRef} aria-hidden className="-mt-4 scroll-mb-[var(--admin-tab-bar,0px)]" />
    </div>
  );
}

function AssistantMark() {
  return (
    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
      <Sparkles className="size-4" />
    </span>
  );
}

/** This close to the end of the chat, in pixels, the page follows the words as they come. Further up, the person is reading. */
const FOLLOWS_WITHIN = 160;

/**
 * The answer being written: dots until its first words, then the words and one dot. It reads them itself, so they redraw this row and
 * not the whole chat. Not announced: the live region reads the finished reply once.
 */
function PendingRow({ threadId, format: { t }, endRef }: { threadId: string; format: CardFormat; endRef: RefObject<HTMLDivElement | null> }) {
  const words = useAskAiWords(threadId);
  useEffect(() => {
    const end = endRef.current;
    if (words && end && end.getBoundingClientRect().bottom - window.innerHeight < FOLLOWS_WITHIN) end.scrollIntoView?.({ block: "nearest" });
  }, [words, endRef]);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)]">
      <ChatBubble>
        <AssistantMark />
        {words ? (
          <ChatBubbleMessage className="whitespace-pre-wrap"><span className="sr-only">{t("chat.typing")} </span>{words}
            {/* Still working: more words, or a look-up, may follow. */}
            <span aria-hidden className="ms-1.5 inline-block size-2 rounded-full bg-current motion-safe:animate-pulse" />
          </ChatBubbleMessage>
        ) : <ChatBubbleMessage isLoading loadingLabel={t("chat.typing")} />}
      </ChatBubble>
    </li>
  );
}

function messageText(message: ChatMessage, format: CardFormat): string {
  return message.notice ? format.t(`chat.notices.${message.notice}`) : message.text;
}

function ChatRow({ item, format, renderCard, children }: { item: ChatItem; format: CardFormat; renderCard: (change: AskAiChange) => ReactNode; /** Shown under the bubble. */ children?: ReactNode }) {
  const { t } = format;
  if (item.type === "card") {
    return (
      <li className="grid gap-1.5">
        {item.fromMenu ? <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><ListChecks aria-hidden className="size-3.5" />{t("page.fromMenu")}</p> : null}
        {renderCard(item.change)}
      </li>
    );
  }
  const { message } = item;
  const mine = message.role === "staff";
  return (
    <li className="grid scroll-mt-4 grid-cols-[minmax(0,1fr)] gap-2">
      <ChatBubble variant={mine ? "sent" : "received"}>
        {mine ? null : <AssistantMark />}
        <ChatBubbleMessage variant={mine ? "sent" : "received"} className={cn("whitespace-pre-wrap", message.notice && "text-muted-foreground")}>
          <span className="sr-only">{t(mine ? "chat.you" : "chat.label")}: </span>
          {messageText(message, format)}
        </ChatBubbleMessage>
      </ChatBubble>
      {children}
    </li>
  );
}
