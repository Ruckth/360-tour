import { AlertCircle, Check, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Circumference for the r=8 countdown circle in a 20×20 viewBox (2 * π * 8 ≈ 50.27). */
const RING_RADIUS = 8;
const RING_CIRCUMFERENCE = Number((2 * Math.PI * RING_RADIUS).toFixed(2));
const DEFAULT_UNDO_WINDOW_MS = 5000;

export type SaveStatusState = "idle" | "saving" | "saved" | "settled" | "undone" | "error";

export interface SaveOperationOptions {
  /** Short description of the changed field for the Undo button's accessible name (e.g. "price" -> "Undo price"). */
  what?: string;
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
  /** Visible text for the Retry button. Default: "Retry". */
  retryLabel?: string;
  /** Optional error detail shown alongside the error label when `state === "error"`. */
  errorMessage?: string;
  /** Short description of what can be undone; sets `aria-label` to `Undo ${undoWhat}`. */
  undoWhat?: string;
  /** Duration of the SVG countdown ring animation in milliseconds. Default: 5000. */
  undoWindowMs?: number;
  /** Monotonic identifier for the active save so rapid back-to-back saves restart the ring animation. */
  saveId?: number;
  /** Called when the user clicks Undo while `state === "saved"`. */
  onUndo?: () => void;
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
  canRetry: boolean;
}

type PendingRetry =
  | { kind: "save"; fn: () => void | Promise<void>; options: SaveOperationOptions }
  | { kind: "undo"; fn: () => void | Promise<void>; what?: string };

const INITIAL_SNAPSHOT: InternalSaveSnapshot = {
  state: "idle",
  saveId: 0,
  canUndo: false,
  canRetry: false,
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

function extractErrorMessage(error: unknown): string | undefined {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  if (typeof error === "object" && error !== null && "data" in error) {
    const data = (error as { data?: unknown }).data;
    if (typeof data === "object" && data !== null && "message" in data) {
      const msg = (data as { message?: unknown }).message;
      if (typeof msg === "string" && msg.trim()) return msg.trim();
    }
  }
  return undefined;
}

/**
 * State machine for "saves as you go, with 5-second Undo" editors.
 * Each new save invalidates any earlier in-flight save or active countdown timer so
 * late completions can never clobber a newer change.
 */
export function useSaveStatus(options: UseSaveStatusOptions = {}) {
  const undoWindowMs =
    typeof options.undoWindowMs === "number" && Number.isFinite(options.undoWindowMs) && options.undoWindowMs >= 0
      ? options.undoWindowMs
      : DEFAULT_UNDO_WINDOW_MS;

  const [snapshot, setSnapshot] = useState<InternalSaveSnapshot>(INITIAL_SNAPSHOT);
  const tokenRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mountedRef = useRef(true);
  const activeUndoRef = useRef<{ fn: () => void | Promise<void>; what?: string } | null>(null);
  const lastFailedRef = useRef<PendingRetry | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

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
      clearTimer();
      activeUndoRef.current = null;
      lastFailedRef.current = { kind: "undo", fn: undoFn, what };

      try {
        const result = undoFn();
        if (isPromiseLike(result)) {
          if (mountedRef.current && token === tokenRef.current) {
            setSnapshot({
              state: "saving",
              saveId: token,
              undoWhat: what,
              canUndo: false,
              canRetry: false,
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
          canRetry: false,
        });
        return true;
      } catch (error) {
        if (!mountedRef.current || token !== tokenRef.current) return false;
        setSnapshot({
          state: "error",
          saveId: token,
          undoWhat: what,
          errorMessage: extractErrorMessage(error),
          canUndo: false,
          canRetry: true,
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
      const token = ++tokenRef.current;
      clearTimer();
      activeUndoRef.current = null;
      lastFailedRef.current = { kind: "save", fn: saveFn, options: operationOptions };

      setSnapshot({
        state: "saving",
        saveId: token,
        undoWhat: operationOptions.what,
        canUndo: false,
        canRetry: false,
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
          canRetry: false,
        });

        timerRef.current = setTimeout(() => {
          timerRef.current = undefined;
          if (!mountedRef.current || token !== tokenRef.current) return;
          activeUndoRef.current = null;
          setSnapshot((prev) =>
            prev.saveId === token && prev.state === "saved"
              ? {
                  state: "settled",
                  saveId: token,
                  undoWhat: prev.undoWhat,
                  canUndo: false,
                  canRetry: false,
                }
              : prev,
          );
        }, undoWindowMs);

        return true;
      } catch (error) {
        if (!mountedRef.current || token !== tokenRef.current) return false;
        setSnapshot({
          state: "error",
          saveId: token,
          undoWhat: operationOptions.what,
          errorMessage: extractErrorMessage(error),
          canUndo: false,
          canRetry: true,
        });
        return false;
      }
    },
    [clearTimer, undoWindowMs],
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

  const onUndo = snapshot.state === "saved" && snapshot.canUndo ? triggerUndo : undefined;
  const onRetry = snapshot.state === "error" && snapshot.canRetry ? triggerRetry : undefined;

  return {
    state: snapshot.state,
    errorMessage: snapshot.errorMessage,
    undoWhat: snapshot.undoWhat,
    saveId: snapshot.saveId,
    undoWindowMs,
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
      onRetry,
    } satisfies SaveStatusProps,
  };
}

/**
 * Inline status indicator for auto-saving editors with a 5-second Undo countdown ring.
 * Keeps a persistent `role="status"` live region so assistive tech reliably announces transitions.
 */
export function SaveStatus({
  state,
  idleLabel = "All changes saved",
  savingLabel = "Saving…",
  savedLabel = "Saved",
  settledLabel = "Saved · in History",
  undoneLabel = "Change undone",
  errorLabel = "Not saved",
  undoLabel = "Undo",
  retryLabel = "Retry",
  errorMessage,
  undoWhat,
  undoWindowMs = DEFAULT_UNDO_WINDOW_MS,
  saveId = 0,
  onUndo,
  onRetry,
  className,
}: SaveStatusProps) {
  const ringRef = useRef<SVGCircleElement>(null);

  useEffect(() => {
    if (state !== "saved" || !onUndo) return;
    const circle = ringRef.current;
    if (!circle) return;

    circle.style.strokeDashoffset = "0";
    if (undoWindowMs <= 0 || prefersReducedMotion()) return;

    let rafId = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / undoWindowMs));
      circle.style.strokeDashoffset = String(RING_CIRCUMFERENCE * progress);
      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(rafId);
  }, [state, onUndo, saveId, undoWindowMs]);

  const statusToneClass =
    state === "saved"
      ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
      : state === "error"
        ? "bg-destructive/10 text-destructive"
        : "bg-muted text-muted-foreground";

  const showErrorDetail = state === "error" && Boolean(errorMessage?.trim());

  return (
    <div className={cn("inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5", className)}>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-save-state={state}
        className={cn(
          "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold",
          showErrorDetail ? "rounded-xl" : "whitespace-nowrap",
          statusToneClass,
        )}
      >
        {state === "saving" ? (
          <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
        ) : state === "saved" || state === "settled" ? (
          <Check aria-hidden="true" className="size-3.5 shrink-0" />
        ) : state === "error" ? (
          <AlertCircle aria-hidden="true" className="size-3.5 shrink-0" />
        ) : null}

        {state === "idle" ? idleLabel : null}
        {state === "saving" ? savingLabel : null}
        {state === "saved" ? savedLabel : null}
        {state === "settled" ? settledLabel : null}
        {state === "undone" ? undoneLabel : null}
        {state === "error" ? (
          <span className="min-w-0">
            {errorLabel}
            {showErrorDetail ? ` · ${errorMessage?.trim()}` : null}
          </span>
        ) : null}
      </span>

      {state === "saved" && onUndo ? (
        <button
          type="button"
          onClick={onUndo}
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
