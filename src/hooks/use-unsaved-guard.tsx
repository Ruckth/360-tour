import { createContext, useCallback, useContext, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useConfirm, type ConfirmOptions } from "@/components/admin/ConfirmDialog";
import { useSignedOut } from "@/lib/react/held-session";
import { useNavigationBlocker, type LeaveAttempt } from "@/platform/navigation";

/** The one question the app asks before typed work is lost. */
export const DISCARD_CHANGES = {
  title: "Discard unsaved changes?",
  description: "Your changes haven’t been saved.",
  cancelLabel: "Keep editing",
  confirmLabel: "Discard",
  destructive: true,
} satisfies ConfirmOptions;

/** While the sign-in of the person at work is gone, nothing leaves their page: not Back, not a link. It asks nobody, since nobody is there to answer. */
export const STAYS_SIGNED_OUT = {
  blocks: ({ pathChanges, changedSearch }: LeaveAttempt) => pathChanges || changedSearch.length > 0,
  ask: () => Promise.resolve(false),
};

/** Which search-param changes close the editor: any (`true`), none (`false`), or the named ones. */
type SearchRule = boolean | readonly string[];
type Guard = { search: SearchRule };
// Every mounted guard that holds typed work. One blocker reads them all, so nested editors ask once.
const dirtyGuards = new Set<Guard>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function changed() {
  for (const listener of listeners) listener();
}

/** True while any mounted `useUnsavedGuard` is dirty, for changes that aren't navigations (the branch switcher, tab strips). */
export function hasDirtyUnsavedGuard() {
  return dirtyGuards.size > 0;
}

/**
 * For a panel over a page that may hold typed work of its own. The guards mounted inside `<UnsavedScope value={set}>`
 * are also in that set while they are dirty, so closing the panel asks only about what closing it would lose.
 */
export const UnsavedScope = createContext<Set<object> | null>(null);

function losesWork({ pathChanges, changedSearch }: LeaveAttempt) {
  return [...dirtyGuards].some(({ search }) =>
    pathChanges || (typeof search === "boolean" ? search && changedSearch.length > 0 : search.some((key) => changedSearch.includes(key))));
}

/**
 * Registers typed work that leaving would lose. While any guard is dirty, `UnsavedChangesBlocker`
 * asks "Discard unsaved changes?" once per attempt before:
 * - any navigation to another page: links, ⌘K, `router.push`/`replace`, browser Back/Forward, full URLs;
 * - a navigation that changes the search params that close the editor. By default that is any of
 *   them (`?tab=`, `?booking=`), since most editors are keyed by or closed through them. An editor
 *   that keeps its state across some passes them in `search`: `false` for none (the villa editor's
 *   tabs), or the params that do close it (`["session"]` in Chats, where `?q=` keeps the chat open);
 * - reload or closing the tab (the browser's own prompt).
 * A hash-only change never asks.
 *
 * Code that changes the URL right after `confirmDiscard()` (or its own confirm) passes
 * `ignoreBlocker: true` to `router.push`/`replace`, so staff are never asked twice. After async work,
 * close or reset the editor that was saved or discarded first (flushSync), navigate without the bypass
 * so anything typed meanwhile still asks, and pass `onlyWhileOn` so a late result never moves staff
 * off another page.
 * `confirmDiscard` is for actions that aren't navigations (closing a sheet, switching an in-page tab).
 */
export function useUnsavedGuard(dirty: boolean, { search = true }: { search?: SearchRule } = {}) {
  const confirm = useConfirm();
  const scope = useContext(UnsavedScope);
  const pending = useRef<Promise<boolean> | null>(null);
  // A stable key, so an inline list doesn't register the guard again on every render.
  const searchKey = JSON.stringify(search);
  // A layout effect, so an editor reset with flushSync no longer blocks the navigation that follows.
  useLayoutEffect(() => {
    if (!dirty) return;
    const guard: Guard = { search: JSON.parse(searchKey) as SearchRule };
    dirtyGuards.add(guard);
    scope?.add(guard);
    changed();
    return () => {
      dirtyGuards.delete(guard);
      scope?.delete(guard);
      changed();
    };
  }, [dirty, searchKey, scope]);
  const confirmDiscard = useCallback((): Promise<boolean> => {
    if (!dirty) return Promise.resolve(true);
    pending.current ??= confirm(DISCARD_CHANGES).finally(() => {
      pending.current = null;
    });
    return pending.current;
  }, [confirm, dirty]);
  return { confirmDiscard };
}

/** Mounted once inside the router and `ConfirmProvider` (the admin frame), around every guarded screen. */
export function UnsavedChangesBlocker() {
  const confirm = useConfirm();
  const dirty = useSyncExternalStore(subscribe, hasDirtyUnsavedGuard, () => false);
  const { signedOut } = useSignedOut();
  useNavigationBlocker(dirty || signedOut, signedOut ? STAYS_SIGNED_OUT : { blocks: losesWork, ask: (signal) => confirm({ ...DISCARD_CHANGES, signal }) });
  return null;
}
