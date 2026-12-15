import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Minus, Plus } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { staffTime } from "@/shared/format/dates";
import { countDifference, parseCount, type CountLine } from "./count-display";
import { countError, type CountCopy } from "./count-errors";
import { STOCK_MAX_QUANTITY } from "./stock-format";
import type { CountAutosave, CountConflict } from "./use-count-autosave";

/** Moves focus to the next count box on the page (Enter after typing a total). */
function focusNextEntry(from: HTMLInputElement) {
  const boxes = [...document.querySelectorAll<HTMLInputElement>("input[data-count-entry]")];
  const next = boxes[boxes.indexOf(from) + 1];
  next?.focus();
  next?.select();
}

/**
 * − [count] + for one line, every button 44 px. Empty means not counted; 0 is a count. A typed
 * total saves about a second after the last change; a bad value stays in the box with the error
 * under it and is never saved.
 */
export function CountEntry({ t, line, label, autosave, blind, autoFocus = false }: {
  t: CountCopy; line: CountLine; label: string; autosave: CountAutosave; blind: boolean;
  /** A scanned item's box takes the focus, ready to count. */
  autoFocus?: boolean;
}) {
  const id = useId();
  // Only the sheet holding the round keeps what is typed: until the lock answers, nothing typed would be kept.
  const disabled = autosave.lock !== "owner";
  const text = autosave.textOf(line);
  const draft = autosave.draftOf(line._id);
  const parsed = parseCount(text);
  const value = parsed.kind === "value" ? parsed.value : undefined;
  const diff = countDifference(line, value, !draft && autosave.countedOf(line) === line.countedQty, blind);
  const problem = draft?.state === "invalid" && draft.problem ? t(`entry.${draft.problem}`)
    : draft?.state === "refused" && draft.unsure ? t("save.maybeTaken")
    : draft?.state === "refused" && draft.refusal ? countError(t, draft.refusal).text : null;
  // Offline, a count kept on the phone waits to send; online, one that failed says so.
  const waiting = autosave.waiting(line._id);
  const notSaved = draft?.state === "failed" && !waiting;

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void autosave.flush();
    focusNextEntry(event.currentTarget);
  }

  return (
    <div className="grid justify-items-end gap-1">
      <div className="flex items-center gap-1">
        <Button
          type="button" variant="outline" size="icon" className="size-11"
          aria-label={t("entry.less", { name: label })}
          disabled={disabled || value === undefined || value === 0}
          onClick={() => autosave.edit(line, String((value ?? 0) - 1))}
        >
          <Minus aria-hidden className="size-4" />
        </Button>
        <Input
          id={id}
          data-count-entry=""
          inputMode="numeric"
          enterKeyHint="next"
          autoComplete="off"
          aria-label={t("entry.label", { name: label })}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-error` : undefined}
          placeholder="–"
          value={text}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(event) => autosave.edit(line, event.target.value)}
          onBlur={() => autosave.settle(line._id)}
          onKeyDown={onKeyDown}
          className="h-11 w-20 text-center text-base tabular-nums"
        />
        <Button
          type="button" variant="outline" size="icon" className="size-11"
          aria-label={t("entry.more", { name: label })}
          disabled={disabled || parsed.kind === "invalid" || (value ?? 0) >= STOCK_MAX_QUANTITY}
          onClick={() => autosave.edit(line, String((value ?? 0) + 1))}
        >
          <Plus aria-hidden className="size-4" />
        </Button>
      </div>
      {problem ? <p id={`${id}-error`} className="max-w-56 text-end text-xs text-destructive">{problem}</p> : null}
      {notSaved ? <p className="text-xs text-destructive">{t("save.lineNotSaved")}</p> : null}
      {waiting ? <p className="text-xs font-medium text-amber-700 dark:text-amber-300" data-testid="count-row-waiting">{t("offline.waiting")}</p> : null}
      {diff !== undefined && diff !== 0 ? (
        <p className={cn("text-xs font-medium tabular-nums", diff < 0 ? "text-destructive" : "text-amber-700 dark:text-amber-300")}>
          {diff < 0 ? t("entry.short", { count: -diff }) : t("entry.over", { count: diff })}
        </p>
      ) : diff === 0 ? <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">{t("entry.match")}</p> : null}
    </div>
  );
}

/** Saving… · Saved 14:22 · 2 not saved · Retry; offline, how many wait on the phone. */
export function SaveStatusLine({ t, autosave }: { t: CountCopy; autosave: CountAutosave }) {
  const { status } = autosave;
  if (!autosave.online) {
    return (
      <p className="text-sm font-medium text-amber-700 dark:text-amber-300" role="status" data-testid="count-save-status">
        {t("offline.status", { count: status.pending })}
      </p>
    );
  }
  if (status.failed) {
    const reason = status.failure ? countError(t, status.failure, "save.failed").text : t("save.failed");
    return (
      <div className="flex flex-wrap items-center justify-end gap-2" role="alert" data-testid="count-save-status">
        <span className="text-sm font-medium text-destructive">{t("save.notSaved", { count: status.failed })}</span>
        <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => void autosave.retry()}>{t("save.retry")}</Button>
        <span className="basis-full text-end text-xs text-muted-foreground">{reason}</span>
      </div>
    );
  }
  return (
    <p className="text-sm text-muted-foreground" role="status" data-testid="count-save-status">
      {status.saving ? t("save.saving") : status.savedAt !== null ? t("save.saved", { time: staffTime(status.savedAt) }) : ""}
    </p>
  );
}

/**
 * Two counters, one line. The choice shows two counted numbers, never the system quantity:
 * Add mine (the same item kept in two places), Use mine, or Keep theirs.
 */
export function ConflictCard({ t, conflict, label, autosave }: { t: CountCopy; conflict: CountConflict; label: string; autosave: CountAutosave }) {
  const refused = conflict.failure ? countError(t, conflict.failure).text : null;
  const [busy, setBusy] = useState(false);
  const theirs = conflict.theirs.countedQty;
  // A card back from the phone names no one: who counted isn't kept there.
  const name = conflict.theirs.byLabel ?? t(conflict.restored ? "conflict.anotherCounter" : "conflict.someone");
  async function choose(choice: "add" | "use" | "keep") {
    setBusy(true);
    try { await autosave.resolve(conflict.lineId, choice); } finally { setBusy(false); }
  }
  const buttons = "min-h-11 whitespace-normal text-start";
  return (
    <div role="group" aria-label={label} className="grid gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/40" data-testid="count-conflict">
      {theirs === null ? (
        <p className="font-medium [overflow-wrap:anywhere]">{t("conflict.changed", { product: label })}</p>
      ) : (
        <div className="grid gap-1">
          <p className="font-medium [overflow-wrap:anywhere]">
            {t("conflict.theirs", { name, product: label, count: theirs, time: conflict.theirs.at === null ? "" : staffTime(conflict.theirs.at) })}
          </p>
          <p className="text-muted-foreground">{t("conflict.mine", { quantity: conflict.mine })}</p>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {theirs !== null ? (
          <Button type="button" className={buttons} disabled={busy} onClick={() => void choose("add")}>
            {t("conflict.add", { total: theirs + conflict.mine })}
          </Button>
        ) : null}
        <Button type="button" variant={theirs === null ? "default" : "outline"} className={buttons} disabled={busy} onClick={() => void choose("use")}>
          {t("conflict.use", { quantity: conflict.mine })}
        </Button>
        <Button type="button" variant="outline" className={buttons} disabled={busy} onClick={() => void choose("keep")}>
          {theirs === null ? t("conflict.discard") : t("conflict.keep", { count: theirs })}
        </Button>
      </div>
      {refused ? <p role="alert" className="text-sm text-destructive">{refused}</p> : null}
      {theirs !== null ? <p className="text-xs text-muted-foreground">{t("conflict.until", { name })}</p> : null}
    </div>
  );
}

/** Cancel a round, any time before posting. A reason is required; nothing in stock changes. */
export function CancelCountSheet({ t, branchId, sessionId, onClose }: {
  t: CountCopy; branchId: Id<"branches">; sessionId: Id<"stockCountSessions">; onClose: () => void;
}) {
  const cancelCount = useMutation(api.commerce.stockCount.cancelCount);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (!reason.trim()) {
      setError(t("cancel.reasonRequired"));
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await cancelCount({ branchId, sessionId, reason: reason.trim() });
      onClose();
    } catch (err) {
      setFailure(countError(t, err).text);
    } finally {
      setBusy(false);
    }
  }
  return (
    <EditorSheet
      open
      onClose={() => { if (!busy) onClose(); }}
      header={<><SheetTitle>{t("cancel.title")}</SheetTitle><SheetDescription>{t("cancel.description")}</SheetDescription></>}
    >
      <div className="grid content-start gap-3 px-5 py-4 sm:px-6" data-testid="cancel-count">
        {failure ? <Callout tone="danger" role="alert">{failure}</Callout> : null}
        <label htmlFor="cancel-count-reason" className="text-sm font-medium">{t("cancel.reasonLabel")}</label>
        <Textarea
          id="cancel-count-reason"
          value={reason}
          maxLength={500}
          placeholder={t("cancel.reasonPlaceholder")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "cancel-count-error" : undefined}
          onChange={(event) => { setReason(event.target.value); setError(null); }}
        />
        {error ? <p id="cancel-count-error" role="alert" className="text-sm text-destructive">{error}</p> : null}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={onClose}>{t("cancel.keep")}</Button>
        <Button type="button" variant="destructive" className="min-h-11" disabled={busy} onClick={() => void submit()}>
          {busy ? <Spinner label={t("cancel.confirm")} className="text-current" /> : null}
          {t("cancel.confirm")}
        </Button>
      </div>
    </EditorSheet>
  );
}
