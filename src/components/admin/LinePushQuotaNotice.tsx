import { useAction } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { linePushQuotaSummary, type LinePushQuota } from "convex/shared/lineQuota";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { TONES } from "@/components/admin/status-tones";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";

export type LinePushQuotaState =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; quota: LinePushQuota };

export function useLinePushQuota(
  enabled: boolean,
  sessionId?: Id<"conversations">,
): {
  status: LinePushQuotaState;
  refresh: () => void;
} {
  const getPushQuota = useAction(api.messaging.channels.line.getPushQuota);
  const [attempt, setAttempt] = useState(0);
  const [fetched, setFetched] = useState<{
    sessionId: Id<"conversations"> | undefined;
    value: Exclude<LinePushQuotaState, { state: "idle" }>;
  }>({
    sessionId,
    value: { state: "loading" },
  });

  const refresh = useCallback(() => {
    setFetched((current) =>
      current.sessionId === sessionId && current.value.state === "ready"
        ? current
        : { sessionId, value: { state: "loading" } },
    );
    setAttempt((current) => current + 1);
  }, [sessionId]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    // Effect owns cancellation; errors are caught and rendered explicitly.
    void (async () => {
      try {
        const quota = await getPushQuota(sessionId ? { sessionId } : {});
        if (!cancelled) setFetched({ sessionId, value: { state: "ready", quota } });
      } catch (error) {
        if (!cancelled) {
          setFetched({
            sessionId,
            value: {
              state: "error",
              message: errorText(error, "Could not check how many LINE messages are left. Try again."),
            },
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, sessionId, getPushQuota, attempt]);

  const status: LinePushQuotaState = !enabled
    ? { state: "idle" }
    : fetched.sessionId === sessionId
      ? fetched.value
      : { state: "loading" };

  return { status, refresh };
}

export function LinePushQuotaView({
  status,
  onRefresh,
  className,
}: {
  status: LinePushQuotaState;
  onRefresh?: () => void;
  className?: string;
}) {
  // Only what needs a person shows in the chat; the everyday number is in Settings › Notifications › LINE (28).
  if (status.state === "idle" || status.state === "loading") return null;

  if (status.state === "error") {
    return (
      <div
        role="alert"
        className={cn("mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground", className)}
      >
        <AlertTriangle aria-hidden="true" className={cn("size-3.5 shrink-0", TONES.warning.text)} />
        <span>{status.message}</span>
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RefreshCw aria-hidden="true" className="size-3" />
            Retry
          </button>
        ) : null}
      </div>
    );
  }

  const summary = linePushQuotaSummary(status.quota);
  if (!summary || summary.tone === "neutral") return null;
  const tone = TONES[summary.tone];

  return (
    <div
      role="alert"
      className={cn("mt-2 flex flex-wrap items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs", tone.bg, tone.border, tone.text, className)}
    >
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <span className="font-medium">{summary.label}</span>
        <span className="ml-1.5 opacity-90">{summary.detail}</span>
      </div>
    </div>
  );
}
