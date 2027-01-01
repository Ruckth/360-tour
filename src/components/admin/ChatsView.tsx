import {
  type SessionStatus,
  type EmptyChatFilter,
  statusTabs,
  statusOptions,
  type InboxStateFilter,
  type InboxQueue,
  queueTabs,
  queueParams,
  adminStatusOptions,
  adminStatusTabs,
  emptyFilterOptions,
  channelFilterOptions,
  assignmentOptions,
  assignmentTabs,
  type AssignmentFilter,
  CHATS_PAGE,
  FILTER_DEFAULTS,
  readOption,
  dateTimeInputToMillis,
  dateTimeBadgeLabel,
  emptyFilterLabel,
  channelFilterLabel,
} from "./admin-chat-filters";
import { ChatQualityPanel } from "./ChatQualityPanel";
import { SmsFollowUpDialog } from "./SmsFollowUpDialog";
import { CHAT_SHORTCUT_KEYS, CHAT_SHORTCUTS, Kbd } from "./chat-shortcuts";
import { useSafeQueueCounts } from "./waiting-chats";
import { CheckCheck, ChevronRight, Filter, Search } from "lucide-react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { MAX_ADMIN_REPLY_LENGTH } from "convex/shared/adminReply";
import { isChatSessionActive, withLastSeen } from "convex/shared/chatPresence";
import { Toast, useToast } from "@/components/ui/toast";
import { useMayBook } from "@/components/admin/may-book";
import { useAdminNav } from "@/components/admin/staff-access";
import { useKeepAfterClose } from "@/shared/convex/kept-queries";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useMutation, usePaginatedQuery, useQueries } from "convex/react";
import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";
import { RemovableBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { MoreMenu } from "@/components/ui/more-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { AdminDateTimeFilterField } from "@/components/admin/AdminDateTimeFilterField";
import { AdminSessionActions } from "@/components/admin/AdminSessionActions";
import { AdminSessionDetail, chronologicalTranscriptMessages } from "@/components/admin/AdminSessionDetail";
import { LinePushQuotaView, useLinePushQuota } from "@/components/admin/LinePushQuotaNotice";
import { BusinessFactFormDialog, type FactFormTarget } from "@/components/admin/BusinessFactFormDialog";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { sourceLabel } from "@/components/admin/labels";
import { TONES } from "@/components/admin/status-tones";
import { useAdminChatNavigation } from "./useAdminChatNavigation";
import { useAdminReplyComposer } from "@/components/admin/useAdminReplyComposer";
import { useAiTurnAssist } from "@/components/admin/AiTurnAssist";
import type { AdminFactProperty } from "@/components/admin/business-facts-form";
import {
  ChannelIcon,
  plainText,
  relativeTime,
  truncate,
  visitorLabel,
  latestColleagueReply,
  replyWindowOver,
} from "@/components/admin/admin-chat-format";
import type {
  AdminMessage,
  AdminSession,
  SessionChannelFilter,
  SessionDetailResult,
  SessionListResult,
  TranscriptPaginationResult,
} from "@/components/admin/admin-chat-types";
import { keepFocusOnClose } from "@/lib/focus-return";
import { shortcutKey } from "@/lib/keyboard";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";
import Link from "@/platform/link";
import { opensInPlace } from "@/platform/href";
import { firstName, useTabTitle } from "@/lib/react/use-tab-title";

const PRESENCE_CLOCK_MS = 10_000;

function usePresenceClock(intervalMs = PRESENCE_CLOCK_MS) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const update = () => setNow(Date.now());
    const interval = window.setInterval(update, intervalMs);

    function handleVisibilityChange() {
      if (document.visibilityState === "visible") update();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [intervalMs]);

  return now;
}

/** "Live now" follows the guests' heartbeats and the local clock, so the queries don't resubscribe on every presence tick. */
function withLivePresence<T extends AdminSession>(session: T, now: number, lastSeen: ReadonlyMap<string, number>): T {
  const seen = withLastSeen(session, lastSeen.get(session._id)), isActive = isChatSessionActive(seen, now);
  return seen.isActive === isActive ? seen : { ...seen, isActive };
}

/** `undefined` until the browser has answered, so neither layout is assumed on first paint. */
function useMediaQuery(query: string) {
  const [matches, setMatches] = useState<boolean>();

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}

/** The last defined value for this `resetKey`; a new key starts again from the current value. */
function useLatestDefined<T>(value: T | undefined, resetKey: string) {
  // Defined values must retain identity between updates, as Convex query results do.
  const [latest, setLatest] = useState<{ resetKey: string; value: T | undefined }>({ resetKey, value });
  const next = value !== undefined ? value : latest.resetKey === resetKey ? latest.value : undefined;
  if (latest.resetKey !== resetKey || latest.value !== next) setLatest({ resetKey, value: next });
  return next;
}

// Loaded when staff first press Book: the booking form is not part of reading chats.
const ChatBooking = lazy(() => import("@/components/admin/ChatBooking"));
const ChatFreeTimes = lazy(() => import("@/components/admin/ChatFreeTimes"));

type ToolDialog = "quality" | "sms" | "shortcuts";

