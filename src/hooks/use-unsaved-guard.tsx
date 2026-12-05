"use client";

import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useConfirm, type ConfirmOptions } from "@/components/admin/ConfirmDialog";
import { useNavigationBlocker, type LeaveAttempt } from "@/platform/navigation";

/** The one question the app asks before typed work is lost. */
export const DISCARD_CHANGES = {
  title: "Discard unsaved changes?",
  description: "Your changes haven’t been saved.",
  cancelLabel: "Keep editing",
  confirmLabel: "Discard",
  destructive: true,
} satisfies ConfirmOptions;

type Guard = { search: boolean };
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

function losesWork({ pathChanges, searchChanges }: LeaveAttempt) {
  if (pathChanges) return hasDirtyUnsavedGuard();
  return searchChanges && [...dirtyGuards].some((guard) => guard.search);
}

/**
 * Registers typed work that leaving would lose. While any guard is dirty, `UnsavedChangesBlocker`
 * asks "Discard unsaved changes?" once per attempt before:
 * - any navigation to another page: links, ⌘K, `router.push`/`replace`, browser Back/Forward;
 * - a navigation that changes only the search params (`?tab=`, `?booking=`), since most editors are
 *   keyed by or closed through them. An editor that keeps its state across those passes
 *   `{ search: false }` (the villa editor's tabs);
 * - reload or closing the tab (the browser's own prompt).
 * A hash-only change never asks.
 *
 * Code that changes the URL after the work is saved, or after `confirmDiscard()` already asked,
 * passes `ignoreBlocker: true` to `router.push`/`replace`, so staff are never asked twice.
 * `confirmDiscard` is for actions that aren't navigations (closing a sheet, switching an in-page tab).
 */
export function useUnsavedGuard(dirty: boolean, { search = true }: { search?: boolean } = {}) {
  const confirm = useConfirm();
  const pending = useRef<Promise<boolean> | null>(null);
  // A layout effect, so an editor reset with flushSync no longer blocks the navigation that follows.
  useLayoutEffect(() => {
    if (!dirty) return;
    const guard = { search };
    dirtyGuards.add(guard);
    changed();
    return () => {
      dirtyGuards.delete(guard);
      changed();
    };
  }, [dirty, search]);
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
  useNavigationBlocker(dirty, async (attempt) => losesWork(attempt) && !(await confirm(DISCARD_CHANGES)));
  return null;
}
