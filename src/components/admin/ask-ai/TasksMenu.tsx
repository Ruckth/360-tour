import { ChevronLeft } from "lucide-react";
import { useCallback, useState, type FormEvent } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import type { Tone } from "@/components/admin/status-tones";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { reasonText, taskText, useCardFormat, type CardFormat } from "@/lib/ask-ai/card-format";
import { refusalOf } from "./ask-ai-errors";
import type { AskAiChange, AskAiTask } from "./ask-ai-types";
import { TASK_FORMS } from "./forms/task-forms";
import { TaskIcon } from "./task-meta";

const UNDO_TAGS: Record<AskAiTask["undo"], { tone: Tone; key: string }> = {
  reverse: { tone: "success", key: "tagCan" },
  until: { tone: "warning", key: "tagUntil" },
  none: { tone: "neutral", key: "tagNone" },
};

/** The tasks this person may use that this build has a form for. */
export function usableTasks(tasks: readonly AskAiTask[] | undefined): AskAiTask[] {
  return (tasks ?? []).filter((task) => task.kind in TASK_FORMS);
}

type Prepare = (kind: string, args: unknown, editedFrom?: string) => Promise<void>;

/**
 * The Tasks menu: a bottom sheet on a phone and a dialog on a desktop. It lists the tasks the server says this
 * person may use; picking one opens its form, and "Prepare card" makes the same confirmation card the AI would,
 * without the AI. With `editing`, it opens that card's form pre-filled and the new card replaces it.
 */
export function TasksMenu({ open, onOpenChange, tasks, editing, onPrepare }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tasks: readonly AskAiTask[] | undefined;
  editing: AskAiChange | null;
  /** Prepares the card. Resolves once the page has it on screen; rejects with the server's reason. */
  onPrepare: Prepare;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? <TasksMenuContent tasks={tasks} editing={editing} onPrepare={onPrepare} onClose={() => onOpenChange(false)} /> : null}
    </Dialog>
  );
}

function TasksMenuContent({ tasks, editing, onPrepare, onClose }: {
  tasks: readonly AskAiTask[] | undefined; editing: AskAiChange | null; onPrepare: Prepare; onClose: () => void;
}) {
  const format = useCardFormat();
  const { t } = format;
  const [kind, setKind] = useState<string | null>(editing?.kind ?? null);
  const [args, setArgs] = useState<unknown>(editing?.args ?? null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = usableTasks(tasks);
  const entry = kind ? TASK_FORMS[kind] : undefined;
  const onChange = useCallback((next: unknown) => setArgs(next), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!kind || args === null || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onPrepare(kind, args, editing?.id);
      onClose();
    } catch (failure) {
      const refusal = refusalOf(failure);
      setError(refusal ? reasonText(format, refusal.reasonKey) : t("errors.generic"));
      setSubmitting(false);
    }
  }

  return (
    <DialogContent className="sm:max-w-lg">
      {kind && entry ? (
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <div className="flex items-start gap-1">
              {editing ? null : (
                <Button type="button" variant="ghost" size="icon" className="-ms-2 -mt-1 size-9 shrink-0" aria-label={t("tasks.back")} onClick={() => { setKind(null); setArgs(null); setError(null); }}>
                  <ChevronLeft aria-hidden className="size-4 rtl:rotate-180" />
                </Button>
              )}
              <DialogTitle className="min-w-0 [overflow-wrap:anywhere]">
                {editing ? t("tasks.editing", { title: taskText(format, kind, "title") }) : taskText(format, kind, "title")}
              </DialogTitle>
            </div>
            <DialogDescription>{taskText(format, kind, "description")}</DialogDescription>
          </DialogHeader>
          <entry.Form initial={args} onChange={onChange} />
          {error ? <p role="alert" className="text-sm font-medium text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>{t("card.actions.cancel")}</Button>
            <Button type="submit" disabled={submitting || args === null}>
              {submitting ? <Spinner aria-hidden className="text-current" /> : null}
              {t("tasks.prepare")}
            </Button>
          </DialogFooter>
        </form>
      ) : (
        <div className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("tasks.title")}</DialogTitle>
            <DialogDescription>{t("tasks.subtitle")}</DialogDescription>
          </DialogHeader>
          {tasks === undefined ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden className="size-4" />{t("tasks.loading")}</p>
          ) : available.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("tasks.none")}</p>
          ) : (
            <ul className="grid gap-2">
              {available.map((task) => <li key={task.kind}><TaskChoice task={task} format={format} onPick={() => { setKind(task.kind); setArgs(null); }} /></li>)}
            </ul>
          )}
        </div>
      )}
    </DialogContent>
  );
}

function TaskChoice({ task, format, onPick }: { task: AskAiTask; format: CardFormat; onPick: () => void }) {
  const { t } = format;
  const undo = UNDO_TAGS[task.undo];
  return (
    <button
      type="button"
      onClick={onPick}
      className="flex w-full items-start gap-3 rounded-lg border border-border bg-background p-3 text-start transition hover:border-primary/40 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"><TaskIcon kind={task.kind} className="size-4" /></span>
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="text-sm font-semibold [overflow-wrap:anywhere]">{taskText(format, task.kind, "title")}</span>
        <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{taskText(format, task.kind, "description")}</span>
        <span className="mt-1 flex flex-wrap gap-1.5">
          <StatusBadge tone="neutral" label={t(`ops.${task.op}`)} />
          <StatusBadge tone={undo.tone} label={t(`tasks.${undo.key}`)} />
          {task.impact === "high" ? <StatusBadge tone="danger" label={t("badges.high")} /> : null}
          {task.ownerOnly ? <StatusBadge tone="neutral" label={t("tasks.tagOwner")} /> : null}
        </span>
      </span>
    </button>
  );
}
