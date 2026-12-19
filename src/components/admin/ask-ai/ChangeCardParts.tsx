import { Check, CircleCheck, Clock, ExternalLink, Undo2, X, type LucideIcon } from "lucide-react";
import { forwardRef, type ReactNode } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import type { Tone } from "@/components/admin/status-tones";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ButtonLink } from "@/components/ui/button";
import { formatCardValue, formatWhen, reasonText, taskText, type CardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import type { AskAiChange, AskAiRefusal } from "./ask-ai-types";
import { NEVER_RAN, minutesLeft, type CardState } from "./card-state";
import { TaskIcon } from "./task-meta";

/*
 * The card's compound parts (Header, Request, Receipt, Banner, Footer), each shown by the card's state, as in Vercel AI
 * Elements' Confirmation. ChangeCard.tsx owns the state and the calls; these only draw.
 */

const BADGES: Record<CardState, { tone: Tone; label: string }> = {
  "approval-requested": { tone: "neutral", label: "expires" },
  running: { tone: "info", label: "working" },
  "output-available": { tone: "success", label: "done" },
  "output-denied": { tone: "muted", label: "cancelled" },
  "output-error": { tone: "danger", label: "failed" },
  expired: { tone: "muted", label: "expired" },
  replaced: { tone: "muted", label: "replaced" },
  stale: { tone: "warning", label: "changed" },
  refused: { tone: "warning", label: "refused" },
  undone: { tone: "muted", label: "undone" },
};

export function CardHeader({ titleId, change, state, now, format }: {
  titleId: string; change: AskAiChange; state: CardState; now: number; format: CardFormat;
}) {
  const { t } = format;
  const taskTitle = taskText(format, change.kind, "title");
  const title = change.undoOf
    ? t(state === "output-available" ? "card.titles.undoDone" : "card.titles.undo", { title: taskTitle })
    : taskTitle;
  const highAsk = state === "approval-requested" && change.impact === "high" && !change.undoOf;
  const badge = BADGES[state];
  const label = highAsk
    ? t("badges.high")
    : badge.label === "expires"
      ? t("badges.expires", { minutes: minutesLeft(change, now) })
      : state === "output-available" && change.undoOf ? t("badges.undone") : t(`badges.${badge.label}`);
  return (
    <div className="flex items-start gap-2.5 border-b border-border px-3 py-2.5">
      <span aria-hidden className={cn("grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground", state === "output-available" && "bg-emerald-50 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300")}>
        {state === "output-available" ? (change.undoOf ? <Undo2 className="size-4" /> : <CircleCheck className="size-4" />) : <TaskIcon kind={change.kind} className="size-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <h3 id={titleId} className="text-sm font-semibold leading-snug [overflow-wrap:anywhere]">{title}</h3>
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {taskText(format, change.kind, "domain")} · {t(`ops.${change.op}`)} · {change.mine ? t("card.runsAsYou") : t("card.runsAsOther", { name: change.requesterName })}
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
  const field = format.has(`typedFields.${typed.fieldKey}`) ? format.t(`typedFields.${typed.fieldKey}`) : format.t("typedFields.default");
  return (
    <div className="grid gap-1.5 border-t border-border px-3 py-2.5">
      <Label htmlFor={id} className="text-xs font-semibold">{format.t("card.typedLabel", { field })}</Label>
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={typed.expected}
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

/** Work done in batches, e.g. "Resumed 13 of 37". */
export function CardProgress({ progress, format }: { progress: NonNullable<AskAiChange["progress"]>; format: CardFormat }) {
  const percent = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
  return (
    <div className="grid gap-1 px-3 pb-2.5">
      <div role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label={format.t("card.progress", progress)} className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">{format.t("card.progress", progress)}</p>
    </div>
  );
}

/**
 * The state's message above the footer. It is the focus target when a decision this person made ends the card in a
 * refusal, so a screen reader hears why nothing ran.
 */
export const CardBanner = forwardRef<HTMLDivElement, {
  change: AskAiChange; state: CardState; now: number; format: CardFormat; undoRefusal: AskAiRefusal | null; callError: string | null;
}>(function CardBanner({ change, state, now, format, undoRefusal, callError }, ref) {
  const { t } = format;
  let tone: "info" | "warning" | "danger" = "info";
  let text: ReactNode = null;
  let alert = false;
  switch (state) {
    case "stale":
      tone = "warning";
      text = <>{t("banners.stale")}{change.refusal ? <span className="block opacity-80">{reasonText(format, change.refusal.reasonKey)}</span> : null}</>;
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
    case "refused":
      tone = "danger"; alert = true;
      text = reasonText(format, change.refusal?.reasonKey);
      break;
    case "output-error":
      tone = "danger"; alert = true;
      text = <>{t("banners.failed")}{change.refusal ? <span className="block opacity-80">{reasonText(format, change.refusal.reasonKey)}</span> : null}</>;
      break;
    default:
      break;
  }
  const undoText = state === "output-available" && undoRefusal ? reasonText(format, undoRefusal.reasonKey) : null;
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
    if (!change.resolvedAt || (state !== "output-available" && state !== "undone" && state !== "output-denied")) return null;
    const key = state === "output-denied" ? "receipt.cancelled" : "receipt.confirmed";
    const by = change.mine ? format.t("receipt.you") : change.requesterName;
    const Icon = state === "output-denied" ? X : Check;
    return (
      <p ref={ref} tabIndex={-1} role="status" className="flex items-center gap-1.5 rounded text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="[overflow-wrap:anywhere]">{format.t(key, { time: formatWhen(change.resolvedAt, format, now), by })}</span>
      </p>
    );
  },
);

/** The one line about Undo, or "Nothing was run" for a card that never ran. */
export function CardUndoLine({ change, state, format, refused }: { change: AskAiChange; state: CardState; format: CardFormat; refused: boolean }) {
  const { t } = format;
  let Icon: LucideIcon = Undo2;
  let text: string | null;
  const done = state === "output-available";
  if (NEVER_RAN.has(state)) {
    Icon = X;
    text = t("undoLine.nothingRun");
  } else if (state === "undone") {
    text = t("undoLine.undone");
  } else if (refused) {
    return null;
  } else if (change.undoOf) {
    text = done ? null : t("undoLine.undoRecorded");
  } else if (change.undo.kind === "reverse") {
    text = t(done ? "undoLine.reverseDone" : "undoLine.reverse");
  } else if (change.undo.kind === "until") {
    Icon = Clock;
    text = t(done ? "undoLine.until" : "undoLine.untilFirst", { date: formatCardValue({ type: "instant", at: change.undo.until }, format) });
  } else {
    Icon = Check;
    text = done
      ? (format.has(`irreversible.${change.undo.reasonKey}`) ? t(`irreversible.${change.undo.reasonKey}`) : t("irreversible.default"))
      : t("undoLine.none");
  }
  if (!text) return null;
  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="[overflow-wrap:anywhere]">{text}</span>
    </p>
  );
}

export function CardOpenRecord({ href, label }: { href: NonNullable<AskAiRefusal["openRecord"]>; label: string }) {
  return (
    <ButtonLink href={href} variant="outline" size="sm">
      <ExternalLink aria-hidden className="size-3.5" />
      {label}
    </ButtonLink>
  );
}
