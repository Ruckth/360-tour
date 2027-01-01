import { Check, CircleCheck, Clock, History, Redo2, Undo2, X, type LucideIcon } from "lucide-react";
import { forwardRef, type ReactNode } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import type { Tone } from "@/components/admin/status-tones";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { askerName, formatUndoLimit, formatWhen, noUndoText, reasonText, rowLabel, taskText, type CardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import type { AskAiChange, AskAiRefusal } from "./ask-ai-types";
import { minutesLeft, neverRan, newestLink, undoRoleOf, type CardState } from "./card-state";
import { TaskIcon } from "./task-meta";

/*
 * The card's compound parts (Header, Request, Receipt, Banner, Footer), each shown by the card's state, as in Vercel AI
 * Elements' Confirmation. ChangeCard.tsx owns the state and the calls; these only draw.
 */

/** How long a failure counts as having just happened. */
// A card that ended without running reads as finished by its dashed border and faded icon, never by fading its text (contrast).
export const FINISHED: ReadonlySet<CardState> = new Set<CardState>(["undone", "output-denied", "expired", "replaced"]);

const BADGES: Record<CardState, { tone: Tone; label: string }> = {
  "approval-requested": { tone: "neutral", label: "expires" },
  running: { tone: "info", label: "working" },
  "output-available": { tone: "success", label: "done" },
  "output-denied": { tone: "muted", label: "cancelled" },
  "output-error": { tone: "danger", label: "failed" },
  expired: { tone: "muted", label: "expired" },
  replaced: { tone: "muted", label: "replaced" },
  stale: { tone: "warning", label: "changed" },
  undone: { tone: "muted", label: "undone" },
  // Undone, then a redo put its effect back: it reads as done, with no Undo of its own (undo the newest change instead).
  "put-back": { tone: "success", label: "putBack" },
};

/** A card whose change ran and whose effect stands: done, or put back after an undo. */
const RAN_AND_STANDS: ReadonlySet<CardState> = new Set<CardState>(["output-available", "put-back"]);

export function CardHeader({ titleId, change, state, now, format }: {
  titleId: string; change: AskAiChange; state: CardState; now: number; format: CardFormat;
}) {
  const { t } = format;
  const taskTitle = taskText(format, change.kind, "title");
  // An undo card is titled Undo, a redo card (the undo of an undo) Redo; once it ran and its effect stands (done, or put
  // back by a later link), Undone or Redone.
  const role = undoRoleOf(change);
  const stands = RAN_AND_STANDS.has(state);
  const title = role ? t(`card.titles.${role}${stands ? "Done" : ""}`, { title: taskTitle }) : taskTitle;
  const highAsk = state === "approval-requested" && change.impact === "high" && !change.undoOf;
  const badge = BADGES[state];
  const label = highAsk
    ? t("badges.high")
    : badge.label === "expires"
      ? t("badges.expires", { minutes: minutesLeft(change, now) })
      : state === "output-available" && role ? t(role === "redo" ? "badges.redone" : "badges.undone") : t(`badges.${badge.label}`);
  // With very large text the badge goes under the title, which would break letter by letter beside it.
  return (
    <div className="flex flex-wrap items-start gap-2.5 border-b border-border px-3 py-2.5">
      <span aria-hidden className={cn("grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground", FINISHED.has(state) && "opacity-60", stands && "bg-emerald-50 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300")}>
        {stands ? (role === "undo" ? <Undo2 className="size-4" /> : role === "redo" ? <Redo2 className="size-4" /> : <CircleCheck className="size-4" />) : <TaskIcon kind={change.kind} className="size-4" />}
      </span>
      <div className="min-w-0 flex-1 basis-24">
        <h3 id={titleId} className="text-sm font-semibold leading-snug [overflow-wrap:anywhere]">{title}</h3>
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {taskText(format, change.kind, "domain")} · {t(`ops.${change.op}`)} · {change.mine ? t("card.runsAsYou") : t("card.runsAsOther", { name: askerName(format, change.requesterName) })}
        </p>
      </div>
      <StatusBadge tone={highAsk ? "danger" : badge.tone} label={label} />
    </div>
  );
}

/** The value to type before a high-impact Confirm turns on. */
export function CardTypedField({ id, change, value, onChange, disabled, matches, format }: {
  id: string; change: AskAiChange; value: string; onChange: (value: string) => void; disabled: boolean; matches: boolean; format: CardFormat;
}) {
  const typed = change.typed;
  if (!typed) return null;
  const field = rowLabel(format, typed.fieldKey);
  return (
    <div className="grid gap-1.5 border-t border-border px-3 py-2.5">
      <Label htmlFor={id} className="text-xs font-semibold">{format.t("card.typedLabel", { field })}</Label>
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        // The value as a hint, unless only the owner should know it (an approval reference the chat must not supply).
        placeholder={typed.hideHint ? undefined : typed.expected}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        aria-describedby={`${id}-state`}
      />
      <p id={`${id}-state`} role="status" className="min-h-4 text-xs text-emerald-700 dark:text-emerald-300">
        {matches ? format.t("card.typedMatches") : null}
      </p>
    </div>
  );
}

/** Cancel's optional reason box. */
export function CardCancelReason({ id, value, onChange, disabled, format, inputRef }: {
  id: string; value: string; onChange: (value: string) => void; disabled: boolean; format: CardFormat; inputRef: React.Ref<HTMLInputElement>;
}) {
  return (
    <div className="grid gap-1.5 border-t border-border px-3 py-2.5">
      <Label htmlFor={id} className="text-xs font-semibold">{format.t("card.cancelReasonLabel")}</Label>
      <Input
        id={id}
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={format.t("card.cancelReasonPlaceholder")}
        maxLength={200}
        autoComplete="off"
        disabled={disabled}
      />
    </div>
  );
}

/**
 * The state's message above the footer. It is the focus target when a decision this person made ends the card in a
 * refusal, so a screen reader hears why nothing ran.
 */
export const CardBanner = forwardRef<HTMLDivElement, {
  change: AskAiChange; state: CardState; now: number; format: CardFormat; undoRefusal: AskAiRefusal | null; callError: string | null;
  /** True when the card failed while it was on screen (a failure that was already there on load is not read out). */
  announce: boolean;
}>(function CardBanner({ change, state, now, format, undoRefusal, callError, announce }, ref) {
  const { t } = format;
  let tone: "info" | "warning" | "danger" = "info";
  let text: ReactNode = null;
  let alert = false;
  switch (state) {
    case "stale":
      tone = "warning";
      // "Changed since" is what the banner already says; any other reason adds its line.
      text = <>{t("banners.stale")}{change.refusal && change.refusal.reasonKey !== "changed_since" ? <span className="mt-0.5 block">{reasonText(format, change.refusal)}</span> : null}</>;
      break;
    case "expired":
      text = t("banners.expired", { time: formatWhen(change.expiresAt, format, now) });
      break;
    case "replaced":
      text = t("banners.replaced");
      break;
    case "output-denied":
      if (change.cancelReason) text = t("banners.cancelReason", { reason: change.cancelReason });
      break;
    case "output-error": {
      tone = "danger";
      // Announced only when it happened while this card was on screen, not for every old failure on load.
      alert = announce;
      // A change that never started says why. One that started may have run in part, so no "nothing was changed" line follows.
      const reason = change.claimedAt === null && change.refusal ? reasonText(format, change.refusal) : null;
      text = <>{t(change.claimedAt === null ? "banners.failed" : "banners.failedPartial")}{reason ? <span className="mt-0.5 block">{reason}</span> : null}</>;
      break;
    }
    default:
      break;
  }
  const undoText = state === "output-available" && undoRefusal ? reasonText(format, undoRefusal) : null;
  if (!text && !undoText && !callError) return null;
  return (
    <div className="grid gap-2 px-3 py-2">
      {text ? (
        <div ref={ref} tabIndex={-1} role={alert ? "alert" : "status"} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Callout tone={tone} className="px-2.5 py-2 text-[0.8125rem]">
            {text}
          </Callout>
        </div>
      ) : null}
      {undoText ? (
        <Callout tone="warning" className="px-2.5 py-2 text-[0.8125rem]" role="status">
          {undoText}
        </Callout>
      ) : null}
      {callError ? (
        <p role="alert" className="text-sm font-medium text-destructive">{callError}</p>
      ) : null}
    </div>
  );
});

/** "Confirmed 14:03 by you": what replaces Confirm and Cancel once this person decided. */
export const CardReceipt = forwardRef<HTMLParagraphElement, { change: AskAiChange; state: CardState; now: number; format: CardFormat }>(
  function CardReceipt({ change, state, now, format }, ref) {
    if (change.resolvedAt === null || !hasReceipt(change, state)) return null;
    const key = state === "output-denied" ? "receipt.cancelled" : "receipt.confirmed";
    const by = change.mine ? format.t("receipt.you") : askerName(format, change.requesterName);
    const Icon = state === "output-denied" ? X : Check;
    return (
      <p ref={ref} tabIndex={-1} role="status" className="flex items-center gap-1.5 rounded text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="[overflow-wrap:anywhere]">{format.t(key, { time: formatWhen(change.resolvedAt, format, now), by })}</span>
      </p>
    );
  },
);

/** The one line about Undo (or about what to do next after a part-run failure), or null when there is nothing to add. */
export function undoLineFor(change: AskAiChange, state: CardState, format: CardFormat, refused: boolean): { Icon: LucideIcon; text: string } | null {
  const { t } = format;
  const done = state === "output-available";
  if (neverRan(change, state)) return { Icon: X, text: t("undoLine.nothingRun") };
  if (state === "output-error") return { Icon: History, text: t("undoLine.checkRecent") };
  if (state === "undone") return { Icon: Undo2, text: t("undoLine.undone") };
  // Undone, then put back: by a redo, or (deeper in the chain, on an undo card) by an undo of that redo.
  if (state === "put-back") {
    return newestLink(change)?.role === "undo" ? { Icon: Undo2, text: t("undoLine.putBackByUndo") } : { Icon: Redo2, text: t("undoLine.putBackByRedo") };
  }
  if (refused) return null;
  const role = undoRoleOf(change);
  // An undo that can't be redone has nothing to promise: say nothing until it ran.
  if (role === "undo" && !done && change.undo.kind === "none") return null;
  if (state === "running") {
    return change.undo.kind === "none" ? { Icon: Check, text: noUndoText(format, change.kind) } : { Icon: Undo2, text: t("undoLine.afterRun") };
  }
  // An undo card's own action is a redo: it puts the change back while nothing has changed since. A redo card's own
  // action is an undo again, worded like a change's.
  if (role === "undo") return done ? (change.undoable ? { Icon: Undo2, text: t("undoLine.redo") } : null) : { Icon: Undo2, text: t("undoLine.undoRecorded") };
  if (role === "redo") return done ? (change.undoable ? { Icon: Undo2, text: t("undoLine.reverseDone") } : null) : { Icon: Undo2, text: t("undoLine.redoRecorded") };
  if (change.undo.kind === "reverse") {
    // A task can say what its own Undo does ("Undo archives it while nobody has used it, else pauses it").
    const own = `undoLine.byTask.${change.kind}`;
    return { Icon: Undo2, text: format.has(own) ? t(own) : t(done ? "undoLine.reverseDone" : "undoLine.reverse") };
  }
  if (change.undo.kind === "until") {
    return { Icon: Clock, text: t(done ? "undoLine.until" : "undoLine.untilFirst", { date: formatUndoLimit(change.undo.until, format) }) };
  }
  return { Icon: Check, text: done && format.has(`irreversible.${change.kind}`) ? t(`irreversible.${change.kind}`) : noUndoText(format, change.kind) };
}

export function CardUndoLine({ line }: { line: NonNullable<ReturnType<typeof undoLineFor>> }) {
  const { Icon, text } = line;
  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="[overflow-wrap:anywhere]">{text}</span>
    </p>
  );
}

/** Whether the receipt line shows ("Confirmed 14:03 by you"). */
export function hasReceipt(change: AskAiChange, state: CardState): boolean {
  return change.resolvedAt !== null && (state === "output-available" || state === "put-back" || state === "undone" || state === "output-denied");
}
