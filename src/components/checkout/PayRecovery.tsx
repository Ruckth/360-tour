import { Alert, AlertDescription } from "@/components/ui/alert";
import { askHandOver, useHandOverAsked } from "./pay-desk";
import { TONES } from "@/components/admin/status-tones";
import { CircleAlert, CloudOff, RefreshCw, TriangleAlert } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { parseMoneyInput } from "@/lib/money-input";
import { satangToBaht } from "convex/shared/money";
import { cn } from "@/lib/utils";
import type { LegOutcome, OrderView, PaymentAttemptView, PaymentLeg } from "./types";
import { amountInput } from "./checkout-ui";
import { useScanIgnored } from "./cash-scan";
import { payProblem, type Problem } from "./pay-desk-problem";
import { methodName, payCopy, payRefusalText } from "./pay-desk-copy";
import { useHandoverTills, usePayActions } from "./pay-desk-backend";
import { useConnected } from "@/shared/convex/use-connected";

/*
 * Recovery layers for the attempt flow (v27 Paying, D18): check a previous instruction, another
 * till's payment, money taken but the sale not saved, and the reload screen.
 * Each offers one next step and never a fresh instruction for money that may already be taken.
 */

const { t, money } = payCopy;
export { payProblem, type Problem };

/** A full-width money action, the panel's main control. */
export function DeskButton({ busy, disabled, onClick, children, variant = "default", className, ...rest }: {
  busy?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode; variant?: "default" | "outline"; className?: string; "aria-label"?: string; "data-testid"?: string;
}) {
  return (
    <Button variant={variant} className={cn("h-auto min-h-14! w-full whitespace-normal text-base font-sans tabular-nums", variant === "outline" && "min-h-12! bg-transparent", className)} disabled={busy || disabled} onClick={onClick} {...rest}>
      {busy ? <Spinner className="text-current" /> : null}
      {children}
    </Button>
  );
}

export function Notice({ tone = "warning", title, children, testId }: { tone?: "warning" | "danger" | "info"; title: ReactNode; children?: ReactNode; testId?: string }) {
  const Icon = tone === "danger" ? TriangleAlert : CircleAlert;
  const colors = tone === "info" ? undefined : TONES[tone];
  return (
    <Alert role={tone === "info" ? "status" : "alert"} data-testid={testId} className={cn("grid gap-1 rounded-xl p-3", colors?.bg, colors?.border, colors?.text)}>
      <p className="flex items-start gap-2 font-semibold"><Icon aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{title}</span></p>
      {children ? <div className="min-w-0 pl-6 [overflow-wrap:anywhere]">{children}</div> : null}
    </Alert>
  );
}

/**
 * Offline, or a step that got no answer. Offline, nothing new can start; a step already sent waits
 * and goes through once the connection is back. A step with no answer offers Retry, which repeats
 * the same keyed step.
 */
export function ConnectionNotice({ lost, busy, onRetry }: { lost: boolean; busy: boolean; onRetry?: () => void }) {
  const online = useConnected();
  if (online && !lost) return null;
  const text = online ? t("pay.noAnswer") : busy ? t("pay.offlineSending") : lost ? t("pay.offlineRetry") : t("pay.offline");
  return (
    <Alert data-offline-line={online ? undefined : ""} data-testid="pay-offline" className={cn("grid gap-2 rounded-xl p-3", TONES.warning.bg, TONES.warning.border, TONES.warning.text)}>
      <AlertDescription className="flex items-start gap-2"><CloudOff aria-hidden className="mt-0.5 size-4 shrink-0" />{text}</AlertDescription>
      {lost && onRetry ? <Button variant="outline" className="h-11 bg-transparent" disabled={busy || !online} onClick={onRetry}>{busy ? <Spinner className="text-current" /> : <RefreshCw aria-hidden className="size-4" />}{t("pay.retry")}</Button> : null}
    </Alert>
  );
}

/** A refusal in place: the reload screen when the till isn't admitted, a sentence otherwise. */
export function ProblemNotice({ problem }: { problem: Problem | null }) {
  if (!problem || "lost" in problem) return null;
  if (problem.refusal.code === "TILL_NEEDS_RELOAD") return <TillReload />;
  return <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{payRefusalText(problem.refusal)}</p>;
}

