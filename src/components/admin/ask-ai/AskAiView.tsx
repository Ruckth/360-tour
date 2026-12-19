import { ArrowLeft, ListChecks, Lock, Sparkles } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import type { AskAiChange } from "./ask-ai-types";
import { ChangeCard } from "./ChangeCard";
import { TASK_FORMS } from "./forms/task-forms";
import { RecentChanges } from "./RecentChanges";
import { TasksMenu } from "./TasksMenu";
import { useAskAiActions, useAskAiChange, useAskAiChanges, useAskAiTasks } from "./use-ask-ai";

const DAY_MS = 86_400_000;
type Pane = "cards" | "recent";

/** A clock for countdowns and "expired" states, ticking while the page is open. */
function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * The cards on the page, oldest first: those still waiting for a decision or running, and anything from the last day.
 * Older changes stay in Recent changes.
 */
export function columnCards(changes: readonly AskAiChange[], now: number): AskAiChange[] {
  return changes
    .filter((change) => change.status === "pending" || change.status === "running" || change.createdAt >= now - DAY_MS)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Ask AI (owners only): rare jobs that have no screen. Every change shows a server-built confirmation card first; nothing
 * runs until the same person presses Confirm, and each card says how to take it back. In this version the cards come
 * from the Tasks menu; the AI chat box turns on later.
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
  const now = useNow();
  const { changes, canLoadMore, loadingMore, loadMore } = useAskAiChanges();
  const tasks = useAskAiTasks();
  const actions = useAskAiActions();
  const [pane, setPane] = useState<Pane>("cards");
  const [menu, setMenu] = useState<{ open: boolean; editing: AskAiChange | null }>({ open: false, editing: null });
  const [focusId, setFocusId] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const viewing = useAskAiChange(viewingId);
  const cards = changes ? columnCards(changes, now) : undefined;
  const clearFocus = useCallback(() => setFocusId(null), []);

  /** A card was made (or an undo prepared): show the cards and move focus to it once it arrives. */
  function showCard(id: string) {
    setPane("cards");
    setFocusId(id);
  }

  /** Shows one change (the undo of an undone change) on top of the cards, whatever its age. */
  function openChange(id: string) {
    setViewingId(id);
    setPane("cards");
  }

  async function prepare(kind: string, args: unknown, editedFrom?: string) {
    showCard(await actions.prepare(kind, args, editedFrom));
  }
  async function undo(change: AskAiChange) {
    showCard(await actions.prepareUndo(change.id));
  }
  async function askAgain(change: AskAiChange) {
    if (change.undoOf) return undo({ ...change, id: change.undoOf });
    return prepare(change.kind, change.args ?? TASK_FORMS[change.kind]?.empty);
  }

  function renderCard(change: AskAiChange) {
    return (
      <ChangeCard
        change={change}
        now={now}
        autoFocus={focusId === change.id}
        onFocused={clearFocus}
        onConfirm={(typed) => actions.confirm(change.id, typed)}
        onCancel={(reason) => actions.cancel(change.id, reason)}
        onUndo={() => undo(change)}
        onEdit={change.kind in TASK_FORMS ? () => setMenu({ open: true, editing: change }) : undefined}
        onAskAgain={() => askAgain(change)}
      />
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">{t("page.subtitle")}</p>
        <StatusBadge tone="neutral" label={t("page.ownerOnly")} />
        <Button type="button" variant="outline" size="sm" onClick={() => setMenu({ open: true, editing: null })}>
          <ListChecks aria-hidden className="size-4" />
          {t("page.tasks")}
        </Button>
      </div>

      <div role="group" aria-label={t("page.panes")} className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 lg:hidden">
        {(["cards", "recent"] as const).map((value) => (
          <Button
            key={value}
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={pane === value}
            onClick={() => setPane(value)}
            className={cn("text-muted-foreground", pane === value && "bg-background text-foreground shadow-sm hover:bg-background")}
          >
            {t(`page.pane.${value}`)}
          </Button>
        ))}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <section aria-label={t("page.cardsLabel")} className={cn("min-w-0", pane !== "cards" && "max-lg:hidden")}>
          {cards === undefined ? (
            <p role="status" className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Spinner aria-hidden className="size-4" />{t("page.loading")}</p>
          ) : cards.length === 0 && !viewingId ? (
            <div className="mx-auto grid max-w-md justify-items-center gap-2 px-4 py-10 text-center">
              <span aria-hidden className="grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground"><Sparkles className="size-6" /></span>
              <h2 className="text-lg font-semibold">{t("page.empty.title")}</h2>
              <p className="text-sm text-muted-foreground">{t("page.empty.body")}</p>
              <Button type="button" className="mt-1" onClick={() => setMenu({ open: true, editing: null })}>
                <ListChecks aria-hidden className="size-4" />
                {t("page.empty.cta")}
              </Button>
            </div>
          ) : (
            <ol className="grid gap-5">
              {viewingId ? (
                <li className="grid gap-1.5">
                  <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => setViewingId(null)}>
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
        onPrepare={prepare}
      />
    </div>
  );
}
