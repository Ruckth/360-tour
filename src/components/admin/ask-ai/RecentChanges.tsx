import { History, Undo2 } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import type { Tone } from "@/components/admin/status-tones";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatWhen, reasonText, taskText, useCardFormat, type CardFormat } from "@/lib/ask-ai/card-format";
import { refusalOf } from "./ask-ai-errors";
import type { AskAiChange } from "./ask-ai-types";
import { TaskIcon } from "./task-meta";

type RecentStatus = "done" | "undone" | "noUndo" | "changedSince" | "cancelled" | "expired" | "stale" | "refused" | "failed" | "working" | "waiting";

const TONES: Record<RecentStatus, Tone> = {
  done: "success", undone: "muted", noUndo: "neutral", changedSince: "warning", cancelled: "muted", expired: "muted",
  stale: "warning", refused: "warning", failed: "danger", working: "info", waiting: "neutral",
};

/** The badge a change earns in the list. Undo cards are not listed: the change they undid reads "Undone". */
export function recentStatus(change: AskAiChange): RecentStatus {
  switch (change.status) {
    case "pending": return "waiting";
    case "running": return "working";
    case "confirmed":
      if (change.undoneBy) return "undone";
      if (change.undoable) return "done";
      if (change.undo.kind === "none") return "noUndo";
      return change.undoRefusal ? "changedSince" : "done";
    case "cancelled": return "cancelled";
    case "expired": return "expired";
    case "stale": return "stale";
    case "refused": return "refused";
    case "failed": return "failed";
    case "replaced": return "cancelled";
  }
}

/** Changes worth listing: those that ran or were decided, and cards still waiting; not undo cards and replaced ones. */
export function listedChanges(changes: readonly AskAiChange[]): AskAiChange[] {
  return changes.filter((change) => !change.undoOf && change.status !== "replaced");
}

/**
 * The last 30 days of Ask AI and Tasks-menu changes, newest first, each with its status and, while it can still be
 * undone, an Undo button that prepares the undo card.
 */
export function RecentChanges({ changes, now, loading, canLoadMore, onLoadMore, onUndo }: {
  changes: readonly AskAiChange[] | undefined;
  now: number;
  loading: boolean;
  canLoadMore: boolean;
  onLoadMore: () => void;
  onUndo: (change: AskAiChange) => Promise<void>;
}) {
  const format = useCardFormat();
  const { t } = format;
  const items = changes ? listedChanges(changes) : [];
  return (
    <section aria-labelledby="ask-ai-recent-title" className="flex min-w-0 flex-col rounded-xl border border-border bg-card">
      <header className="border-b border-border px-4 py-3">
        <h2 id="ask-ai-recent-title" className="flex items-center gap-1.5 text-sm font-semibold">
          <History aria-hidden className="size-4" />
          {t("recent.title")}
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{t("recent.subtitle")}</p>
      </header>
      {changes === undefined ? (
        <p role="status" className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground"><Spinner aria-hidden className="size-4" />{t("recent.loading")}</p>
      ) : items.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">{t("recent.empty")}</p>
      ) : (
        <ul className="grid gap-2 p-2.5">
          {items.map((change) => <RecentItem key={change.id} change={change} now={now} format={format} onUndo={onUndo} />)}
        </ul>
      )}
      {canLoadMore ? (
        <div className="border-t border-border p-2.5">
          <Button type="button" variant="ghost" size="sm" className="w-full" disabled={loading} onClick={onLoadMore}>{t("recent.loadMore")}</Button>
        </div>
      ) : null}
    </section>
  );
}

function RecentItem({ change, now, format, onUndo }: { change: AskAiChange; now: number; format: CardFormat; onUndo: (change: AskAiChange) => Promise<void> }) {
  const { t } = format;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = recentStatus(change);
  const title = taskText(format, change.kind, "title");
  const who = change.mine ? t("recent.byYou") : t("recent.byOther", { name: change.requesterName });
  async function undo() {
    setBusy(true);
    setError(null);
    try {
      await onUndo(change);
    } catch (failure) {
      const refusal = refusalOf(failure);
      setError(refusal ? reasonText(format, refusal.reasonKey) : t("errors.generic"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="grid gap-1.5 rounded-lg border border-border p-2.5" data-change={change.id}>
      <div className="flex items-start gap-2">
        <TaskIcon kind={change.kind} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 text-sm font-semibold leading-snug [overflow-wrap:anywhere]">{title}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
        <p className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{formatWhen(change.createdAt, format, now)} · {who}</p>
        <div className="ms-auto flex items-center gap-1.5">
          <StatusBadge tone={TONES[status]} label={t(`recent.status.${status}`)} />
          {change.status === "confirmed" && change.undoable ? (
            <Button type="button" variant="outline" size="sm" disabled={busy} aria-label={t("recent.undoLabel", { title })} onClick={() => void undo()}>
              {busy ? <Spinner aria-hidden className="size-3.5 text-current" /> : <Undo2 aria-hidden className="size-3.5" />}
              {t("card.actions.undo")}
            </Button>
          ) : null}
        </div>
      </div>
      {error ? <p role="alert" className="text-xs font-medium text-destructive">{error}</p> : null}
    </li>
  );
}