/** "Change ฿500" once more cash was handed over than is due. */
export function CashChange({ received, due }: { received: number; due: number }) {
  if (received <= due) return null;
  return (
    <div role="status" className="flex items-center justify-between gap-3 rounded-xl bg-muted/50 p-4">
      <span className="text-sm">{t("pay.change", { amount: "" }).trim()}</span>
      <output data-testid="cash-change" className="text-[32px] leading-none font-semibold text-emerald-700 font-sans tabular-nums dark:text-emerald-400">{money(received - due)}</output>
    </div>
  );
}

/**
 * Check previous payment: an instruction this panel didn't show (a reload, another device, a
 * takeover). It names the earlier payment or give-back by method, amount and time and asks what
 * the terminal or drawer shows; it never repeats the instruction, so nothing is charged or
 * refunded twice from here.
 */
export function CheckPrevious({ leg, draft, busy, onRecord, onTendered }: {
  leg: PaymentLeg; draft?: number | null; busy: boolean;
  onRecord: (outcome: LegOutcome, extra: { received?: number; reference?: string }) => void;
  /** Keeps a corrected cash entry (or none, while short) for the next interruption. */
  onTendered?: (tendered: number | null) => void;
}) {
  const id = useId();
  const cash = leg.method === "cash";
  // PromptPay and a transfer land in the bank: there is no terminal to read, nor a slip number from one.
  const card = leg.method === "card";
  const tendered = draft === undefined ? leg.tendered : draft;
  const [received, setReceived] = useState(() => tendered == null ? "" : amountInput(String(satangToBaht(tendered))));
  const [reference, setReference] = useState(leg.reference ?? "");
  const value = parseMoneyInput(received) || 0;
  const giveBack = leg.direction === "giveBack";
  const at = leg.instructedAt ?? 0;
  const scan = useScanIgnored(!cash || giveBack);
  const title = giveBack ? (cash ? "pay.checkPreviousCashBack" : "pay.checkPreviousRefund") : cash ? "pay.checkPreviousCash" : "pay.checkPreviousPayment";
  return (
    <section aria-labelledby={`${id}-title`} data-testid="check-previous" className="grid gap-3">
      <div className={cn("grid gap-1 rounded-xl border p-3", TONES.warning.bg, TONES.warning.border, TONES.warning.text)}>
        <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-semibold"><TriangleAlert aria-hidden className="size-4 shrink-0" />{t(title)}</h3>
        <p className="pl-6 text-[15px] font-medium tabular-nums">{t("pay.previousLeg", { method: methodName(leg.method), amount: money(leg.amount), time: at ? payCopy.time(at) : "" }).replace(/ · $/, "")}</p>
        {giveBack ? <p className="pl-6 text-sm">{t("pay.previousGiveBackHint")}</p> : null}
        <p className="pl-6 text-sm">{t(cash ? "pay.drawerShows" : card ? "pay.terminalShows" : giveBack ? "pay.moneyReturned" : "pay.moneyArrived")}</p>
        {leg.state === "unknown" ? <p className="pl-6 text-xs">{t(cash || card ? "pay.unknownHint" : "pay.unknownBankHint")}</p> : null}
      </div>
      {cash && !giveBack ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-cash`} className="text-xs text-muted-foreground">{t("pay.cashReceived")}</Label>
          <Input id={`${id}-cash`} inputMode="decimal" autoComplete="off" className="h-12 text-right font-sans text-lg tabular-nums" value={received} onChange={(e) => {
            scan.clear();
            const text = amountInput(e.target.value);
            setReceived(text);
            const tendered = parseMoneyInput(text);
            onTendered?.(tendered >= leg.amount ? tendered : null);
          }} />
          {scan.note}
          <CashChange received={value} due={leg.amount} />
        </div>
      ) : card ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-ref`} className="text-xs text-muted-foreground">{t("pay.referenceOptional")}</Label>
          <Input id={`${id}-ref`} autoComplete="off" maxLength={160} className="h-11" value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
      ) : null}
      <div className="grid gap-2">
        <DeskButton busy={busy} disabled={cash && !giveBack && value < leg.amount} data-testid="previous-taken" onClick={() => onRecord("taken", cash ? (giveBack ? {} : { received: value }) : { reference: reference.trim() || undefined })}>
          {giveBack ? t("pay.givenBack") : cash && value < leg.amount ? t("pay.short", { amount: money(leg.amount - value) }) : t("pay.legTaken")}
        </DeskButton>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" className="h-12 bg-transparent" disabled={busy} onClick={() => onRecord("notTaken", {})}>{giveBack ? t("pay.notGivenBack") : t("pay.notTaken")}</Button>
          <Button variant="outline" className="h-12 bg-transparent" disabled={busy} onClick={() => onRecord("unknown", {})}>{t("pay.legUnknown")}</Button>
        </div>
      </div>
    </section>
  );
}

