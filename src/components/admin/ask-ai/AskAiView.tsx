import { ArrowLeft, ListChecks, Lock, Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { reasonText, useCardFormat } from "@/lib/ask-ai/card-format";
import { refusalOf } from "./ask-ai-errors";
import { cn } from "@/lib/utils";
import type { AskAiChange } from "./ask-ai-types";
import { AskAiChat } from "./AskAiChat";
import { cardStateOf } from "./card-state";
import { ChangeCard } from "./ChangeCard";
import { ChatThreads } from "./ChatThreads";
import { TASK_FORMS } from "./forms/task-forms";
import { RecentChanges } from "./RecentChanges";
import { TasksMenu } from "./TasksMenu";
import { useRecordInAddress } from "@/platform/address-state";
import { useAskAiActions, useAskAiChange, useAskAiChanges, useAskAiTasks } from "./use-ask-ai";
import { useAskAiChatActions, useAskAiChatEnabled, useAskAiThread, useAskAiThreads, type ChatThreadSummary } from "./use-ask-ai-chat";

const DAY_MS = 86_400_000;
type Pane = "cards" | "recent";

const SLOW_TICK_MS = 30_000;
const FAST_TICK_MS = 5_000;
/** Within this long of expiring, a pending card's clock ticks fast. */
const EXPIRY_WATCH_MS = 120_000;

/**
 * Keeps `now` current for countdowns, "expired" states and Undo's time limits while the page is open. It ticks every
 * 30 s, every 5 s once a pending card is within 2 minutes of expiring, and once at the moment it expires, so a card
 * flips to Expired on time here instead of staying live until the next tick. `nextExpiry` is the soonest expiry of a
 * pending card (null when none); a new value reschedules the timer, so cards arriving late are watched at once.
 */
function useTick(now: number, setNow: (now: number) => void, nextExpiry: number | null) {
  useEffect(() => {
    const soonest = nextExpiry === null ? Infinity : Math.max(0, nextExpiry - now);
    const delay = Math.min(soonest <= EXPIRY_WATCH_MS ? FAST_TICK_MS : SLOW_TICK_MS, soonest + 50);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [now, nextExpiry, setNow]);
}

/** The soonest expiry among cards that are still waiting at `now`. */
function soonestExpiry(changes: readonly AskAiChange[] | undefined, now: number): number | null {
  let soonest: number | null = null;
  for (const change of changes ?? []) {
    if (change.status === "pending" && change.expiresAt > now && (soonest === null || change.expiresAt < soonest)) soonest = change.expiresAt;
  }
  return soonest;
}

/**
 * The cards on the page, oldest first: those still waiting for a decision or running (by the clock, so a card that
 * expired or stalled is not kept), and anything from the last day. Older changes stay in Recent changes.
 */
export function columnCards(changes: readonly AskAiChange[], now: number): AskAiChange[] {
  return changes
    .filter((change) => {
      const state = cardStateOf(change, now);
      return state === "approval-requested" || state === "running" || change.createdAt >= now - DAY_MS;
    })
    .sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * With the chat on, this owner's cards that are in no chat but still need a decision or are running (a Tasks-menu card
 * made before the chat was switched on, or while the chat list was loading), oldest first, so they stay reachable.
 * Other owners' cards have no buttons for this person; they stay in Recent changes.
 */
function cardsOutsideChats(changes: readonly AskAiChange[], now: number): AskAiChange[] {
  return changes
    .filter((change) => change.mine && !change.threadId && ["approval-requested", "running"].includes(cardStateOf(change, now)))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** The chat to reopen when the page opens: the latest one, while it was active in the last day. */
export function recentThreadId(threads: readonly ChatThreadSummary[], now: number): string | null {
  const [latest] = threads;
  return latest && latest.updatedAt >= now - DAY_MS ? latest.id : null;
}

/**
 * Ask AI (owners only): rare jobs that have no screen. Every change shows a server-built confirmation card first; nothing
 * runs until the same person presses Confirm, and each card says how to take it back. Cards come from the chat (the AI
 * can only prepare them) or from the Tasks menu. The chat shows only when ASK_AI_ENABLED=1; otherwise the page is the
 * cards alone.
 */
export function AskAiView() {
  const access = useStaffAccess();
  if (!access.capabilities.manageTeam) return <OwnersOnly />;
  return <AskAiPage />;
}

function OwnersOnly() {
  const { t } = useCardFormat();
  return (
    <div className="mx-auto grid w-full max-w-xl gap-2 px-4 py-10 text-center">
      <Lock aria-hidden className="mx-auto size-6 text-muted-foreground" />
      <h2 className="text-lg font-semibold">{t("page.ownersOnlyTitle")}</h2>
      <p className="text-sm text-muted-foreground">{t("page.ownersOnlyBody")}</p>
    </div>
  );
}

function AskAiPage() {
  const { t } = useCardFormat();
  const [now, setNow] = useState(() => Date.now());
  const { changes, canLoadMore, loadingMore, loadMore } = useAskAiChanges(now);
  // undefined until the server says whether the chat is on, so neither layout flashes first.
  const chatStatus = useAskAiChatEnabled();
  const chatOn = chatStatus === true;
  const chat = useAskAiChatActions();
  const threadList = useAskAiThreads(chatOn);
  const { threads } = threadList;
  // null: a new chat. Until the person picks one, the latest recent chat (undefined while the list loads).
  // A past chat picked from the list stays in the address (`?thread=`).
  const record = useRecordInAddress("thread");
  const [threadChoice, setThreadChoice] = useState<{ id: string | null } | null>(null);
  // Back took the chat out of the address.
  const [recorded, setRecorded] = useState(record.id);
  if (recorded !== record.id) {
    setRecorded(record.id);
    if (!record.id && threadChoice?.id === recorded) setThreadChoice(null);
  }
  // Bumped to move the keyboard to the message box (after New chat, whose button is then disabled).
  const [boxFocus, setBoxFocus] = useState(0);
  const chosen = record.id ? { id: record.id } : threadChoice;
  const opened = !chatOn ? null : chosen ? chosen.id : threads && recentThreadId(threads, now);
  const asked = useAskAiThread(opened ?? null, now);
  // A linked chat that is gone or somebody else's: one sentence, over a new chat.
  const linkRefused = chatOn && Boolean(record.id) && asked === null;
  const threadId = linkRefused ? null : opened;
  const thread = linkRefused ? null : asked;
  useTick(now, setNow, soonestExpiry([...(changes ?? []), ...(thread?.changes ?? [])], now));
  const tasks = useAskAiTasks();
  const actions = useAskAiActions();
  const [pane, setPane] = useState<Pane>("cards");
  const [menu, setMenu] = useState<{ open: boolean; editing: AskAiChange | null }>({ open: false, editing: null });
  const [focusId, setFocusId] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const viewing = useAskAiChange(viewingId, now);
  const format = useCardFormat();
  // Where "Back" returns to: the pane, the button that opened the change, and the card that button was on (a chat
  // card's button is drawn again when the chat comes back, so focus finds it there).
  const returnTo = useRef<{ pane: Pane; opener: HTMLElement | null; card: string | null }>({ pane: "cards", opener: null, card: null });
  const refocusOpener = useRef(false);
  const menuOpen = useRef(false);
  useEffect(() => {
    menuOpen.current = menu.open;
  }, [menu.open]);
  // With the chat on, the column is the chat; a change opened from Recent changes shows on its own.
  const cards = changes ? (chatOn ? [] : columnCards(changes, now)) : undefined;
  const outside = chatOn && changes ? cardsOutsideChats(changes, now) : [];
  const clearFocus = useCallback(() => setFocusId(null), []);

  function openMenu(editing: AskAiChange | null) {
    setPageError(null);
    setMenu({ open: true, editing });
  }

  /** A card was made (or an undo prepared): show the cards and move focus to it once it arrives. */
  function showCard(id: string) {
    setPane("cards");
    setFocusId(id);
  }

  /**
   * Shows one change (the newest undo or redo of an undone or put-back change) on top of the cards, whatever its age. A
   * link on the opened change itself moves along its chain; Back still returns to where the first one was opened.
   */
  function openChange(id: string, opener: HTMLElement) {
    if (viewingId === null) returnTo.current = { pane, opener, card: opener.closest<HTMLElement>('[role="group"][data-change]')?.dataset.change ?? null };
    setViewingId(id);
    setFocusId(id);
    setPane("cards");
  }

  /** Closes the opened change: back to the pane it came from, with focus on the button that opened it. */
  function closeChange() {
    refocusOpener.current = true;
    setViewingId(null);
    setPane(returnTo.current.pane);
  }
  useEffect(() => {
    if (viewingId === null && refocusOpener.current) {
      refocusOpener.current = false;
      const { opener, card } = returnTo.current;
      (opener?.isConnected ? opener : card ? document.querySelector<HTMLElement>(`[role="group"][data-change="${CSS.escape(card)}"] [data-opens]`) : null)?.focus();
    }
  }, [viewingId, pane]);

  /**
   * The open chat, or a new one, for a card from the Tasks menu or an undo while the chat is on. While the chat list
   * is still loading it is none (null): the card is made outside any chat and shows under "Not in a chat".
   */
  async function chatThreadId() {
    if (threadId === undefined) return null;
    const id = threadId ?? (await chat.newThread());
    setThreadChoice({ id });
    return id;
  }
  function openThread(id: string | null) {
    setThreadChoice({ id });
    if (id) record.open(id);
    else record.close();
    setViewingId(null);
    setPane("cards");
    // New chat disables its own button, which would drop focus to the page: start typing instead.
    if (id === null) setBoxFocus((count) => count + 1);
  }

  async function prepare(kind: string, args: unknown, editedFrom?: string) {
    // With the chat on, the card goes into the open chat; an edit stays in the edited card's chat (the server finds it).
    showCard(chatOn
      ? await chat.prepareIn(editedFrom ? null : await chatThreadId(), kind, args, editedFrom)
      : await actions.prepare(kind, args, editedFrom));
  }
  /**
   * A card prepared from the Tasks menu. The menu shows a refusal itself while it is open; if it was closed while the
   * call was out, the page says it. (Ask again and Undo fail on their own card, so they never come through here.)
   */
  async function prepareFromMenu(kind: string, args: unknown, editedFrom?: string) {
    try {
      await prepare(kind, args, editedFrom);
    } catch (failure) {
      if (!menuOpen.current) {
        const refusal = refusalOf(failure);
        setPageError(refusal ? reasonText(format, refusal) : format.t("errors.generic"));
      }
      throw failure;
    }
  }
  async function undo(change: AskAiChange) {
    showCard(chatOn ? await chat.prepareUndoIn(await chatThreadId(), change.id) : await actions.prepareUndo(change.id));
  }
  async function sendMessage(text: string) {
    setThreadChoice({ id: await chat.send(threadId ?? null, text) });
  }
  async function askAgain(change: AskAiChange) {
    if (change.undoOf) return undo({ ...change, id: change.undoOf });
    return prepare(change.kind, change.args);
  }

  function renderCard(change: AskAiChange) {
    return (
      <ChangeCard
        key={change.id}
        change={change}
        now={now}
        autoFocus={focusId === change.id}
        onFocused={clearFocus}
        onConfirm={(typed) => actions.confirm(change.id, typed)}
        onCancel={(reason) => actions.cancel(change.id, reason)}
        onUndo={() => undo(change)}
        onEdit={change.kind in TASK_FORMS ? () => openMenu(change) : undefined}
        onAskAgain={() => askAgain(change)}
        onOpen={openChange}
      />
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">{t("page.subtitle")}</p>
        <StatusBadge tone="neutral" label={t("page.ownerOnly")} />
        {chatOn ? (
          <ChatThreads
            threads={threads}
            currentId={threadId ?? null}
            now={now}
            canLoadMore={threadList.canLoadMore}
            loadingMore={threadList.loadingMore}
            onLoadMore={threadList.loadMore}
            onOpen={openThread}
            threadHref={record.href}
            onNew={() => openThread(null)}
          />
        ) : chatStatus === false ? (
          <Button type="button" variant="ghost" size="sm" className="max-sm:-ml-3 max-sm:h-11 sm:-mr-3" onClick={() => openMenu(null)}>
            <ListChecks aria-hidden className="size-4" />
            {t("page.tasks")}
          </Button>
        ) : null}
      </div>

      {linkRefused ? <p role="status" className="text-sm text-muted-foreground">{t("chat.gone")}</p> : null}

      {pageError ? (
        <p role="alert" className="flex items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive">
          <span className="min-w-0 [overflow-wrap:anywhere]">{pageError}</span>
          <Button type="button" variant="ghost" size="sm" className="-my-1 shrink-0 max-sm:h-10" onClick={() => setPageError(null)}>{t("page.dismiss")}</Button>
        </p>
      ) : null}

      <div role="group" aria-label={t("page.panes")} className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 lg:hidden">
        {(["cards", "recent"] as const).map((value) => (
          <Button
            key={value}
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={pane === value}
            onClick={() => setPane(value)}
            className={cn("h-auto min-h-9 min-w-0 whitespace-normal px-1 py-1.5 leading-snug text-muted-foreground [overflow-wrap:anywhere] max-sm:min-h-10", pane === value && "bg-background text-foreground hover:bg-background")}
          >
            {t(value === "cards" && chatOn ? "page.pane.chat" : `page.pane.${value}`)}
          </Button>
        ))}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <section aria-label={t(chatOn ? "page.pane.chat" : "page.cardsLabel")} className={cn("min-w-0", pane !== "cards" && "max-lg:hidden")}>
          {chatOn && !viewingId ? (
            <div className="grid gap-5">
              {outside.length ? (
                <section aria-labelledby="ask-ai-outside-title" className="grid gap-3">
                  <div className="grid gap-0.5">
                    <h2 id="ask-ai-outside-title" className="flex items-center gap-1.5 text-sm font-semibold"><ListChecks aria-hidden className="size-4 text-muted-foreground" />{t("chat.outside.title")}</h2>
                    <p className="text-xs text-muted-foreground">{t("chat.outside.body")}</p>
                  </div>
                  <ol className="grid gap-4">
                    {outside.map((change) => <li key={change.id} className="grid">{renderCard(change)}</li>)}
                  </ol>
                </section>
              ) : null}
              <AskAiChat
                thread={threadId === undefined ? undefined : thread}
                tasks={tasks}
                renderCard={renderCard}
                onSend={sendMessage}
                onOpenTasks={() => openMenu(null)}
                focusBox={boxFocus}
              />
            </div>
          ) : cards === undefined || chatStatus === undefined ? (
            <p role="status" className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Spinner aria-hidden className="size-4" />{t("page.loading")}</p>
          ) : cards.length === 0 && !viewingId ? (
            <div className="mx-auto grid max-w-md justify-items-center gap-2 px-4 py-10 text-center">
              <span aria-hidden className="grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground"><Sparkles className="size-6" /></span>
              <h2 className="text-lg font-semibold">{t("page.empty.title")}</h2>
              <p className="text-sm text-muted-foreground">{t("page.empty.body")}</p>
              <Button type="button" className="mt-1" onClick={() => openMenu(null)}>
                <ListChecks aria-hidden className="size-4" />
                {t("page.empty.cta")}
              </Button>
            </div>
          ) : (
            <ol className="grid gap-5">
              {viewingId ? (
                <li className="grid gap-1.5">
                  <Button type="button" variant="ghost" size="sm" className="justify-self-start max-sm:h-10" onClick={closeChange}>
                    <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
                    {t("tasks.back")}
                  </Button>
                  {viewing ? renderCard(viewing) : viewing === undefined ? <Spinner aria-label={t("page.loading")} className="size-4" /> : null}
                </li>
              ) : null}
              {cards.filter((change) => change.id !== viewingId).map((change) => (
                <li key={change.id} className="grid gap-1.5">
                  {change.source === "menu" && !change.undoOf ? (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><ListChecks aria-hidden className="size-3.5" />{t("page.fromMenu")}</p>
                  ) : null}
                  {renderCard(change)}
                </li>
              ))}
            </ol>
          )}
        </section>

        <div className={cn("min-w-0 lg:sticky lg:top-4", pane !== "recent" && "max-lg:hidden")}>
          <RecentChanges changes={changes} now={now} loading={loadingMore} canLoadMore={canLoadMore} onLoadMore={loadMore} onUndo={undo} onOpen={openChange} />
        </div>
      </div>

      <TasksMenu
        open={menu.open}
        editing={menu.editing}
        tasks={tasks}
        onOpenChange={(open) => setMenu((current) => ({ open, editing: open ? current.editing : null }))}
        onPrepare={prepareFromMenu}
      />
    </div>
  );
}
