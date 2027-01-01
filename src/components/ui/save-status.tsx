import { AlertCircle, Check, Loader2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";
import { SPIN_CLASSES } from "@/components/ui/spinner";

/** Circumference for the r=8 countdown circle in a 20×20 viewBox (2 * π * 8 ≈ 50.27). */
const RING_RADIUS = 8;
const RING_CIRCUMFERENCE = Number((2 * Math.PI * RING_RADIUS).toFixed(2));
const DEFAULT_UNDO_WINDOW_MS = 5000;
const FALLBACK_SAVE_ERROR = "Couldn't save. Try again.";

export type SaveStatusState = "idle" | "saving" | "undoing" | "saved" | "settled" | "undone" | "error";

export interface SaveOperationOptions {
  /** Short description of the changed field for the Undo button's accessible name (e.g. "price" -> "Undo price"). */
  what?: string;
  /**
   * Logical field key (e.g. "price", "name"). An older failure is only suppressed when a newer save
   * starts for the same key; a failure for a different key still surfaces with Retry.
   */
  key?: string;
  /** Callback to revert the saved change if the user clicks Undo within the undo window. */
  undo?: () => void | Promise<void>;
}

export interface UseSaveStatusOptions {
  /** How long Undo stays available after a save completes, in milliseconds. Default: 5000. */
  undoWindowMs?: number;
}

export interface SaveStatusProps {
  state: SaveStatusState;
  /** Label shown when `state === "idle"`. Default: "All changes saved". */
  idleLabel?: string;
  /** Label shown when `state === "saving"`. Default: "Saving…". */
  savingLabel?: string;
  /** Label shown when `state === "undoing"`. Default: "Undoing…". */
  undoingLabel?: string;
  /** Label shown when `state === "saved"`. Default: "Saved". */
  savedLabel?: string;
  /** Label shown when `state === "settled"`. Default: "Saved · in History". */
  settledLabel?: string;
  /** Label shown when `state === "undone"`. Default: "Change undone". */
  undoneLabel?: string;
  /** Label shown when `state === "error"`. Default: "Not saved". */
  errorLabel?: string;
  /** Visible text for the Undo button. Default: "Undo". */
  undoLabel?: string;
  /** Screen-reader hint appended to the live status while Undo is available. Default: "Undo available". */
  undoAvailableHint?: string;
  /** Visible text for the Retry button. Default: "Retry". */
  retryLabel?: string;
  /** Optional error detail shown alongside the error label when `state === "error"`. */
  errorMessage?: string;
  /** Short description of what can be undone; sets `aria-label` to `Undo ${undoWhat}`. */
  undoWhat?: string;
  /** Words without a pill while there is nothing to do: idle and saving. Saved and failed keep their colour. */
  plain?: boolean;
  /** Duration of the SVG countdown ring animation in milliseconds. Default: 5000. */
  undoWindowMs?: number;
  /** Monotonic identifier for the active save so rapid back-to-back saves restart the ring animation. */
  saveId?: number;
  /** Called when the user clicks Undo while `state === "saved"`. */
  onUndo?: () => void;
  /** Called when pointer hover or keyboard focus pauses or resumes the Undo countdown. */
  onUndoPauseChange?: (paused: boolean) => void;
  /** Called when the user clicks Retry while `state === "error"`. */
  onRetry?: () => void;
  className?: string;
}

interface InternalSaveSnapshot {
  state: SaveStatusState;
  saveId: number;
  undoWhat?: string;
  errorMessage?: string;
  canUndo: boolean;
}

type PendingRetry =
  | { kind: "save"; fn: () => void | Promise<void>; options: SaveOperationOptions }
  | { kind: "undo"; fn: () => void | Promise<void>; what?: string };

const INITIAL_SNAPSHOT: InternalSaveSnapshot = {
  state: "idle",
  saveId: 0,
  canUndo: false,
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * State machine for "saves as you go, with 5-second Undo" editors.
 * - Drops stale successes when a newer save supersedes them.
 * - Surfaces failures from earlier saves of other fields (`key`) so multi-field edits never silently lose an error.
 * - Supports pausing the Undo countdown while the Undo button is hovered or focused (WCAG 2.2.1).
 */
export function useSaveStatus(options: UseSaveStatusOptions = {}) {
  const undoWindowMs =
    typeof options.undoWindowMs === "number" && Number.isFinite(options.undoWindowMs) && options.undoWindowMs >= 0
      ? options.undoWindowMs
      : DEFAULT_UNDO_WINDOW_MS;

  const [snapshot, setSnapshot] = useState<InternalSaveSnapshot>(INITIAL_SNAPSHOT);
  const tokenRef = useRef(0);
  const latestTokenByKeyRef = useRef<Map<string, number>>(new Map());
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const timerTokenRef = useRef<number | null>(null);
  const timerStartedAtRef = useRef(0);
  const remainingMsRef = useRef(undoWindowMs);
  const pausedRef = useRef(false);
  const mountedRef = useRef(true);
  const activeUndoRef = useRef<{ fn: () => void | Promise<void>; what?: string } | null>(null);
  const lastFailedRef = useRef<PendingRetry | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    timerTokenRef.current = null;
  }, []);

  const scheduleSettle = useCallback(
    (token: number, delayMs: number) => {
      clearTimer();
      timerTokenRef.current = token;
      remainingMsRef.current = Math.max(0, delayMs);
      if (pausedRef.current) return;

      timerStartedAtRef.current = performance.now();
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined;
        timerTokenRef.current = null;
        remainingMsRef.current = 0;
        if (!mountedRef.current || token !== tokenRef.current) return;
        activeUndoRef.current = null;
        setSnapshot((prev) =>
          prev.saveId === token && prev.state === "saved"
            ? {
                state: "settled",
                saveId: token,
                undoWhat: prev.undoWhat,
                canUndo: false,
              }
            : prev,
        );
      }, remainingMsRef.current);
    },
    [clearTimer],
  );

  const setUndoPaused = useCallback(
    (paused: boolean) => {
      if (pausedRef.current === paused) return;
      pausedRef.current = paused;
      const activeToken = timerTokenRef.current;
      if (activeToken === null || activeToken !== tokenRef.current) return;

      if (paused) {
        if (timerRef.current !== undefined) {
          const elapsed = Math.max(0, performance.now() - timerStartedAtRef.current);
          remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed);
          clearTimeout(timerRef.current);
          timerRef.current = undefined;
        }
      } else if (timerRef.current === undefined) {
        scheduleSettle(activeToken, remainingMsRef.current);
      }
    },
    [scheduleSettle],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  const executeUndo = useCallback(
    async (undoFn: () => void | Promise<void>, what?: string): Promise<boolean> => {
      const token = ++tokenRef.current;
      pausedRef.current = false;
      clearTimer();
      activeUndoRef.current = null;
      lastFailedRef.current = { kind: "undo", fn: undoFn, what };

      try {
        const result = undoFn();
        if (isPromiseLike(result)) {
          if (mountedRef.current && token === tokenRef.current) {
            setSnapshot({
              state: "undoing",
              saveId: token,
              undoWhat: what,
              canUndo: false,
            });
          }
          await result;
        }
        if (!mountedRef.current || token !== tokenRef.current) return false;
        lastFailedRef.current = null;
        setSnapshot({
          state: "undone",
          saveId: token,
          undoWhat: what,
          canUndo: false,
        });
        return true;
      } catch (error) {
        if (!mountedRef.current || token !== tokenRef.current) return false;
        setSnapshot({
          state: "error",
          saveId: token,
          undoWhat: what,
          errorMessage: errorText(error, FALLBACK_SAVE_ERROR),
          canUndo: false,
        });
        return false;
      }
    },
    [clearTimer],
  );

  const run = useCallback(
    async (
      saveFn: () => void | Promise<void>,
      operationOptions: SaveOperationOptions = {},
    ): Promise<boolean> => {
      // After unmount nothing can show the outcome; don't start a save that would set state.
      if (!mountedRef.current) return false;
      const token = ++tokenRef.current;
      if (operationOptions.key !== undefined) {
        latestTokenByKeyRef.current.set(operationOptions.key, token);
      }
      pausedRef.current = false;
      clearTimer();
      activeUndoRef.current = null;
      lastFailedRef.current = { kind: "save", fn: saveFn, options: operationOptions };

      setSnapshot({
        state: "saving",
        saveId: token,
        undoWhat: operationOptions.what,
        canUndo: false,
      });

      try {
        await saveFn();
        if (!mountedRef.current || token !== tokenRef.current) return false;

        const hasUndo = typeof operationOptions.undo === "function";
        activeUndoRef.current = operationOptions.undo
          ? { fn: operationOptions.undo, what: operationOptions.what }
          : null;
        lastFailedRef.current = null;

        setSnapshot({
          state: "saved",
          saveId: token,
          undoWhat: operationOptions.what,
          canUndo: hasUndo,
        });

        scheduleSettle(token, undoWindowMs);
        return true;
      } catch (error) {
        if (!mountedRef.current) return false;
        const superseded =
          operationOptions.key !== undefined
            ? latestTokenByKeyRef.current.get(operationOptions.key) !== token
            : token !== tokenRef.current;
        if (superseded) return false;

        // Invalidate any newer save's pending settle timer so it cannot overwrite this error.
        const errorToken = token === tokenRef.current ? token : ++tokenRef.current;
        pausedRef.current = false;
        clearTimer();
        activeUndoRef.current = null;
        lastFailedRef.current = { kind: "save", fn: saveFn, options: operationOptions };

        setSnapshot({
          state: "error",
          saveId: errorToken,
          undoWhat: operationOptions.what,
          errorMessage: errorText(error, FALLBACK_SAVE_ERROR),
          canUndo: false,
        });
        return false;
      }
    },
    [clearTimer, scheduleSettle, undoWindowMs],
  );

  const undo = useCallback(async (): Promise<boolean> => {
    const active = activeUndoRef.current;
    if (!active) return false;
    return executeUndo(active.fn, active.what);
  }, [executeUndo]);

  const retry = useCallback(async (): Promise<boolean> => {
    const failed = lastFailedRef.current;
    if (!failed) return false;
    return failed.kind === "save"
      ? run(failed.fn, failed.options)
      : executeUndo(failed.fn, failed.what);
  }, [executeUndo, run]);

  const reset = useCallback(() => {
    tokenRef.current += 1;
    latestTokenByKeyRef.current.clear();
    pausedRef.current = false;
    clearTimer();
    activeUndoRef.current = null;
    lastFailedRef.current = null;
    setSnapshot(INITIAL_SNAPSHOT);
  }, [clearTimer]);

  const triggerUndo = useCallback(() => {
    void undo();
  }, [undo]);

  const triggerRetry = useCallback(() => {
    void retry();
  }, [retry]);

  const showUndoAction = snapshot.state === "saved" && snapshot.canUndo;
  const onUndo = showUndoAction ? triggerUndo : undefined;
  const onUndoPauseChange = showUndoAction ? setUndoPaused : undefined;
  const onRetry = snapshot.state === "error" ? triggerRetry : undefined;

  return {
    run,
    undo,
    retry,
    reset,
    props: {
      state: snapshot.state,
      errorMessage: snapshot.errorMessage,
      undoWhat: snapshot.undoWhat,
      saveId: snapshot.saveId,
      undoWindowMs,
      onUndo,
      onUndoPauseChange,
      onRetry,
    } satisfies SaveStatusProps,
  };
}