/**
 * Hand over (v27 Handover): the owner picks another admitted till; the payment continues there once
 * that till accepts. This till's own label is shown so staff can tell the tills apart.
 */
export function HandOver({ attempt, disabled }: { attempt: PaymentAttemptView; disabled?: boolean }) {
  const actions = usePayActions();
  const [chosen, setOpen] = useState(false);
  const asked = useHandOverAsked() === attempt.attemptId;
  const open = chosen || asked;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const tills = useHandoverTills(open);
  async function handOver(nextTillId: string) {
    setBusy(true);
    setProblem(null);
    try {
      await actions.handOver({ attemptId: attempt.attemptId, ownerRevision: attempt.ownerRevision, nextTillId });
    } catch (err) {
      setProblem(payProblem(err));
    } finally {
      setBusy(false);
    }
  }
  if (!open) {
    return (
      <Button variant="ghost" className="h-11 self-start px-3 text-sm text-muted-foreground" disabled={disabled} onClick={() => setOpen(true)} data-testid="pay-hand-over">
        {t("pay.handOver")}
      </Button>
    );
  }
  return (
    <section className="grid gap-2 rounded-xl border border-border p-3 text-sm" aria-label={t("pay.handOver")} data-testid="pay-hand-over-picker">
      <p className="text-muted-foreground">{t("pay.handOverHint")}</p>
      {tills?.thisTill ? <p className="text-xs text-muted-foreground">{t("pay.thisTill", { till: tills.thisTill })}</p> : null}
      {tills === undefined ? <Spinner /> : tills.tills.length ? (
        <div className="grid gap-2">
          {tills.tills.map((till) => (
            <Button key={till.tillId} variant="outline" className="h-12 bg-transparent" disabled={busy || disabled} onClick={() => void handOver(till.tillId)}>
              {busy ? <Spinner className="text-current" /> : null}{t("pay.handOverTo", { till: tills.tills.some((other) => other.tillId !== till.tillId && other.label === till.label) ? `${till.label} · ${till.tillId.slice(-8)}` : till.label })}
            </Button>
          ))}
        </div>
      ) : <p>{t("pay.noOtherTill")}</p>}
      <Button variant="ghost" className="h-11 justify-self-start px-3" disabled={busy} onClick={() => { setOpen(false); askHandOver(null); }}>{t("pay.keepPayment")}</Button>
      <ConnectionNotice lost={problem !== null && "lost" in problem} busy={busy} />
      <ProblemNotice problem={problem} />
    </section>
  );
}

/**
 * Another till is taking this order's payment. A manager can take over after checking the terminal;
 * a payment handed over to this till is accepted here by anyone at it.
 */