export function ChatsView() {
  const now = usePresenceClock();
  const presenceMinute = Math.floor(now / 60_000) * 60_000;
  const largeViewport = useMediaQuery("(min-width: 1024px)");
  const isLargeViewport = largeViewport === true;
  const { sessionHref, searchParams, isCurrentQuery, selectedSessionId, updateChatParams, selectSession, openQueueSession, closeQueueSession, restoreQueueFocus } = useAdminChatNavigation(largeViewport === false);
  const adminStatus = readOption(searchParams.get("state"), adminStatusOptions, FILTER_DEFAULTS.state);
  // Older Done links omitted activity because All used to be the default.
  const status = readOption(
    searchParams.get("view"),
    statusOptions,
    adminStatus === "open" ? FILTER_DEFAULTS.view : "all",
  );
  const emptyFilter = readOption(searchParams.get("empty"), emptyFilterOptions, FILTER_DEFAULTS.empty);
  const channelFilter = readOption(searchParams.get("channel"), channelFilterOptions, FILTER_DEFAULTS.channel);
  const assignment = readOption(searchParams.get("assignment"), assignmentOptions, FILTER_DEFAULTS.assignment);
  const messageStartAt = searchParams.get("from") ?? "";
  const messageEndAt = searchParams.get("to") ?? "";
  const setStatus = (value: SessionStatus) => updateChatParams({ view: value });
  const setAdminStatus = (value: InboxStateFilter) => updateChatParams({ state: value, view: "all" });
  const queue: InboxQueue = adminStatus !== "open" ? "done" : status === "needs_reply" ? "waiting" : "open";
  const setQueue = (value: InboxQueue) => updateChatParams(queueParams(value));
  const setEmptyFilter = (value: EmptyChatFilter) => updateChatParams({ empty: value });
  const setChannelFilter = (value: SessionChannelFilter) => updateChatParams({ channel: value });
  const setAssignment = (value: AssignmentFilter) => updateChatParams({ assignment: value });
  const setMessageStartAt = (value: string) => updateChatParams({ from: value });
  const setMessageEndAt = (value: string) => updateChatParams({ to: value });
  // Typing stays local; the URL follows after a short pause.
  const urlSearchQuery = searchParams.get("q") ?? "";
  const [searchQuery, setSearchQuery] = useState(urlSearchQuery);
  const lastWrittenSearchQuery = useRef(urlSearchQuery);
  const [pageCursors, setPageCursors] = useState<Array<string | null>>([null]);
  const [pageDepth, setPageDepth] = useState(1);
  const [retryKeys, setRetryKeys] = useState<Record<number, string>>({});
  const [incomingSessionId, setIncomingSessionId] = useState(() =>
    !searchParams.has("view") && !searchParams.has("state") ? selectedSessionId : null,
  );
  // Saved answers are retired: a guest question can seed a draft business fact instead.
  const [factTarget, setFactTarget] = useState<FactFormTarget | null>(null);
  // Read without throwing: a failure here must not replace the whole page.
  const factProperties = useQueryStatus(api.catalog.properties.adminList, factTarget ? {} : "skip").data as
    | AdminFactProperty[]
    | undefined;
  const settleGuestMessageMutation = useMutation(api.messaging.adminChat.settleGuestMessage);
  const pages = useAdminNav(), mayBook = useMayBook(), canBook = pages.some((page) => page.href === "/admin/hotel"), canSendTimes = mayBook && pages.some((page) => page.href === "/admin/staff/calendar");
  const [booking, setBooking] = useState<AdminSession | null>(null), [times, setTimes] = useState<Id<"conversations"> | null>(null);
  /** Offered, never sent: it waits in the reply box for staff to read, below what they typed, where the box then stands. */
  const offerWords = (words: string) => {
    const typed = reply.draft.trim(), draft = [typed, words].filter(Boolean).join("\n\n");
    if (draft.length > MAX_ADMIN_REPLY_LENGTH) return false;
    reply.setDraft(draft);
    if (typed) requestAnimationFrame(() => { for (const id of ["admin-reply-desktop", "admin-reply-mobile"]) { const box = document.getElementById(id); if (box) box.scrollTop = box.scrollHeight; } });
    return true;
  };
  // Another chat: what was open for the one before doesn't come back with it.
  if (times && times !== selectedSessionId) setTimes(null);
  const toast = useToast();
  // The ref guards repeat clicks and `e` before React commits; the state drives the buttons.
  const settlingRef = useRef(new Set<Id<"messages">>());
  const [settlingMessageIds, setSettlingMessageIds] = useState<ReadonlySet<Id<"messages">>>(() => new Set());
  const [settleError, setSettleError] = useState<string | null>(null);
  // Who was just marked No reply needed, confirmed briefly in the list once the next chat opens.
  const [cleared, setCleared] = useState<string | null>(null);
  useEffect(() => {
    if (!cleared) return;
    const timeout = window.setTimeout(() => setCleared(null), 6000);
    return () => window.clearTimeout(timeout);
  }, [cleared]);
  const trimmedSearchQuery = searchQuery.trim();
  const parsedMessageStartAt = dateTimeInputToMillis(messageStartAt, "start");
  const parsedMessageEndAt = dateTimeInputToMillis(messageEndAt, "end");
  const invalidMessageDateRange =
    typeof parsedMessageStartAt === "number" &&
    typeof parsedMessageEndAt === "number" &&
    parsedMessageStartAt > parsedMessageEndAt;
  const filterResetKey = [
    status,
    adminStatus,
    urlSearchQuery.trim(),
    emptyFilter,
    channelFilter,
    assignment,
    messageStartAt,
    messageEndAt,
  ].join(":");
  // A new filter starts again from the first page.
  const [pagedFilterKey, setPagedFilterKey] = useState(filterResetKey);
  if (pagedFilterKey !== filterResetKey) {
    setPagedFilterKey(filterResetKey);
    setPageCursors([null]);
    setPageDepth(1);
    setRetryKeys({});
  }
  const queueCounts = useSafeQueueCounts();
  const queryText = urlSearchQuery.trim();
  // A search looks through every chat, finished ones too. A filter someone chose in the panel still applies.
  const listStatus: SessionStatus = queryText && status !== "active" && status !== "inactive" ? "all" : status;
  const listState: InboxStateFilter | "all" = queryText && adminStatus !== "resolved" && adminStatus !== "archived" ? "all" : adminStatus;
  const listRequests = useMemo(() => Object.fromEntries(
    (invalidMessageDateRange ? [] : pageCursors).map((cursor, index) => [String(index), {
      query: api.messaging.adminChat.listSessions,
      args: {
        paginationOpts: { numItems: CHATS_PAGE, cursor },
        ...(retryKeys[index] ? { retryKey: retryKeys[index] } : {}),
        status: listStatus,
        adminStatus: listState,
        empty: emptyFilter,
        channel: channelFilter,
        ...(assignment === "all" ? {} : { assignment }),
        ...(queryText ? { searchQuery: queryText } : {}),
        ...(parsedMessageStartAt === undefined ? {} : { messageStartAt: parsedMessageStartAt }),
        ...(parsedMessageEndAt === undefined ? {} : { messageEndAt: parsedMessageEndAt }),
        ...(status === "active" || status === "inactive" ? { now: presenceMinute } : {}),
      },
    }]),
  ), [invalidMessageDateRange, pageCursors, retryKeys, status, listStatus, listState, emptyFilter, channelFilter, assignment, queryText, parsedMessageStartAt, parsedMessageEndAt, presenceMinute]);
  const listResults = useQueries(listRequests) as Record<string, SessionListResult | Error | undefined>;
  const firstPage = listResults["0"];
  const heartbeats = useQueryStatus(api.messaging.adminChat.lastSeen, {}).data;
  const lastSeen = useMemo(() => new Map<string, number>(heartbeats?.map((row) => [row.sessionId, row.lastSeenAt])), [heartbeats]);
  // The queue they leave is there at once when they come back.
  useKeepAfterClose(api.messaging.adminChat.listSessions, [listRequests["0"]?.args ?? "skip"]);
  const { sessions, lastPage, failedPage, replacementCursors, loadingOlder } = useMemo(() => {
    const loadedPages: SessionListResult[] = [];
    let failedPage: number | undefined;
    let replacementCursors: Array<string | null> | undefined;
    // A later page is valid only while its input matches the preceding live boundary.
    for (let index = 0; index < pageCursors.length; index++) {
      const page = listResults[String(index)];
      if (page instanceof Error) {
        failedPage = index;
        break;
      }
      if (!page) break;
      loadedPages.push(page);
      const next = page.continueCursor ?? page.nextCursor ?? null;
      if (page.isDone || !next) {
        if (index + 1 < pageCursors.length) replacementCursors = pageCursors.slice(0, index + 1);
        break;
      }
      if (next !== pageCursors[index + 1]) {
        if (index + 1 < pageDepth) replacementCursors = [...pageCursors.slice(0, index + 1), next];
        break;
      }
    }
    const byId = new Map<Id<"conversations">, AdminSession>();
    for (const page of loadedPages) {
      for (const session of page.sessions) {
        if (!byId.has(session._id)) byId.set(session._id, withLivePresence(session, now, lastSeen));
      }
    }
    return {
      sessions: [...byId.values()],
      lastPage: loadedPages.at(-1),
      failedPage,
      replacementCursors,
      loadingOlder: failedPage === undefined && (
        replacementCursors !== undefined || loadedPages.length < pageCursors.length
      ),
    };
  }, [listResults, pageCursors, pageDepth, now, lastSeen]);
  useEffect(() => {
    if (!replacementCursors) return;
    let live = true;
    queueMicrotask(() => {
      if (live) setPageCursors(current => current === pageCursors ? replacementCursors : current);
    });
    return () => { live = false; };
  }, [pageCursors, replacementCursors]);
  // "Try again" drops the subscription for one tick, so the chat is read afresh.
  const [rereading, setRereading] = useState(false);
  const detailRead = useQueryStatus(
    api.messaging.adminChat.getSessionDetail,
    selectedSessionId && !rereading ? { sessionId: selectedSessionId } : "skip",
  );
  const detailFailed = detailRead.status === "error";
  const liveSessionDetail = detailRead.data as SessionDetailResult | null | undefined;
  // A chat that cannot be read is not asked for its messages either: that read would replace the page.
  const transcriptPagination = usePaginatedQuery(
    api.messaging.adminChat.listTranscriptMessages,
    selectedSessionId && !rereading && !detailFailed ? { sessionId: selectedSessionId } : "skip",
    { initialNumItems: 10 },
  ) as TranscriptPaginationResult;
  const sessionDetail = useLatestDefined(liveSessionDetail, selectedSessionId ?? "none");
  const transcriptMessages = useMemo(
    () => chronologicalTranscriptMessages(transcriptPagination.results),
    [transcriptPagination.results],
  );
  const replyOver = replyWindowOver(sessionDetail?.replyWindow, now);
  const reply = useAdminReplyComposer(selectedSessionId, sessionDetail?.session.latestGuestMessageId,
    { newestAt: transcriptMessages.at(-1)?.timestamp, colleagueReply: latestColleagueReply(transcriptMessages) });
  const unqualifiedDeepLink =
    Boolean(selectedSessionId) &&
    incomingSessionId === selectedSessionId &&
    !searchParams.has("view") &&
    !searchParams.has("state");
  // Once the URL names a queue (or another chat), the incoming deep link is spent.
  if (!unqualifiedDeepLink && incomingSessionId) setIncomingSessionId(null);
  useEffect(() => {
    // Links from staff alerts and Missing Information have no queue. Open their actual conversation.
    if (!unqualifiedDeepLink || !sessionDetail?.session || !isCurrentQuery(searchParams.toString()))
      return;
    const selectedStatus = sessionDetail.session.adminStatus ?? "open";
    if (selectedStatus === "open" && sessionDetail.session.needsReply) {
      // Consume a Waiting link once. Later live replies must stay in the chosen queue.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- gated on the in-flight navigation ref, which render can't read
      setIncomingSessionId(null);
      return;
    }
    // Keep the incoming transcript visible until the matching queue URL commits.
    updateChatParams({
      view: selectedStatus === "open" && sessionDetail.session.inboxState === "processing" ? "in_progress" : "all",
      state: selectedStatus === "open" ? "open" : "done",
      session: selectedSessionId,
    });
  }, [incomingSessionId, unqualifiedDeepLink, sessionDetail, searchParams, selectedSessionId, updateChatParams, isCurrentQuery]);
  const loadingSessions = !invalidMessageDateRange && firstPage === undefined;
  const loadingTranscript =
    Boolean(selectedSessionId) &&
    (sessionDetail === undefined || transcriptPagination.status === "LoadingFirstPage") &&
    transcriptMessages.length === 0;
  const selectedSession = useMemo(() => {
    const candidate =
      (sessionDetail?.session && sessionDetail.session._id === selectedSessionId ? withLivePresence(sessionDetail.session, now, lastSeen) : null) ??
      sessions.find((session) => session._id === selectedSessionId);
    if (!candidate) return null;
    if (unqualifiedDeepLink || queryText || candidate.inboxState) return candidate;
    const candidateStatus = candidate.adminStatus ?? "open";
    if (adminStatus === "done" ? candidateStatus === "open" : candidateStatus !== adminStatus) return null;
    if (status === "needs_reply" && !candidate.needsReply && !reply.pending) return null;
    return candidate;
  }, [
    selectedSessionId,
    sessions,
    sessionDetail,
    now,
    lastSeen,
    adminStatus,
    status,
    unqualifiedDeepLink,
    queryText,
    reply.pending,
  ]);

  // Only a name the guest gave: a label made of their email, handle or channel says nothing (465).
  useTabTitle(selectedSession && visitorLabel(selectedSession) === selectedSession.visitorName?.trim() ? firstName(selectedSession.visitorName) : null);
  const isLine = selectedSession?.channel === "line";
  const lineQuota = useLinePushQuota(isLine, selectedSession?._id);
  const aiAssist = useAiTurnAssist({ session: selectedSession, messages: transcriptMessages, composer: reply,
    inputIds: ["admin-reply-desktop", "admin-reply-mobile"] });

  function sendAdminReply() {
    // The transcript stays on screen while the backend moves the conversation to its new queue.
    return reply.send(() => {
      if (isLine) lineQuota.refresh();
    }, transcriptMessages.at(-1)?._id);
  }

  async function settleGuestMessage(session: AdminSession, messageId: Id<"messages">, onSettled?: () => void) {
    const sessionId = session._id;
    if (session.inboxReason === "sending" || (sessionId === selectedSessionId && reply.pending)) return;
    if (settlingRef.current.has(messageId)) return;
    settlingRef.current.add(messageId);
    setSettlingMessageIds(new Set(settlingRef.current));
    setSettleError(null);
    try {
      const discard = sessionId === selectedSessionId ? await reply.prepareDiscard() : undefined;
      if (discard === null) return;
      await settleGuestMessageMutation({ sessionId, messageId, expectedAssignedEmail: session.assignedAdminEmail ?? null });
      discard?.();
      onSettled?.();
    } catch (error) {
      setSettleError(errorText(error, "Unable to mark the message as settled."));
    } finally {
      settlingRef.current.delete(messageId);
      setSettlingMessageIds(new Set(settlingRef.current));
    }
  }

  function handleNextPage() {
    const nextCursor = lastPage?.continueCursor ?? lastPage?.nextCursor ?? null;
    if (!nextCursor || lastPage?.isDone) return;
    setPageDepth(pageCursors.length + 1);
    setPageCursors(current => current.includes(nextCursor) ? current : [...current, nextCursor]);
  }

  const detailProps = {
    canLoadOlderMessages: transcriptPagination.status === "CanLoadMore",
    facebookEvents: sessionDetail?.facebookEvents,
    instagramEvents: sessionDetail?.instagramEvents,
    lineEvents: sessionDetail?.lineEvents,
    whatsappEvents: sessionDetail?.whatsappEvents,
    loadOlderMessages: () => transcriptPagination.loadMore(20),
    loadingTranscript,
    loadingOlderMessages: transcriptPagination.status === "LoadingMore",
    messages: transcriptMessages,
    now,
    selectedSession,
    replyDraft: reply.draft,
    onBook: canBook && selectedSession ? () => setBooking(selectedSession) : undefined,
    // No reply box, nothing to put them in: the follow-up under it is for other words.
    onFreeTimes: canSendTimes && selectedSession && !replyOver ? () => setTimes(selectedSession._id) : undefined,
    onReplyDraftChange: reply.setDraft,
    onSendReply: sendAdminReply,
    replyPending: reply.pending,
    sendingReply: reply.sending,
    replyError: reply.error,
    replyStatus: reply.status,
    replyWindow: sessionDetail?.replyWindow,
    composerNotice:
      selectedSession?.channel === "line" ? (
        <LinePushQuotaView status={lineQuota.status} onRefresh={lineQuota.refresh} />
      ) : undefined,
    linkedStay: sessionDetail?.linkedStay,
    aiAssist: aiAssist.panel,
    latestAnsweredMessageId: aiAssist.latestAnsweredMessageId,
    messageFooter: (message: AdminMessage) => aiAssist.provenanceFor(message._id),
    onAddBusinessFact: (message: AdminMessage) => setFactTarget({ fromMessage: { question: message.content, propertySlug: selectedSession?.propertySlug } }),
  };

  function rereadChat() {
    setRereading(true);
    window.setTimeout(() => setRereading(false), 0);
  }

  function renderDetail(compact = false) {
    if (detailFailed) return (
      <div role="alert" className="grid content-start justify-items-start gap-3 p-4 text-sm">
        <p className="text-destructive">This chat couldn’t load.</p>
        <Button type="button" variant="secondary" className="min-h-11" onClick={rereadChat}>Try again</Button>
        {compact ? <Button type="button" variant="ghost" className="min-h-11" onClick={closeQueueSession}>Back to chats</Button> : null}
      </div>
    );
    const detail = (actions?: ReactNode, followUp?: ReactNode, actionError?: ReactNode, replyAction?: ReactNode, handoff?: ReactNode) => (
      <AdminSessionDetail
        key={selectedSession?._id ?? "none"}
        {...detailProps}
        compact={compact}
        emptyList={!loadingSessions && failedPage === undefined && sessions.length === 0}
        onBack={compact ? closeQueueSession : undefined}
        actions={actions}
        replyAction={replyAction}
        actionError={actionError}
        followUp={followUp}
        handoff={handoff}
      />
    );
    return selectedSession ? (
      <AdminSessionActions
        key={selectedSession._id}
        now={now}
        session={{ ...selectedSession, latestGuestMessageId:
          selectedSession.latestGuestMessageId ?? sessionDetail?.session.latestGuestMessageId }}
        onDeleted={() => {
          if (isCurrentQuery(searchParams.toString())) selectSession(null);
        }}
        onStatusChanged={(nextStatus) => {
          // A completed mutation must not replace navigation requested while it was pending.
          if (!isCurrentQuery(searchParams.toString())) return;
          if (nextStatus === "open") {
            updateChatParams({ ...queueParams("open"), session: selectedSession._id });
            return;
          }
          const index = sessions.findIndex((session) => session._id === selectedSession._id);
          const next = sessions[index + 1] ?? sessions[index - 1];
          if (nextStatus === "resolved") {
            // No reply needed: the chat is handled, so open the next one at every size.
            setCleared(visitorLabel(selectedSession));
            selectSession(next?._id ?? null);
          } else selectSession(isLargeViewport ? (next?._id ?? null) : null);
        }}
      >
        {({ actions, followUp, actionError, replyAction, handoff }) => detail(actions, followUp, actionError, replyAction, handoff)}
      </AdminSessionActions>
    ) : detail();
  }

  useEffect(() => {
    if (!isLargeViewport || selectedSessionId || !sessions.length) return;
    updateChatParams({ session: sessions[0]._id });
  }, [isLargeViewport, selectedSessionId, sessions, updateChatParams]);

  // When ?q changes from outside (back/forward, a link, clearing filters), adopt it instead of
  // writing the old text back. Our own writes are recognised by the last value we sent.
  useEffect(() => {
    if (urlSearchQuery === lastWrittenSearchQuery.current) return;
    lastWrittenSearchQuery.current = urlSearchQuery;
    setSearchQuery(urlSearchQuery);
  }, [urlSearchQuery]);

  useEffect(() => {
    if (urlSearchQuery === trimmedSearchQuery) return;
    const timeout = window.setTimeout(() => {
      lastWrittenSearchQuery.current = trimmedSearchQuery;
      updateChatParams({ q: trimmedSearchQuery });
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [urlSearchQuery, trimmedSearchQuery, updateChatParams]);

  const activeFilterCount = [
    status === "active" || status === "inactive",
    adminStatus === "resolved" || adminStatus === "archived",
    emptyFilter !== "non_empty",
    channelFilter !== "all",
    assignment !== "all",
    messageStartAt,
    messageEndAt,
  ].filter(Boolean).length;
  const emptyList: { message: string; action?: ReactNode } =
    lastPage && !lastPage.isDone && sessions.length === 0
      ? {
          message: "No matching chats on this page.",
          action: (
            <Button type="button" size="sm" variant="secondary" onClick={handleNextPage}>
              Check older chats
            </Button>
          ),
        }
      : queryText && activeFilterCount === 0
        ? {
            message: "No chat matches this search.",
            action: <Button type="button" size="sm" variant="secondary" onClick={() => setSearchQuery("")}>Clear search</Button>,
          }
      : trimmedSearchQuery || activeFilterCount > 0
        ? {
            message: "No chats match this search and these filters.",
            action: (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  setSearchQuery("");
                  updateChatParams({
                    q: null,
                    empty: null,
                    channel: null,
                    assignment: null,
                    from: null,
                    to: null,
                    ...queueParams(queue),
                  });
                }}
              >
                Clear search and filters
              </Button>
            ),
          }
        : status === "needs_reply" && adminStatus === "open"
          ? {
              message: "You’re all caught up. No chats are waiting for your reply.",
              action: (
                <Button type="button" size="sm" variant="secondary" onClick={() => setStatus("all")}>
                  Show all open chats
                </Button>
              ),
            }
          : adminStatus !== "open"
            ? {
                message: adminStatus === "done" ? "No completed chats yet." : `No ${adminStatus} chats here.`,
                action: (
                  <Button type="button" size="sm" variant="secondary" onClick={() => setQueue("open")}>
                    Show open chats
                  </Button>
                ),
              }
            : status !== "all"
              ? {
                  message: "No open chats match this activity filter.",
                  action: (
                    <Button type="button" size="sm" variant="secondary" onClick={() => setStatus("all")}>
                      Show all open chats
                    </Button>
                  ),
                }
              : {
                  message: "No chats yet. Guest chats from every channel appear here.",
                };

  // The ⋯ menu's dialogs ("?" also opens Shortcuts). The menu item that opened one is gone when it
  // closes, so focus goes back to ⋯; after "?" it goes back to wherever it was.
  const [toolDialog, setToolDialog] = useState<ToolDialog | null>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const openedFromMenu = useRef(false);
  const finePointer = useMediaQuery("(pointer: fine)") === true;
  function openToolDialog(dialog: ToolDialog, fromMenu: boolean) {
    openedFromMenu.current = fromMenu;
    setToolDialog(dialog);
  }
  const toolDialogProps = (dialog: ToolDialog) => ({
    open: toolDialog === dialog,
    // Closing clears only this dialog, never one opened since (a late SMS result can close SMS).
    onOpenChange: (open: boolean) => setToolDialog((current) => (open ? dialog : current === dialog ? null : current)),
    onCloseAutoFocus: (event: Event) => {
      if (!openedFromMenu.current) return;
      event.preventDefault();
      if (!keepFocusOnClose(moreButton.current)) moreButton.current?.focus();
    },
  });
  const selectedIndex = sessions.findIndex((session) => session._id === selectedSessionId);

  function moveSelection(step: 1 | -1) {
    if (sessions.length === 0) return;
    const next = selectedIndex === -1 ? 0 : Math.min(Math.max(selectedIndex + step, 0), sessions.length - 1);
    selectSession(sessions[next]._id);
    document.querySelector(`[data-session-id="${sessions[next]._id}"]`)?.scrollIntoView({ block: "nearest" });
  }

  const onShortcut = useEffectEvent((key: string) => {
    if (key === "?") openToolDialog("shortcuts", false);
    else if (key === "/") document.getElementById("admin-chat-search")?.focus();
    else if (key === "j") moveSelection(1);
    else if (key === "k") moveSelection(-1);
    else if (key === "r")
      document.getElementById(isLargeViewport ? "admin-reply-desktop" : "admin-reply-mobile")?.focus();
    else if (key === "e") {
      const session = sessions[selectedIndex];
      if (!session?.needsReply) return;
      const messageId = session.latestGuestMessageId ?? (session.latestMessage?.role === "user" ? session.latestMessage._id : undefined);
      if (!messageId) return;
      void settleGuestMessage(session, messageId, () => {
        if (status === "needs_reply" && isCurrentQuery(searchParams.toString())) {
          moveSelection(selectedIndex < sessions.length - 1 ? 1 : -1);
        }
      });
    }
  });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const key = shortcutKey(
        {
          key: event.key,
          target: event.target instanceof HTMLElement ? event.target : null,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          defaultPrevented: event.defaultPrevented,
        },
        CHAT_SHORTCUT_KEYS,
      );
      // Open dialogs and popovers own the keyboard.
      if (!key || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      event.preventDefault();
      onShortcut(key);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const shortcutsDialog = toolDialogProps("shortcuts");
  return (
    <>
      <div className="min-h-0 flex-1">
        <div className="grid h-full min-h-0 overflow-hidden bg-card lg:grid-cols-[22rem_minmax(0,1fr)]">
          {/* The list keeps its 22rem track at every width: nothing in it may widen the column. */}
          <aside
            aria-label="Chat list"
            className="@container grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] bg-card lg:border-r lg:border-border/60"
          >
            <div className="grid gap-3 p-4 pb-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-serif text-2xl font-semibold">Chats</h2>
                <MoreMenu
                  label="More chat tools"
                  buttonRef={moreButton}
                  className="size-9 pointer-coarse:size-11"
                  items={[
                    { label: "Chat quality", onSelect: () => openToolDialog("quality", true) },
                    { label: "SMS follow-up", onSelect: () => openToolDialog("sms", true) },
                    // A keyboard aid: offered where there's a mouse and keyboard.
                    { label: "Shortcuts", hidden: !finePointer, onSelect: () => openToolDialog("shortcuts", true) },
                  ]}
                />
              </div>
              {queryText ? (
                <p role="status" className="flex min-h-9 items-center text-sm font-medium text-muted-foreground pointer-coarse:min-h-11">
                  Searching all chats
                </p>
              ) : <SegmentedTabs
                tabs={queueTabs.map(tab => {
                  const count = tab.value === "waiting" ? queueCounts?.waiting : tab.value === "open" ? queueCounts?.inProgress : undefined;
                  return { ...tab, label: count === undefined ? tab.label : `${tab.label} · ${count >= 100 ? "99+" : count}` };
                })}
                value={queue}
                onValueChange={setQueue}
                label="Chat queue"
                controls="admin-chat-list"
                fill
                // With very large text the tabs keep their words and the strip scrolls, rather than lie over each other.
                className="[&>[role=tab]]:min-w-max"
              />}
              <div className="mt-1 flex flex-wrap gap-2">
                <div className="relative min-w-0 flex-[1_1_9rem]">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    id="admin-chat-search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") event.currentTarget.blur();
                    }}
                    className="h-9 rounded-lg pl-9"
                    placeholder="Search chats"
                    aria-label="Search chats"
                    aria-keyshortcuts="/"
                  />
                </div>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      className="-mr-3 h-9 shrink-0 rounded-lg px-3 aria-expanded:bg-muted"
                      aria-label={activeFilterCount > 0 ? `Filters ${activeFilterCount} active` : "Filters"}
                    >
                      <Filter aria-hidden="true" className="h-4 w-4" />
                      Filters{" "}
                      {activeFilterCount > 0 ? (
                        <span className="rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground">
                          {activeFilterCount}
                        </span>
                      ) : null}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="max-h-[var(--radix-popover-content-available-height)] w-[24rem] max-w-[calc(100vw-2rem)] space-y-4 overflow-y-auto">
                    <p className="text-sm font-semibold text-foreground">Filters</p>
                    <div className="space-y-2">
                      <p className="admin-eyebrow">Chat status</p>
                      <SegmentedTabs
                        tabs={adminStatusTabs}
                        value={adminStatus}
                        onValueChange={setAdminStatus}
                        label="Chat status"
                        fill
                      />
                    </div>
                    <div className="space-y-2">
                      <p className="admin-eyebrow">Guest activity</p>
                      <SegmentedTabs
                        tabs={statusTabs}
                        value={status === "active" || status === "inactive" ? status : "all"}
                        onValueChange={setStatus}
                        label="Guest activity"
                        fill
                      />
                    </div>
                    <div className="space-y-2">
                      <p id="admin-chat-empty-filter" className="admin-eyebrow">
                        Message status
                      </p>
                      <ToggleGroup
                        value={emptyFilter}
                        onValueChange={setEmptyFilter}
                        aria-labelledby="admin-chat-empty-filter"
                        variant="segmented"
                        className="grid grid-cols-2 rounded-2xl"
                      >
                        {(["non_empty", "empty"] satisfies EmptyChatFilter[]).map((option) => (
                          <ToggleGroupItem key={option} value={option} className="px-2">
                            {option === "non_empty" ? "Not empty" : "Empty"}
                          </ToggleGroupItem>
                        ))}
                      </ToggleGroup>
                    </div>
                    <div className="space-y-2">
                      <p id="admin-chat-channel-filter" className="admin-eyebrow">
                        Channel
                      </p>
                      <ToggleGroup
                        value={channelFilter}
                        onValueChange={setChannelFilter}
                        aria-labelledby="admin-chat-channel-filter"
                        variant="segmented"
                        className="grid grid-cols-2 rounded-2xl"
                      >
                        {channelFilterOptions.map((option) => (
                          <ToggleGroupItem key={option} value={option} className="min-w-0 justify-start px-2">
                            {option === "all" ? null : (
                              <ChannelIcon channel={option} className="h-3.5 w-3.5 shrink-0" />
                            )}
                            <span className="truncate">{channelFilterLabel(option)}</span>
                          </ToggleGroupItem>
                        ))}
                      </ToggleGroup>
                    </div>
                    <div className="grid gap-3">
                      <div className="space-y-2">
                        <p className="admin-eyebrow">Assignment</p>
                        <SegmentedTabs tabs={assignmentTabs} value={assignment} onValueChange={setAssignment} label="Assignment" fill />
                      </div>
                      <AdminDateTimeFilterField
                        id="admin-message-start"
                        label="Latest message start"
                        value={messageStartAt}
                        onChange={setMessageStartAt}
                        defaultHour="00"
                        defaultMinute="00"
                      />
                      <AdminDateTimeFilterField
                        id="admin-message-end"
                        label="Latest message end"
                        value={messageEndAt}
                        onChange={setMessageEndAt}
                        defaultHour="23"
                        defaultMinute="59"
                      />
                    </div>
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="-mr-3"
                        disabled={activeFilterCount === 0}
                        onClick={() => {
                          updateChatParams({
                            empty: null,
                            channel: null,
                            assignment: null,
                            from: null,
                            to: null,
                            ...queueParams(queue),
                          });
                        }}
                      >
                        Clear filters
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
              {trimmedSearchQuery || activeFilterCount > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {trimmedSearchQuery ? (
                    <RemovableBadge removeLabel="Clear search" onRemove={() => setSearchQuery("")}>
                      Search: {truncate(trimmedSearchQuery, 24)}
                    </RemovableBadge>
                  ) : null}
                  {status === "active" || status === "inactive" ? (
                    <RemovableBadge removeLabel="Clear guest activity filter" onRemove={() => setStatus(queueParams(queue).view)}>
                      {status === "active" ? "Live guests" : "Inactive guests"}
                    </RemovableBadge>
                  ) : null}
                  {adminStatus === "resolved" || adminStatus === "archived" ? (
                    <RemovableBadge removeLabel="Clear chat status filter" onRemove={() => setAdminStatus("done")}>
                      {adminStatusTabs.find(({ value }) => value === adminStatus)?.label}
                    </RemovableBadge>
                  ) : null}
                  {emptyFilter !== "non_empty" ? (
                    <RemovableBadge removeLabel="Clear empty filter" onRemove={() => setEmptyFilter("non_empty")}>
                      {emptyFilterLabel(emptyFilter)}
                    </RemovableBadge>
                  ) : null}
                  {channelFilter !== "all" ? (
                    <RemovableBadge removeLabel="Clear channel filter" onRemove={() => setChannelFilter("all")}>
                      <ChannelIcon channel={channelFilter} className="h-3.5 w-3.5" />
                      {channelFilterLabel(channelFilter)}
                    </RemovableBadge>
                  ) : null}
                  {assignment !== "all" ? (
                    <RemovableBadge removeLabel="Clear assignment filter" onRemove={() => setAssignment("all")}>
                      {assignment === "mine" ? "Assigned to me" : "Unassigned"}
                    </RemovableBadge>
                  ) : null}
                  {messageStartAt ? (
                    <RemovableBadge removeLabel="Clear message start" onRemove={() => setMessageStartAt("")}>
                      From {dateTimeBadgeLabel(messageStartAt)}
                    </RemovableBadge>
                  ) : null}
                  {messageEndAt ? (
                    <RemovableBadge removeLabel="Clear message end" onRemove={() => setMessageEndAt("")}>
                      To {dateTimeBadgeLabel(messageEndAt)}
                    </RemovableBadge>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div id="admin-chat-list" aria-busy={loadingSessions} className="min-h-0 overflow-y-auto border-t border-border/60 pb-2">
              {cleared ? (
                <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
                  No reply needed · {cleared}
                </p>
              ) : null}
              {settleError ? (
                <p role="alert" className="border-b border-border px-4 py-3 text-sm font-medium text-destructive">
                  {settleError}
                </p>
              ) : null}
              {invalidMessageDateRange ? (
                <p role="alert" className="p-5 text-sm leading-6 text-destructive">
                  Latest message start must be before latest message end.
                </p>
              ) : null}
              {loadingSessions && sessions.length === 0 ? <SkeletonRows label="Loading chats" rows={6} /> : null}
              {!invalidMessageDateRange && !loadingSessions && failedPage === undefined && !loadingOlder && sessions.length === 0 ? (
                <EmptyState action={emptyList.action}>{emptyList.message}</EmptyState>
              ) : null}
              {sessions.map((session) => {
                const unansweredMessageId = session.needsReply && session.inboxReason !== "sending" ? (session.latestGuestMessageId ?? (session.latestMessage?.role === "user" ? session.latestMessage._id : undefined)) : undefined;
                const selected = selectedSessionId === session._id;
                const preview = session.match ? plainText(session.match) : session.latestMessage ? plainText(session.latestMessage.content) : "No messages yet";
                // Search results come from every queue, so each says which it is in.
                const hitState = !queryText ? null : (session.adminStatus ?? "open") !== "open" || session.inboxState === "done" ? "Done" : session.needsReply ? "Needs you" : "In progress";
                const overdue = session.staffTask && session.staffTaskDueAt !== undefined && session.staffTaskDueAt <= now;
                const waiting = session.needsReply && (session.adminStatus ?? "open") === "open";
                const place = session.propertyName ?? session.propertySlug;
                // The open chat shows its draft in the composer; other rows say one is waiting.
                const draft = !selected && reply.hasDraft(session._id);
                return (
                  <div
                    key={session._id}
                    data-session-id={session._id}
                    className={cn(
                      "group relative flex items-center border-b border-border/60 transition last:border-b-0 hover:bg-muted/60",
                      selected &&
                        "bg-gold/10 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-gold-text",
                    )}
                  >
                    <Link
                      href={sessionHref(session._id)}
                      preload={false}
                      onClick={opensInPlace((link) => openQueueSession(session._id, link))}
                      aria-current={selected ? "true" : undefined}
                      className="min-w-0 flex-1 px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      {/* Two lines, so the landscape iPad shows about ten: who, where and how long; then what they said. */}
                      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                        <ChannelIcon channel={session.channel} className="h-3.5 w-3.5 shrink-0" />
                        <span className="sr-only">{sourceLabel(session.channel)} ·</span>
                        {/* With very large text the time goes under the name instead of cutting it to two letters. */}
                        <span className="min-w-0 flex-[1_1_5rem] truncate text-[0.9375rem] font-medium text-foreground" title={visitorLabel(session)}>
                          {visitorLabel(session)}
                        </span>
                        <span className={cn("ml-auto shrink-0 pl-2 text-xs", waiting ? "font-semibold text-amber-800 dark:text-amber-300" : "text-muted-foreground")}>
                          {waiting ? `Waiting ${relativeTime(session.latestMessageAt, now).replace(/ ago$/, "")}` : relativeTime(session.latestMessageAt, now)}
                        </span>
                      </span>
                      {place ? <span className="mt-1 block text-xs text-muted-foreground">{place}</span> : null}
                      <span className="mt-0.5 flex min-w-0 items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground" title={preview}>
                          {preview}
                        </span>
                        {draft ? <span className="shrink-0 text-xs font-medium text-gold-text">Draft</span> : null}
                        {/* Staff took over (also from Meta's own apps); Resume AI is in the chat's actions. Needs-you rows keep the preview width. */}
                        {session.aiPaused && queue !== "waiting" && session.channel !== "email" && session.channel !== "sms" ? (
                          <span className="shrink-0 text-xs text-muted-foreground">AI paused</span>
                        ) : null}
                        {/* In the Needs-you queue every row needs you; elsewhere (search, other tabs) say so. */}
                        {overdue ? <span className="text-xs text-destructive">Follow-up overdue</span> : null}
                        {hitState ? (
                          <span className={cn("shrink-0 rounded-full px-1.5 text-xs font-medium", hitState === "Needs you" ? [TONES.warning.bg, TONES.warning.text] : "bg-muted text-muted-foreground")}>
                            {hitState}
                          </span>
                        ) : waiting && queue !== "waiting" ? (
                          <span className={cn("shrink-0 rounded-full px-1.5 text-xs font-medium", TONES.warning.bg, TONES.warning.text)}>
                            Needs you
                          </span>
                        ) : null}
                      </span>
                    </Link>
                    {unansweredMessageId ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => settleGuestMessage(session, unansweredMessageId)}
                        disabled={settlingMessageIds.has(unansweredMessageId) || (selected && reply.pending)}
                        aria-label={`No reply needed for ${visitorLabel(session)}`}
                        title="No reply needed (e)"
                        // On touch it is always shown: a 44px tick in a list narrower than @md (28rem: phones,
                        // the 22rem column), so the guest's name keeps its room, and the words in a wider one.
                        className={cn(
                          "mr-1 size-8 shrink-0 rounded-full opacity-0 pointer-coarse:size-11 @md:pointer-coarse:w-auto focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100",
                          TONES.warning.text,
                        )}
                      >
                        <CheckCheck className="h-4 w-4 @md:pointer-coarse:hidden" aria-hidden="true" />
                        <span className="hidden @md:pointer-coarse:inline">No reply needed</span>
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-4 py-3 text-xs text-muted-foreground">
              {lastPage?.limited ? <p role="status" className="basis-full font-medium">Showing the first matches. Type more to narrow them.</p> : null}
              {lastPage?.older && sessions.length < 3 ? <p role="status" className="basis-full">Older chats are found by whole words and phone numbers, not by parts of a word.</p> : null}
              <span>{loadingSessions ? "Loading chats…" : `${sessions.length} ${sessions.length === 1 ? "chat" : "chats"} loaded`}</span>
              {failedPage !== undefined ? (
                <>
                  <span role="status">{failedPage === 0 ? "Couldn’t load chats." : "Couldn’t load older chats."}</span>
                  <Button type="button" variant="secondary" size="sm"
                    onClick={() => {
                      const failure = listResults[String(failedPage)];
                      const expiredCursor = failedPage > 0 && failure instanceof Error && failure.message.includes("InvalidCursor");
                      const retryKey = crypto.randomUUID();
                      if (expiredCursor) setPageCursors([null]);
                      setRetryKeys(current => expiredCursor ? { 0: retryKey } : { ...current, [failedPage]: retryKey });
                    }}>
                    {failedPage === 0 ? "Retry chats" : "Retry older chats"}
                  </Button>
                </>
              ) : !invalidMessageDateRange && !loadingSessions && (loadingOlder || !lastPage?.isDone) ? (
                <Button type="button" variant="ghost" size="sm" className="-mr-3" onClick={handleNextPage}
                  disabled={loadingOlder || !lastPage || !(lastPage.continueCursor ?? lastPage.nextCursor)}>
                  {loadingOlder ? "Loading older chats…" : "Load older chats"}
                  <ChevronRight aria-hidden="true" className="size-4" />
                </Button>
              ) : null}
            </div>
          </aside>

          <section aria-label="Selected chat" className="hidden min-h-0 bg-card lg:block">
            {/* Mobile uses the dialog below. Until the viewport is known, CSS keeps this hidden on small screens. */}
            {largeViewport !== false ? renderDetail() : null}
          </section>
        </div>
      </div>
      <Dialog
        // Not over an open ⋯ dialog (after narrowing the window): the chat stays selected and opens
        // here once that dialog closes, taking focus from it.
        open={largeViewport === false && Boolean(selectedSession) && toolDialog === null}
        onOpenChange={(isOpen) => {
          if (!isOpen) closeQueueSession();
        }}
      >
        <DialogContent
          data-testid="admin-chat-detail-dialog"
          className="flex h-dvh max-h-dvh w-full max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 pt-(--strip) max-md:rounded-none max-md:border-0 max-md:max-h-dvh max-md:pb-0 sm:h-[calc(100dvh-2rem)] sm:max-h-[calc(100dvh-2rem)] sm:max-w-3xl sm:rounded-xl"
          showCloseButton={false}
          onCloseAutoFocus={restoreQueueFocus}
        >
          <DialogTitle className="sr-only">
            {selectedSession ? `Chat details for ${visitorLabel(selectedSession)}` : "Chat details"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            Visitor context and transcript for the selected chat session.
          </DialogDescription>
          {renderDetail(true)}
        </DialogContent>
      </Dialog>
      {booking ? (
        <Suspense fallback={null}>
          <ChatBooking
            session={booking}
            onClose={() => setBooking(null)}
            onBooked={(summary) => {
              setBooking(null);
              const here = summary && booking._id === selectedSessionId && !replyOver;
              toast.show(!here ? "Booked." : offerWords(summary) ? "Booked. The summary is in the reply box." : "Booked. The summary doesn’t fit in the reply box with what you typed.");
            }}
          />
        </Suspense>
      ) : null}
      {times && times === selectedSessionId && !replyOver ? (
        <Suspense fallback={null}>
          <ChatFreeTimes
            sessionId={times}
            onClose={() => setTimes(null)}
            onWords={(words) => {
              if (!offerWords(words)) return false;
              setTimes(null);
              toast.show("The times are in the reply box.");
              return true;
            }}
          />
        </Suspense>
      ) : null}
      <Toast {...toast} />
      <BusinessFactFormDialog
        target={factTarget}
        properties={factProperties ?? []}
        onClose={() => setFactTarget(null)}
      />
      <ChatQualityPanel {...toolDialogProps("quality")} />
      <SmsFollowUpDialog
        {...toolDialogProps("sms")}
        onOpenSession={(id) => updateChatParams({ view: "all", state: "open", session: id })}
      />
      <Dialog open={shortcutsDialog.open} onOpenChange={shortcutsDialog.onOpenChange}>
        <DialogContent className="max-w-sm" onCloseAutoFocus={shortcutsDialog.onCloseAutoFocus}>
          <DialogHeader>
            <DialogTitle>Keyboard shortcuts</DialogTitle>
            <DialogDescription>They work when the cursor is not in a text box.</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
            {CHAT_SHORTCUTS.map(([keys, label]) => (
              <div key={label} className="contents">
                <dt className="flex gap-1">
                  {keys.map((key) => (
                    <Kbd key={key}>{key}</Kbd>
                  ))}
                </dt>
                <dd className="text-muted-foreground">{label}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </>
  );
}