/**
 * Inline status indicator for auto-saving editors with a 5-second Undo countdown ring.
 * Keeps a persistent `role="status"` live region so assistive tech reliably announces transitions,
 * pauses the Undo countdown on hover/focus, and preserves focus when the Undo button unmounts.
 */
export function SaveStatus({
  state,
  idleLabel = "All changes saved",
  savingLabel = "Saving…",
  undoingLabel = "Undoing…",
  savedLabel = "Saved",
  settledLabel = "Saved · in History",
  undoneLabel = "Change undone",
  errorLabel = "Not saved",
  undoLabel = "Undo",
  undoAvailableHint = "Undo available",
  retryLabel = "Retry",
  errorMessage,
  undoWhat,
  plain = false,
  undoWindowMs = DEFAULT_UNDO_WINDOW_MS,
  saveId = 0,
  onUndo,
  onUndoPauseChange,
  onRetry,
  className,
}: SaveStatusProps) {
  const statusRef = useRef<HTMLSpanElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const prevShowUndoRef = useRef(false);
  const pauseChangeRef = useRef(onUndoPauseChange);
  useEffect(() => {
    pauseChangeRef.current = onUndoPauseChange;
  });

  const ringControlRef = useRef<((paused: boolean) => void) | null>(null);
  const hasUndo = Boolean(onUndo);
  const showUndo = state === "saved" && hasUndo;

  const syncPaused = useCallback(() => {
    const next = hoveredRef.current || focusedRef.current;
    ringControlRef.current?.(next);
    pauseChangeRef.current?.(next);
  }, []);

  // Move focus to the status pill if the Undo button unmounted while focused (settled or clicked).
  useLayoutEffect(() => {
    if (prevShowUndoRef.current && !showUndo && focusedRef.current) {
      focusedRef.current = false;
      if (document.activeElement === document.body || document.activeElement === null) {
        statusRef.current?.focus({ preventScroll: true });
      }
    }
    prevShowUndoRef.current = showUndo;
  }, [showUndo]);

  useEffect(() => {
    if (!showUndo) {
      hoveredRef.current = false;
      ringControlRef.current = null;
      return;
    }
    const circle = ringRef.current;
    if (!circle) return;

    circle.style.strokeDashoffset = "0";
    if (undoWindowMs <= 0 || prefersReducedMotion()) {
      ringControlRef.current = null;
      return;
    }

    let rafId = 0;
    let elapsed = 0;
    let lastNow = performance.now();
    let paused = hoveredRef.current || focusedRef.current;

    const tick = (now: number) => {
      if (paused) return;
      elapsed += Math.max(0, now - lastNow);
      lastNow = now;
      const progress = Math.min(1, Math.max(0, elapsed / undoWindowMs));
      circle.style.strokeDashoffset = String(RING_CIRCUMFERENCE * progress);
      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const setPaused = (nextPaused: boolean) => {
      if (paused === nextPaused) return;
      paused = nextPaused;
      if (paused) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        elapsed += Math.max(0, performance.now() - lastNow);
      } else if (elapsed < undoWindowMs) {
        lastNow = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    ringControlRef.current = setPaused;
    if (!paused) {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      ringControlRef.current = null;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [showUndo, saveId, undoWindowMs]);

  const statusToneClass =
    state === "saved"
      ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
      : state === "error"
        ? "bg-destructive/10 text-destructive"
        : plain ? "px-0 font-normal text-muted-foreground" : "bg-muted text-muted-foreground";

  const showErrorDetail = state === "error" && Boolean(errorMessage?.trim());

  return (
    <div className={cn("inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5", className)}>
      <span
        ref={statusRef}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-save-state={state}
        className={cn(
          "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
          showErrorDetail ? "rounded-xl" : "whitespace-nowrap",
          statusToneClass,
        )}
      >
        {state === "saving" || state === "undoing" ? (
          <Loader2 aria-hidden="true" className={`size-3.5 shrink-0 ${SPIN_CLASSES}`} />
        ) : state === "saved" || state === "settled" ? (
          <Check aria-hidden="true" className="size-3.5 shrink-0" />
        ) : state === "error" ? (
          <AlertCircle aria-hidden="true" className="size-3.5 shrink-0" />
        ) : null}

        {state === "idle" ? idleLabel : null}
        {state === "saving" ? savingLabel : null}
        {state === "undoing" ? undoingLabel : null}
        {state === "saved" ? (
          <>
            {savedLabel}
            {hasUndo ? <span className="sr-only">{` · ${undoAvailableHint}`}</span> : null}
          </>
        ) : null}
        {state === "settled" ? settledLabel : null}
        {state === "undone" ? undoneLabel : null}
        {state === "error" ? (
          <span className="min-w-0">
            {errorLabel}
            {showErrorDetail ? ` · ${errorMessage?.trim()}` : null}
          </span>
        ) : null}
      </span>

      {showUndo ? (
        <button
          type="button"
          onClick={onUndo}
          onMouseEnter={() => {
            hoveredRef.current = true;
            syncPaused();
          }}
          onMouseLeave={() => {
            hoveredRef.current = false;
            syncPaused();
          }}
          onFocus={() => {
            focusedRef.current = true;
            syncPaused();
          }}
          onBlur={(event) => {
            if (!event.currentTarget.isConnected) return;
            focusedRef.current = false;
            syncPaused();
          }}
          aria-label={undoWhat ? `${undoLabel} ${undoWhat}` : undoLabel}
          className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-emerald-300 bg-card pr-2.5 pl-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background pointer-coarse:min-h-11 dark:border-emerald-800"
        >
          <svg
            className="size-5 shrink-0 -rotate-90"
            viewBox="0 0 20 20"
            aria-hidden="true"
          >
            <circle
              cx="10"
              cy="10"
              r={RING_RADIUS}
              fill="none"
              strokeWidth="3"
              className="stroke-border"
            />
            <circle
              ref={ringRef}
              data-countdown-ring="true"
              cx="10"
              cy="10"
              r={RING_RADIUS}
              fill="none"
              strokeWidth="3"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={0}
              className="stroke-emerald-700 dark:stroke-emerald-400"
            />
          </svg>
          <span>{undoLabel}</span>
        </button>
      ) : null}

      {state === "error" && onRetry ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onRetry}
          className="h-8 rounded-full px-3 text-xs pointer-coarse:min-h-11"
        >
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