export function InProgressElsewhere({ attempt, compact, onTakenOver }: { attempt: PaymentAttemptView; compact?: boolean; onTakenOver?: () => void }) {
  const actions = usePayActions();
  const manager = useStaffAccess().capabilities.approve;
  const handed = attempt.handedOverTo ?? null;
  const [stopped, setStopped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const id = useId();
  const staff = attempt.staffName || t("pay.anotherTill");
  async function takeOver() {
    setBusy(true);
    setProblem(null);
    try {
      await actions.takeOver({ orderId: attempt.orderId, ownerRevision: attempt.ownerRevision, stoppedPreviousOperator: stopped });
      onTakenOver?.();
    } catch (err) {
      setProblem(payProblem(err));
    } finally {
      setBusy(false);
    }
  }
  if (handed?.here) {
    return (
      <div className={cn("grid gap-2", compact && "text-sm")} data-testid="payment-handed-here">
        <Notice tone="info" title={t("pay.handedOverHere")}>{handed.label ? <p className="font-medium">{handed.label}</p> : null}<p>{t("pay.acceptHint")}</p></Notice>
        <DeskButton busy={busy} onClick={() => void takeOver()}>{t("pay.acceptHandover")}</DeskButton>
        <ConnectionNotice lost={problem !== null && "lost" in problem} busy={busy} onRetry={() => void takeOver()} />
        <ProblemNotice problem={problem} />
      </div>
    );
  }
  return (
    <div className={cn("grid gap-2", compact && "text-sm")} data-testid="payment-elsewhere">
      <Notice title={handed ? t("pay.handedOverTo", { till: handed.label || t("pay.anotherTill") }) : t("pay.inProgressOn", { till: attempt.tillLabel || t("pay.anotherTill"), staff: attempt.staffName || "" }).replace(/ · $/, "")}>
        {manager ? null : <p>{t("pay.managerTakesOver")}</p>}
      </Notice>
      {manager ? (
        <>
          <label htmlFor={`${id}-stopped`} className="flex min-h-11 items-center gap-3 text-sm">
            <input id={`${id}-stopped`} type="checkbox" className="size-5" checked={stopped} onChange={(e) => setStopped(e.target.checked)} />
            {t("pay.operatorStopped", { staff })}
          </label>
          <Button variant="outline" className="h-12 bg-transparent" disabled={busy || !stopped} onClick={() => void takeOver()}>{busy ? <Spinner className="text-current" /> : null}{t("pay.takeOver")}</Button>
        </>
      ) : null}
      <ConnectionNotice lost={problem !== null && "lost" in problem} busy={busy} onRetry={() => void takeOver()} />
      <ProblemNotice problem={problem} />
    </div>
  );
}

/** This till can't take payment: its admission failed, or a manager retired it (a reload would not help). */
export function TillReload({ retired = false }: { retired?: boolean }) {
  if (retired) return <Notice testId="till-retired" title={t("pay.tillRetired")}><p>{t("pay.tillRetiredBody")}</p></Notice>;
  return (
    <div className="grid gap-2" data-testid="till-reload">
      <Notice title={t("pay.reloadToContinue")}><p>{t("pay.reloadBody")}</p></Notice>
      <Button className="h-12" onClick={() => window.location.reload()}><RefreshCw aria-hidden className="size-4" />{t("pay.reload")}</Button>
    </div>
  );
}

/** What the order panel shows instead of its pay buttons while an attempt holds the order. */
export function PaymentLock({ view, attempt, onResume }: { view: OrderView; attempt: PaymentAttemptView | null | undefined; onResume: () => void }) {
  if (attempt === undefined) return <div className="grid h-14 place-items-center"><Spinner /></div>;
  if (!attempt || !attempt.mine) {
    const fallback: PaymentAttemptView = attempt ?? {
      attemptId: view.paymentAttempt!._id, orderId: view.order._id, status: view.paymentAttempt!.status, ownerRevision: view.paymentAttempt!.ownerRevision,
      tillLabel: "", staffName: "", mine: false, due: view.paymentAttempt!.due, legs: [], vouchers: [], refusal: null, recovery: null, startedAt: 0,
    };
    return <InProgressElsewhere attempt={fallback} compact onTakenOver={onResume} />;
  }
  const refused = attempt.status === "refused" && attempt.legs.some((leg) => leg.state === "taken");
  return (
    <div className="grid gap-2" data-testid="payment-lock">
      {refused ? <Notice tone="danger" title={t("buttons.moneyTakenSaleNotSaved")} /> : null}
      <DeskButton onClick={onResume}>{t("pay.resumePayment")}</DeskButton>
    </div>
  );
}
