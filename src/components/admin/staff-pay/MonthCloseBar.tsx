import { useConvex, useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { shiftMonth } from "convex/shared/calendar";
import { PAY_REASON_MAX, reasonProblem, UNDO_PAID_MS } from "convex/shared/staffPay/month";
import { METRICS_FINAL_DAY } from "convex/shared/staffPay/metrics";
import { CircleCheck, Download, Lock } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { HoldButton, PLAIN_CONFIRM_TONE, ignoreKeyRepeat } from "@/components/ui/hold-button";
import { ReasonField } from "@/components/ui/reason-field";
import type { useToast } from "@/components/ui/toast";
import { toCsv } from "@/lib/admin/csv";
import { errorText } from "@/shared/format/errors";
import { TellPaidBox, useTellPaid } from "./TellPaid";
import { challengeWarningText, csvFileName, dayPayMissing, firstNames, monthName, type MonthReport } from "./month-view";

type Notify = ReturnType<typeof useToast>["show"];

const REOPEN_CHIPS = ["Missed a sale", "Wrong salary", "Fix a mistake"] as const;
const HOLD_HINT = "Press and hold for 1 second";

/** Payroll CSV: one row per person, built from services.pay.months.exportRows; spreadsheet formulas are neutralised. */
function PayrollCsvButton({ month }: { month: string }) {
  const convex = useConvex();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function download() {
    setBusy(true);
    setError("");
    try {
      const result = await convex.query(api.services.pay.months.exportRows, { month });
      if (!result.enabled) {
        setError("Staff pay is switched off.");
        return;
      }
      const url = URL.createObjectURL(new Blob([toCsv([result.header, ...result.rows])], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = csvFileName(month);
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(errorText(err, "Couldn’t export the payroll. Try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid justify-items-start gap-1">
      <Button size="sm" variant="ghost" className="-ms-3" disabled={busy} onClick={() => void download()}>
        <Download aria-hidden className="size-4" />
        {busy ? "Exporting…" : "Payroll CSV"}
      </Button>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

/**
 * The foot of Pay › Month. A past open month can be closed (top-ups and challenge bonuses are written and the month
 * locks); a closed month can be marked paid, for everybody not ticked yet, which only records it; Undo follows each in the toast. Every change
 * sends the revision it was made from, so a stale screen or Undo is refused. Every month offers the payroll CSV.
 */
export function MonthCloseBar({ report, notify }: { report: MonthReport; notify: Notify }) {
  const { month, currentMonth, status } = report;
  const label = monthName(month, currentMonth);
  const current = monthName(currentMonth, currentMonth);
  const close = useMutation(api.services.pay.months.close);
  const reopen = useMutation(api.services.pay.months.reopen);
  const markPaid = useMutation(api.services.pay.months.markPaid);
  const undoPaid = useMutation(api.services.pay.months.undoPaid);
  const { tell } = useTellPaid(report);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [reopening, setReopening] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function run<T>(action: () => Promise<T>, done: (result: T) => void) {
    setError("");
    try {
      const result = await action();
      setConfirming(false);
      done(result);
      return true;
    } catch (err) {
      setError(errorText(err, "That didn’t save. Try again."));
      return false;
    }
  }
  const closeMonth = () => run(() => close({ month, expectedRevision: status.revision }), ({ revision }) =>
    notify(`${label} closed. Later changes count in ${current}.`, { label: "Undo", run: () => reopen({ month, reason: "Undo close", expectedRevision: revision }) }));
  const pay = () => run(() => markPaid({ month, expectedRevision: status.revision, ...(tell ? { tell } : {}) }), ({ revision }) =>
    notify(`${label} marked paid.${tell ? " They’ll be told." : ""}`, { label: "Undo", lasts: UNDO_PAID_MS, run: () => undoPaid({ month, expectedRevision: revision }) }));

  async function submitReopen() {
    const problem = reasonProblem(reopening ?? "");
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    const ok = await run(() => reopen({ month, reason: (reopening ?? "").trim(), expectedRevision: status.revision }), () => notify(`${label} reopened.`));
    setSaving(false);
    if (ok) setReopening(null);
  }

  const ticked = report.people.filter((person) => person.paid).length;
  const noDayPay = report.people.filter(dayPayMissing).map((person) => person.name);
  const notReady = report.partial
    ? "Some records weren’t counted, so this month can’t be closed yet."
    : report.challenges && !report.challenges.final
      ? `Challenge results are final on ${METRICS_FINAL_DAY} ${monthName(shiftMonth(month, 1), currentMonth)}. Close it then.`
      : "";

  let text: string;
  let action: ReactNode = null;
  if (status.state === "paid") {
    text = `${label} is paid. Mark paid only records it; no money moved.`;
  } else if (status.state === "closed") {
    text = `${label} is locked. Refunds and seller changes from now on count in ${current}.${ticked ? ` ${ticked} of ${report.people.length} marked paid; to reopen it, take that back first.` : ""}`;
    action = confirming ? (
      <PlainConfirm label={`Mark ${label} paid?`} confirm="Mark paid" onCancel={() => setConfirming(false)} onConfirm={() => void pay()} />
    ) : (
      <HoldButton
        key="paid"
        tone="calm"
        label={<><CircleCheck aria-hidden className="size-4" />{ticked ? "Hold to mark the rest paid" : "Hold to mark paid"}</>}
        doneLabel="Marked paid"
        copy={{ hint: HOLD_HINT, holding: `Keep holding to mark ${label} paid`, seconds: (s) => `${s} s`, busy: "Saving…", done: "Marked paid", fallback: "Use a confirm button instead" }}
        onConfirm={pay}
        onFallback={() => setConfirming(true)}
      />
    );
  } else if (month < currentMonth) {
    text = `Closing locks ${label} for payroll. Anything changed later counts in the month it happens.`;
    const blocked = !report.closable || !!notReady;
    action = confirming && !blocked ? (
      <PlainConfirm label={`Close ${label}?`} confirm={`Close ${label}`} onCancel={() => setConfirming(false)} onConfirm={() => void closeMonth()} />
    ) : (
      <HoldButton
        key="close"
        tone="calm"
        label={<><Lock aria-hidden className="size-4" />Hold to close {label}</>}
        doneLabel="Closed"
        disabled={blocked}
        resetKey={status.revision}
        copy={{ hint: HOLD_HINT, holding: `Keep holding to close ${label}`, seconds: (s) => `${s} s`, busy: "Closing…", done: "Closed", fallback: "Use a confirm button instead" }}
        onConfirm={closeMonth}
        onFallback={blocked ? undefined : () => setConfirming(true)}
      />
    );
  } else {
    text = `${label} is open. It can be closed from 1 ${monthName(shiftMonth(month, 1), currentMonth)}.`;
  }

  return (
    <section aria-label={`Close ${label}`} className="grid gap-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid max-w-[46ch] gap-2">
          <p className="text-sm text-muted-foreground">{text}</p>
          {status.state === "open" && month < currentMonth ? (
            <>
              {report.challengeWarnings.map((warning) => (
                <p key={warning.challengeId} className="text-xs text-amber-800 dark:text-amber-300">{challengeWarningText(warning)}</p>
              ))}
              {noDayPay.length ? <p className="text-xs text-amber-800 dark:text-amber-300">Pay by the day or hour isn’t added yet for {firstNames(noDayPay)}. Open them under By person to add it.</p> : null}
              {notReady ? <p className="text-xs text-amber-800 dark:text-amber-300">{notReady}</p> : null}
            </>
          ) : null}
          <PayrollCsvButton month={month} />
        </div>
        {action ? <div className="grid w-full gap-2 sm:w-72"><TellPaidBox report={report} />{action}</div> : null}
      </div>
      {status.state === "closed" && !ticked ? (
        reopening === null ? (
          <div>
            <Button variant="ghost" size="sm" onClick={() => { setError(""); setReopening(""); }}>Reopen {label}…</Button>
          </div>
        ) : (
          <div className="grid gap-2">
            <p className="text-sm">Reopening removes {label}’s top-ups and challenge bonuses until it closes again. Changes already counted in {current} stay there.</p>
            <ReasonField value={reopening} onChange={setReopening} chips={REOPEN_CHIPS} maxLength={PAY_REASON_MAX} disabled={saving} compact />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" disabled={saving} onClick={() => void submitReopen()}>Reopen</Button>
              <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setReopening(null); setError(""); }}>Cancel</Button>
            </div>
          </div>
        )
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </section>
  );
}

function PlainConfirm({ label, confirm, onCancel, onConfirm }: { label: string; confirm: string; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span className="text-xs font-medium">{label}</span>
      <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      <Button size="sm" variant="outline" className={PLAIN_CONFIRM_TONE.calm} onKeyDown={ignoreKeyRepeat} onClick={onConfirm}>{confirm}</Button>
    </div>
  );
}
