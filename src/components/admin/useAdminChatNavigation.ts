import type { Id } from "convex/_generated/dataModel";
import { useCallback, useEffect, useRef } from "react";
import { closeAddressPanel } from "@/platform/address-panel";
import { goBack, useNavigationStayed, usePageSearchParams, useRouter } from "@/platform/navigation";
import { withSearch } from "@/platform/href";
import { FILTER_DEFAULTS, type FilterParam } from "./admin-chat-filters";

/** Keeps the queue URL in sync with the phone conversation dialog. Reply drafts are kept, so nothing here asks. */
export function useAdminChatNavigation(compact: boolean) {
  const router = useRouter();
  // This page's own URL: a sidebar navigation that has started must not look like "no chat selected".
  const searchParams = usePageSearchParams();
  const navigationQueryRef = useRef(searchParams.toString());
  const queueHistory = useRef<string | null>(null);
  const queueTrigger = useRef<HTMLElement>(null);
  const closingQueue = useRef(false);
  useEffect(() => {
    navigationQueryRef.current = searchParams.toString();
    closingQueue.current = false;
    if (!searchParams.has("session")) queueHistory.current = null;
  }, [searchParams]);
  // Keep editing cancelled a write: compose the next one, and judge late results, against the URL staff kept.
  useNavigationStayed(() => {
    const latest = router.latestLocation();
    if (latest.pathname === "/admin/chats") navigationQueryRef.current = new URLSearchParams(latest.search).toString();
  });
  // Filters and the open chat live in the URL so views can be shared and deep-linked (?session=<id>).
  // A late result (a status change) may act only while nothing else has been
  // requested since: not by this page, and not by a link or the sidebar that the router already took.
  const isCurrentQuery = useCallback((query: string) => {
    if (navigationQueryRef.current !== query) return false;
    const latest = router.latestLocation();
    return latest.pathname === "/admin/chats" && new URLSearchParams(latest.search).toString() === query;
  }, [router]);
  /**
   * Writes Chats' URL, always scoped to Chats (`onlyWhileOn: "/admin/chats"`), so it is safe in an effect
   * and the `navigation/no-effect-url-writes` rule leaves it alone.
   */
  const updateChatParams = useCallback(
    (patch: Partial<Record<FilterParam | "session", string | null>>, push = false) => {
      // Compose rapid filter changes against the latest requested URL, including an uncommitted navigation.
      const params = new URLSearchParams(navigationQueryRef.current);
      // A filter change must not leave a conversation from the previous queue open.
      // Search is the exception: typing in it keeps the open chat (and its reply draft) where it is.
      if (!Object.hasOwn(patch, "session") && Object.keys(patch).some((key) => key in FILTER_DEFAULTS && key !== "q"))
        params.delete("session");
      for (const [key, value] of Object.entries(patch)) {
        const fallback = key in FILTER_DEFAULTS ? FILTER_DEFAULTS[key as FilterParam] : "";
        if (!value || value === fallback) params.delete(key);
        else params.set(key, value);
      }
      navigationQueryRef.current = params.toString();
      const navigate = push ? router.push : router.replace;
      // Dropped once staff have left Chats, so a late write can't pull them back.
      navigate(withSearch("/admin/chats", params), { scroll: false, onlyWhileOn: "/admin/chats" });
    },
    [router],
  );
  const selectedSessionId = searchParams.get("session") as Id<"conversations"> | null;
  function selectSession(sessionId: Id<"conversations"> | null) {
    if (sessionId === selectedSessionId) return;
    updateChatParams({ session: sessionId });
  }
  function openQueueSession(sessionId: Id<"conversations">, trigger: HTMLElement) {
    if (!compact || selectedSessionId) {
      selectSession(sessionId);
      return;
    }
    if (new URLSearchParams(navigationQueryRef.current).has("session")) return;
    queueHistory.current = navigationQueryRef.current;
    queueTrigger.current = trigger;
    updateChatParams({ session: sessionId }, true);
  }
  function closeQueueSession() {
    if (closingQueue.current) return;
    const current = navigationQueryRef.current;
    const query = new URLSearchParams(current);
    query.delete("session");
    if (queueHistory.current !== query.toString()) {
      // Opened by a link, or before a refresh.
      navigationQueryRef.current = query.toString();
      closeAddressPanel(router, withSearch("/admin/chats", query), { onlyWhileOn: "/admin/chats" });
      return;
    }
    // Going back pops whatever entry is newest: a sidebar navigation the router already took must not be undone.
    if (!isCurrentQuery(current)) return;
    closingQueue.current = true;
    goBack();
  }
  function restoreQueueFocus(event: Event) {
    if (!queueTrigger.current?.isConnected) return;
    event.preventDefault();
    queueTrigger.current.focus({ preventScroll: true });
  }
  /** The queue row's own address: this view's filters with that chat open. */
  const sessionHref = (sessionId: Id<"conversations">) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("session", sessionId);
    return withSearch("/admin/chats", params);
  };
  return { sessionHref, searchParams, isCurrentQuery, selectedSessionId, updateChatParams, selectSession, openQueueSession, closeQueueSession, restoreQueueFocus };
}
