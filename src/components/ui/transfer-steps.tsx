// After Kokonut UI's Currency Transfer, MIT (kokonutui.com): a payout timeline; no FX rate, avatars or outside requests.
import { Check, X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format/money";
import { SPIN_CLASSES } from "@/components/ui/spinner";

export type TransferStatus = "processing" | "completed" | "failed";

export type TransferAccount = {
  /** "KBank", "PromptPay". */
  bank: string;
  /** Already masked by the server: "··5521". */
  account?: string;
  /** The holder, shown for the receiving side: "สมชาย ใ.". */
  name?: string;
};

export type TransferStep = { title: string; detail?: string };

export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = { processing: "In progress", completed: "Arrived", failed: "Failed" };

const PILL: Record<TransferStatus, string> = {
  processing: "bg-muted text-muted-foreground",
  completed: "bg-emerald-50 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
  failed: "bg-destructive/10 text-destructive",
};

export type TransferStepState = "done" | "active" | "pending" | "failed";

/** Read after each step, since the marks are visual. */
export const TRANSFER_STEP_LABELS: Record<TransferStepState, string> = { done: "done", active: "in progress", pending: "not yet", failed: "failed" };

const accountText = (account: TransferAccount) => (account.account ? `${account.bank} ${account.account}` : account.bank);

/**
 * One payout, as the partner sees it: who it goes to, the amount, where it stands and the steps it took
 * (approved, withholding, sent, arrived). Shows the state it is given, never a demo run: `done` steps are
 * ticked; while processing the next one turns, and when the transfer failed that step is marked. The
 * app records transfers the owner made, so there is no retry here. Amounts are integer satang. Status
 * changes are announced politely. No surface of its own.
 */
export function TransferSteps({ status, amount, currency = "THB", from, to, steps, done, note, footer, reference, statusLabels = TRANSFER_STATUS_LABELS, stepLabels = TRANSFER_STEP_LABELS, locale = "en", className }: {
  status: TransferStatus;
  amount: number;
  currency?: string;
  from: TransferAccount;
  to: TransferAccount;
  steps: TransferStep[];
  /** Steps finished: all when completed, else all but the last (waiting on arrival). */
  done?: number;
  /** The line under the amount: "Commission, Jan 2027 · 11 items". */
  note?: ReactNode;
  /** Small print on the right of the last line: the payday rule. */
  footer?: ReactNode;
  /** The bank's reference, on the left of the last line. */
  reference?: string;
  statusLabels?: Record<TransferStatus, string>;
  stepLabels?: Record<TransferStepState, string>;
  /** Site locale for the amount: "en", "th". */
  locale?: string;
  className?: string;
}) {
  const finished = clampDone(done ?? (status === "completed" ? steps.length : steps.length - 1), steps.length);
  const stateOf = (index: number): TransferStepState => {
    if (index < finished) return "done";
    if (index > finished) return "pending";
    return status === "failed" ? "failed" : status === "completed" ? "done" : "active";
  };
  const at = steps[Math.min(finished, steps.length - 1)];
  const recipient = to.name ?? to.bank;

  return (
    <div data-slot="transfer-steps" data-status={status} className={cn("grid w-full", className)}>
      <output aria-live="polite" className="sr-only">{`${statusLabels[status]}${at && status !== "completed" ? `: ${at.title}` : ""}`}</output>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-medium">{recipient}</p>
          <p className="truncate text-xs text-muted-foreground">{accountText(to)}</p>
        </div>
        <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-[11px] font-medium transition-colors", PILL[status])}>{statusLabels[status]}</span>
      </div>

      <p className="mt-4 text-3xl font-semibold tabular-nums tracking-tight">{formatMoney(amount, currency, { locale, decimals: "always" })}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {accountText(from)} → {accountText(to)}
        {note ? <span className="block">{note}</span> : null}
      </p>

      <ol className="m-0 mt-4 list-none p-0">
        {steps.map((step, index) => {
          const state = stateOf(index);
          const last = index === steps.length - 1;
          return (
            <li key={`${index}-${step.title}`} data-state={state} className="flex gap-3">
              <div className="flex flex-col items-center">
                <Node state={state} />
                {last ? null : (
                  <span aria-hidden className="relative my-1 w-[1.5px] flex-1 overflow-hidden rounded-full bg-border">
                    <span className={cn("absolute inset-0 origin-top bg-foreground transition-transform duration-300 motion-reduce:transition-none", index < finished ? "scale-y-100" : "scale-y-0")} />
                  </span>
                )}
              </div>
              <div className={cn("min-w-0 flex-1", !last && "pb-3")}>
                <p className={cn("text-sm leading-5", state === "pending" ? "text-muted-foreground" : state === "failed" ? "text-destructive" : "text-foreground")}>{step.title}<span className="sr-only">, {stepLabels[state]}</span></p>
                {step.detail ? <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">{step.detail}</p> : null}
              </div>
            </li>
          );
        })}
      </ol>

      {reference || footer ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border pt-3 text-xs">
          {reference ? <span className="select-all font-mono text-muted-foreground">{reference}</span> : <span />}
          {footer ? <span className="text-muted-foreground">{footer}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

const clampDone = (value: number, total: number) => Math.max(0, Math.min(total, value));

/** Empty ring; a ring with a turning arc while active; a filled tick when done; a red cross when it failed. */
function Node({ state }: { state: TransferStepState }) {
  return (
    <span aria-hidden className="relative grid size-5 shrink-0 place-items-center">
      <span
        className={cn(
          "absolute inset-0 rounded-full border-[1.5px] transition-colors",
          state === "done" ? "border-foreground bg-foreground" : state === "failed" ? "border-destructive bg-destructive" : "border-border",
        )}
      />
      {state === "active" ? <span className={`absolute inset-0 rounded-full border-[1.5px] border-transparent border-t-foreground ${SPIN_CLASSES} motion-safe:[animation-duration:750ms]`} /> : null}
      {state === "done" ? <Check className="relative size-3 text-background" strokeWidth={3} /> : null}
      {state === "failed" ? <X className="relative size-3 text-destructive-foreground" strokeWidth={3} /> : null}
    </span>
  );
}
