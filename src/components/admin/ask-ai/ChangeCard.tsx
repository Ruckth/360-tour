import { typedMatches } from "convex/shared/staffTasks";
import { Undo2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { askerName, reasonText, useCardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import { refusalOf } from "./ask-ai-errors";
import type { AskAiChange, AskAiRefusal } from "./ask-ai-types";
import { cardStateOf, newestLink, undoRoleOf, type CardState } from "./card-state";
import { canTakeFocus } from "./focus";
import { ChangeRows } from "./ChangeRows";
import {
  CardBanner, CardCancelReason, CardHeader, CardReceipt, CardTypedField, CardUndoLine, FINISHED, hasReceipt, undoLineFor,
} from "./ChangeCardParts";

export type ChangeCardProps = {
  change: AskAiChange;
  /** The clock, so a card past its time reads as expired and its countdown moves. */
  now: number;
  /** Confirm. Rejects when the server refuses or the call is lost: the card stays as it was, ready to retry. */
  onConfirm: (typed: string) => Promise<void>;
  onCancel: (reason: string) => Promise<void>;
  /** Undo: prepares an undo card. Rejects with the server's reason when it can't be undone. */
  onUndo?: () => Promise<void>;
  /** Edit opens the Tasks-menu form pre-filled; saving prepares a card that replaces this one. */
  onEdit?: () => void;
  /** Prepares a fresh card from this one's request. */
  onAskAgain?: () => Promise<void>;
  /** Opens another change (an undone or put-back change's newest undo or redo), with the button that opened it. */
  onOpen?: (changeId: string, opener: HTMLElement) => void;
  /** Move focus to this card (a card the person just made). `onFocused` tells the page it has. */
  autoFocus?: boolean;
  onFocused?: () => void;
};

/** How long Confirm or Cancel waits for the card's new status after the call returned. */
const RELEASE_MS = 10_000;

type Lock = "confirm" | "cancel" | "undo" | "again" | null;

/** The states with a decision still to make, or work still going on: the buttons stay until one of the others. */
const OPEN: ReadonlySet<CardState> = new Set<CardState>(["approval-requested", "running"]);

/**
 * One change card, built from compound parts (Header, Rows, Request, Receipt, Actions), each shown by its state.
 * It is a group named by its title. Once this person decides, Confirm and Cancel are replaced by a focused
 * "Confirmed 14:03 by you" status. Buttons are disabled while a call is in flight, and a failed call leaves
 * them working again with the reason beside them.
 */
export function ChangeCard({ change, now, onConfirm, onCancel, onUndo, onEdit, onAskAgain, onOpen, autoFocus, onFocused }: ChangeCardProps) {
  const format = useCardFormat();
  const { t } = format;
  const id = useId();
  const titleId = `${id}-title`;
  const messageId = `${id}-message`;
  const state = cardStateOf(change, now);
  const [lock, setLock] = useState<Lock>(null);
  const [typed, setTyped] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [callError, setCallError] = useState<string | null>(null);
  const [undoRefusal, setUndoRefusal] = useState<AskAiRefusal | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const receipt = useRef<HTMLParagraphElement>(null);
  const working = useRef<HTMLParagraphElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const backToCancel = useRef(false);
  const banner = useRef<HTMLDivElement>(null);
  const reasonInput = useRef<HTMLInputElement>(null);
  const decided = useRef(false);
  const focusInside = useRef(false);
  // Whether the card was already failed when it appeared: only a failure seen happening is read out.
  const [startedFailed] = useState(state === "output-error");
  const releaseTimer = useRef<number | undefined>(undefined);
  const open = state === "approval-requested";
  const cancelOpen = cancelling && open;

  useEffect(() => {
    if (!autoFocus) return;
    if (canTakeFocus()) root.current?.focus();
    onFocused?.();
  }, [autoFocus, onFocused]);

  // The server's answer arrived (the card left "approval-requested"/"running"): when this person's own decision
  // ended it, move focus to the receipt (or the message saying why nothing ran). The buttons were already freed:
  // a lock on Confirm or Cancel only counts while the card is open.
  useEffect(() => {
    // A long task answers Confirm with "running": the card is not done, so focus its status line and stop waiting
    // for a receipt (it must not take focus later, when the task finishes).
    if (state === "running" && decided.current) {
      decided.current = false;
      if (canTakeFocus()) working.current?.focus();
      return;
    }
    if (OPEN.has(state)) return;
    if (decided.current) {
      decided.current = false;
      if (canTakeFocus()) (receipt.current ?? banner.current)?.focus();
    } else if (focusInside.current && state !== "running" && (!document.activeElement || document.activeElement === document.body)) {
      // The card left its open states (it expired, went stale or was replaced) while focus was on one of its buttons:
      // the buttons are gone, so focus the message that says why, where a screen reader reads it.
      focusInside.current = false;
      (banner.current ?? root.current)?.focus();
    }
  }, [state]);

  // A card that goes away (or is replaced) must not leave its release timer behind.
  useEffect(() => () => window.clearTimeout(releaseTimer.current), []);

  useEffect(() => {
    if (cancelOpen) reasonInput.current?.focus();
    else if (backToCancel.current) {
      // "Keep card" closed the reason box: focus goes back to the button that opened it.
      backToCancel.current = false;
      cancelButton.current?.focus();
    }
  }, [cancelOpen]);

  const activeLock = lock === "undo" || lock === "again" || OPEN.has(state) ? lock : null;

  async function run(next: Exclude<Lock, null>, call: () => Promise<void>, onError?: (refusal: AskAiRefusal | null) => void) {
    if (activeLock) return;
    setLock(next);
    setCallError(null);
    try {
      await call();
      // Undo and Ask again make another card; this one only needs its buttons back.
      if (next === "undo" || next === "again") setLock(null);
      // Confirm and Cancel wait for the server's new status; if it never shows, give the buttons back.
      else releaseTimer.current = window.setTimeout(() => setLock((current) => (current === next ? null : current)), RELEASE_MS);
    } catch (error) {
      decided.current = false;
      setLock(null);
      const refusal = refusalOf(error);
      if (onError) onError(refusal);
      else setCallError(refusal ? reasonText(format, refusal.reasonKey) : t("errors.generic"));
    }
  }

  const busy = activeLock !== null;
  // A forward high-impact card, or a redo that puts one back (the server sends `typed` for no other card).
  const needsTyped = change.typed !== null;
  const matches = !needsTyped || (change.typed !== null && typedMatches(change.typed.expected, typed));
  const showUndo = state === "output-available" && change.undoable && onUndo;
  // Why Undo is closed is said on the change itself; an undo card (or one with no undo) says nothing of the kind.
  const shownUndoRefusal = undoRefusal ?? (state === "output-available" && !change.undoable && change.undo.kind !== "none" && !change.undoOf ? change.undoRefusal : null);
  // What it did, while that stands (an undone coupon is no longer "Live"); what it has done so far while it runs or when
  // it stopped part-way.
  const outcomeRows = state === "output-available" || state === "put-back" ? change.result : change.claimedAt !== null && (state === "running" || state === "output-error") ? change.progress : null;
  const asker = change.mine;
  const undoLine = undoLineFor(change, state, format, shownUndoRefusal !== null);
  const role = undoRoleOf(change);
  // An undone or put-back change links its newest undo or redo, as Recent changes does.
  const link = (state === "undone" || state === "put-back") && onOpen ? newestLink(change) : null;
  const hasButtons = (open && asker) || (state === "output-available" && Boolean(showUndo)) || ((state === "stale" || state === "expired") && asker && Boolean(onAskAgain)) || link !== null;
  const waitingOnOther = open && !asker;
  const hasFooter = hasReceipt(change, state) || undoLine !== null || hasButtons || waitingOnOther;

  return (
    <div
      ref={root}
      role="group"
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={messageId}
      aria-busy={busy || state === "running"}
      data-state={state}
      data-change={change.id}
      onFocus={() => { focusInside.current = true; }}
      onBlur={(event) => {
        // A button removed with the card's open states also blurs, with the element no longer in the page: that is not the person leaving.
        if (event.target.isConnected && !root.current?.contains(event.relatedTarget as Node | null)) focusInside.current = false;
      }}
      className={cn(
        "max-w-xl scroll-mt-4 overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
        (state === "output-available" || state === "put-back") && "border-emerald-200 dark:border-emerald-400/30",
        state === "stale" && "border-amber-200 dark:border-amber-400/30",
        state === "output-error" && "border-red-200 dark:border-red-400/30",
        open && change.impact === "high" && !change.undoOf && "border-red-200 dark:border-red-400/30",
        FINISHED.has(state) && "border-dashed",
      )}
    >
      <CardHeader titleId={titleId} change={change} state={state} now={now} format={format} />
      <div id={messageId}>
        <ChangeRows rows={change.rows} />
        {outcomeRows?.length ? <div className="border-t border-border"><ChangeRows rows={outcomeRows} copyLink={state === "output-available"} /></div> : null}
        {state === "running" ? (
          <p ref={working} tabIndex={-1} role="status" className="flex items-center gap-2 rounded px-3 pb-2.5 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Spinner aria-hidden className="size-3.5" />
            {t("card.running")}
          </p>
        ) : null}
      </div>
      {open && asker && needsTyped ? (
        <CardTypedField id={`${id}-typed`} change={change} value={typed} onChange={setTyped} disabled={busy} matches={matches && typed.trim() !== ""} format={format} />
      ) : null}
      {cancelOpen ? (
        <CardCancelReason id={`${id}-reason`} value={reason} onChange={setReason} disabled={busy} format={format} inputRef={reasonInput} />
      ) : null}
      <CardBanner ref={banner} change={change} state={state} now={now} format={format} undoRefusal={shownUndoRefusal} callError={callError} announce={state === "output-error" && !startedFailed} />
      {hasFooter ? <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border bg-muted/40 px-3 py-2.5">
        <div className="grid min-w-0 flex-1 basis-48 gap-1">
          {waitingOnOther ? <p className="text-xs font-medium text-foreground [overflow-wrap:anywhere]">{t("card.waitingFor", { name: askerName(format, change.requesterName) })}</p> : null}
          <CardReceipt ref={receipt} change={change} state={state} now={now} format={format} />
          {undoLine ? <CardUndoLine line={undoLine} /> : null}
        </div>
        <div className="ms-auto flex flex-wrap justify-end gap-2">
          {open && asker && !cancelOpen ? (
            <>
              {onEdit && !change.undoOf ? (
                <Button type="button" variant="ghost" size="sm" className="max-sm:h-10" onClick={onEdit} disabled={busy}>{t("card.actions.edit")}</Button>
              ) : null}
              <Button type="button" variant="ghost" size="sm" className="max-sm:h-10" ref={cancelButton} onClick={() => setCancelling(true)} disabled={busy}>{t("card.actions.cancel")}</Button>
              <Button
                type="button"
                size="sm" className="max-sm:h-10"
                variant={needsTyped ? "destructive" : "default"}
                disabled={busy || !matches || (needsTyped && typed.trim() === "")}
                onClick={() => {
                  decided.current = true;
                  void run("confirm", () => onConfirm(typed.trim()));
                }}
              >
                {activeLock === "confirm" ? <Spinner aria-hidden className="size-3.5 text-current" /> : null}
                {t(role === "redo" ? "card.actions.confirmRedo" : role === "undo" ? "card.actions.confirmUndo" : "card.actions.confirm")}
              </Button>
            </>
          ) : null}
          {cancelOpen && asker ? (
            <>
              <Button type="button" variant="ghost" size="sm" className="max-sm:h-10" onClick={() => { backToCancel.current = true; setCancelling(false); }} disabled={busy}>{t("card.actions.keepCard")}</Button>
              <Button
                type="button"
                variant="outline"
                size="sm" className="max-sm:h-10"
                disabled={busy}
                onClick={() => {
                  decided.current = true;
                  void run("cancel", () => onCancel(reason.trim()));
                }}
              >
                {activeLock === "cancel" ? <Spinner aria-hidden className="size-3.5 text-current" /> : null}
                {t("card.actions.confirmCancel")}
              </Button>
            </>
          ) : null}
          {showUndo ? (
            <Button
              type="button"
              variant="outline"
              size="sm" className="max-sm:h-10"
              disabled={busy}
              onClick={() => {
                setUndoRefusal(null);
                void run("undo", onUndo, (refusal) => setUndoRefusal(refusal ?? { reasonKey: "default" }));
              }}
            >
              {activeLock === "undo" ? <Spinner aria-hidden className="size-3.5 text-current" /> : <Undo2 aria-hidden className="size-3.5" />}
              {t(role === "undo" ? "card.actions.redo" : "card.actions.undo")}
            </Button>
          ) : null}
          {link && onOpen ? (
            <Button type="button" variant="ghost" size="sm" data-opens={link.changeId} className="whitespace-nowrap text-primary underline underline-offset-2 max-sm:h-10" onClick={(event) => onOpen(link.changeId, event.currentTarget)}>
              {t(link.labelKey)}
            </Button>
          ) : null}
          {(state === "stale" || state === "expired") && asker && onAskAgain ? (
            <Button type="button" size="sm" className="max-sm:h-10" variant={state === "stale" ? "default" : "outline"} disabled={busy} onClick={() => void run("again", onAskAgain)}>
              {activeLock === "again" ? <Spinner aria-hidden className="size-3.5 text-current" /> : null}
              {t("card.actions.askAgain")}
            </Button>
          ) : null}
        </div>
      </div> : null}
    </div>
  );
}
