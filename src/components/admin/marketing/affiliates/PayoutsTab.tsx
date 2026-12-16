import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, CircleDollarSign, Download, FileText } from "lucide-react";
import { resortTodayIso } from "convex/shared/time";
import { useEffect, useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { HoldButton, ignoreKeyRepeat } from "@/components/ui/hold-button";
import { Input } from "@/components/ui/input";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Row } from "@/components/ui/layout/row";
import { SelectField } from "@/components/ui/select-field";
import { Skeleton } from "@/components/ui/skeleton";
import { Toast, useToast } from "@/components/ui/toast";
import { formatDate, formatDateRange, formatDateTime } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { Callout } from "../MarketingBits";
import { useMarketingAccess } from "../MarketingAccess";
import { ChecksRow } from "./payouts/PayoutChecks";
import { downloadCsv, StatementsTable, transferListCsv } from "./payouts/StatementsTable";
import { money, monthName, type PayoutRun } from "./payouts/types";

/**
 * The payout run. One period's statements, the pre-pay checks that gate each partner's
 * row (the calm hold button pays every row whose checks pass), inline 40(2) withholding for Thai
 * individuals, the transfer date, the transfer list (CSV) and the print views. The app never moves money:
 * the owner transfers in their bank, then marks the rows paid here (Undo for 10 minutes, for whoever
 * marked them or the owner). Admin copy is English.
 */

const WRAP = "mx-auto grid w-full min-w-0 max-w-7xl gap-3 px-4 py-4 sm:px-6";

export function PayoutsTab() {
  const { capabilities } = useMarketingAccess();
  if (!capabilities.payouts) {
    return (
      <div className={WRAP}>
        <Callout title="Payouts are for the owner and finance">Ask the owner for the finance role to see statements and mark payouts.</Callout>
      </div>
    );
  }
  return <Payouts />;
}

function Payouts() {
  const [period, setPeriod] = useState<string>();
  const view = useQuery(api.marketing.statements.run, period ? { period } : {});
  const toast = useToast();
  if (view === undefined) {
    return (
      <div className={WRAP} role="status">
        <span className="sr-only">Loading payouts…</span>
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  const closes = formatDate(view.open.closesOn, { style: "short" });
  if (!view.enabled) {
    return (
      <div className={WRAP}>
        <Callout title="The affiliate programme is off">Statements close once it is switched on (AFFILIATE_PROGRAMME_ENABLED).</Callout>
      </div>
    );
  }
  if (!view.run) {
    return (
      <div className={WRAP}>
        <PaneHeader title="Payouts" description={`Commission ${formatDateRange(view.open.periodFrom, view.open.periodTo)} closes into statements on ${closes}.`} />
        <Callout title="No statements yet">The first statements close on {closes}. Partners under the minimum payout carry over.</Callout>
      </div>
    );
  }
  return (
    <div className={WRAP}>
      <RunView
        key={view.run.periodTo}
        run={view.run}
        periods={view.periods}
        unpaidEarlier={view.unpaidEarlier}
        withholdingEnabled={view.withholdingEnabled}
        onPeriod={setPeriod}
        notify={toast.show}
      />
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </div>
  );
}

/** “February payout” for a monthly run (named by its payday); “Payout · 15 Jan” every two weeks. */
function runTitle(run: PayoutRun) {
  const monthly = run.periodFrom.endsWith("-01") && run.payBy.slice(0, 7) !== run.periodTo.slice(0, 7);
  return monthly ? `${monthName(run.payBy)} payout` : `Payout · ${formatDate(run.payBy, { style: "short" })}`;
}

const commissionOf = (run: PayoutRun) =>
  run.periodFrom.endsWith("-01") && run.periodTo.slice(0, 7) === run.periodFrom.slice(0, 7)
    ? `${monthName(run.periodFrom)} commission`
    : `${formatDateRange(run.periodFrom, run.periodTo)} commission`;

function openChecks(run: PayoutRun) {
  return run.checks.reduce((total, check) => total + check.failing.length, 0);
}

function RunBadge({ run }: { run: PayoutRun }) {
  if (run.paid) return <StatusBadge tone="success" label="Paid" />;
  if (!run.rows.some((row) => row.status === "closed")) return <StatusBadge tone="muted" label="Nothing to pay" />;
  if (run.ready) return <StatusBadge tone="info" label="Ready to pay" />;
  const open = openChecks(run);
  return <StatusBadge tone="warning" label={`${open} ${open === 1 ? "check" : "checks"} open`} />;
}

type Notify = ReturnType<typeof useToast>["show"];

/** True until `until` passes, on a client timer: the query alone would leave Undo on screen after its window. */
function useOpenUntil(until: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return;
    const delay = Math.min(Math.max(until - Date.now(), 0) + 50, 2_147_483_647);
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [until]);
  return until !== null && until > now;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** “฿7,585.40 marked paid · 2 statements · 1 carried over”. */
function paidText(result: { statements: number; carried: number; total: number }) {
  const parts = [
    result.statements ? `${money(result.total)} marked paid · ${plural(result.statements, "statement", "statements")}` : null,
    result.carried ? `${plural(result.carried, "statement carries", "statements carry")} over` : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

function RunView({ run, periods, unpaidEarlier, withholdingEnabled, onPeriod, notify }: {
  run: PayoutRun; periods: string[]; unpaidEarlier: string[]; withholdingEnabled: boolean; onPeriod: (period: string) => void; notify: Notify;
}) {
  const markPaid = useMutation(api.marketing.statements.markPaid);
  const undoPaid = useMutation(api.marketing.statements.undoPaid);
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [today] = useState(() => resortTodayIso());
  const [paidOn, setPaidOn] = useState(today);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const undoOpen = useOpenUntil(run.undoUntil);
  const due = run.rows.filter((row) => row.status === "closed");
  // Each row is paid on its own checks; a row that fell under the minimum after close carries instead.
  const payable = due.filter((row) => row.ready);
  const waiting = due.length - payable.length;
  const total = payable.reduce((sum, row) => sum + (row.carry ? 0 : row.net), 0);
  const expected = payable.map((row) => ({ statementId: row.statementId, revision: row.revision }));
  const printAll = `/admin/marketing/affiliates/statement/all?period=${run.periodTo}` as const;

  async function undo() {
    await undoPaid({ period: run.periodTo });
  }
  async function pay() {
    setError("");
    try {
      const transferRefs = Object.fromEntries(
        Object.entries(refs).filter(([id, ref]) => ref.trim() && expected.some((item) => item.statementId === id)),
      ) as Record<Id<"affiliateStatements">, string>;
      const result = await markPaid({ period: run.periodTo, expected, expectedTotal: total, paidOn, ...(Object.keys(transferRefs).length ? { transferRefs } : {}) });
      setRefs({});
      notify(paidText(result), result.statements ? { label: "Undo", run: undo } : undefined);
      return true;
    } catch (failure) {
      setError(errorText(failure, "Couldn't mark the run paid. Try again."));
      return false;
    }
  }
  const undoButton = undoOpen ? (
    <Button size="sm" variant="ghost" onClick={() => void undo().catch((failure: unknown) => setError(errorText(failure, "Couldn't undo. Try again.")))}>Undo</Button>
  ) : null;

  return (
    <>
      <PaneHeader
        title={runTitle(run)}
        badge={<RunBadge run={run} />}
        description={`${commissionOf(run)} · ${run.totals.statements} ${run.totals.statements === 1 ? "partner" : "partners"} · pay by ${formatDate(run.payBy, { style: "short" })} · transfer in your bank, then mark it here`}
        actions={
          <>
            {periods.length > 1 ? (
              <SelectField
                aria-label="Payout run"
                className="h-9 w-auto min-w-40"
                value={run.periodTo}
                onValueChange={onPeriod}
                options={periods.map((period) => ({ value: period, label: `Ending ${formatDate(period)}` }))}
              />
            ) : null}
            <Button size="sm" variant="outline" disabled={!payable.length} onClick={() => downloadCsv(`transfers-${run.periodTo}.csv`, transferListCsv(payable))}>
              <Download className="size-4" aria-hidden="true" />Transfer list
            </Button>
            <ButtonLink size="sm" variant="outline" href={printAll} target="_blank" rel="noopener">
              <FileText className="size-4" aria-hidden="true" />Statements
            </ButtonLink>
          </>
        }
      />
      {unpaidEarlier[0] ? (
        <Row
          variant="card"
          tone="warning"
          onClick={() => onPeriod(unpaidEarlier[0]!)}
          leading={<AlertTriangle className="size-4 text-amber-700" aria-hidden="true" />}
          title={`${plural(unpaidEarlier.length, "earlier run", "earlier runs")} unpaid`}
          subtitle={`Ending ${formatDate(unpaidEarlier[0])} still has statements to pay`}
          meta={<span className="text-xs font-medium">Open</span>}
        />
      ) : null}
      {run.partial ? <Callout tone="warning" title="Showing the first 200 partners">This run has more statements than one page shows.</Callout> : null}
      {!run.paid && due.length ? <ChecksRow run={run} /> : null}
      <StatementsTable run={run} withholdingEnabled={withholdingEnabled} refs={refs} onRef={(id, ref) => setRefs((now) => ({ ...now, [id]: ref }))} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 flex-1 basis-60 gap-1 text-xs text-muted-foreground">
          <p>
            {run.paid
              ? `Marked paid by ${run.paidByEmail ?? "—"} · ${run.paidAt ? formatDateTime(run.paidAt) : ""}.${run.totals.certificates ? ` ${run.totals.certificates} ${run.totals.certificates === 1 ? "partner gets" : "partners get"} a 50 ทวิ in their portal.` : ""}`
              : `This doesn't move money. Transfer each amount in your bank, then mark it paid here.${withholdingEnabled ? " Withholding follows the payee type in Settings; your accountant confirms the rates." : ""}`}
          </p>
          {!run.paid && run.paidAt ? (
            <p className="flex flex-wrap items-center gap-2">
              <span>Last marked paid by {run.paidByEmail ?? "—"} · {formatDateTime(run.paidAt)}</span>
              {undoButton}
            </p>
          ) : null}
        </div>
        {run.paid ? (
          <div className="flex flex-wrap items-center gap-2">
            {undoButton}
            <ButtonLink size="sm" variant="outline" href={printAll} target="_blank" rel="noopener">
              <Download className="size-4" aria-hidden="true" />Download statements
            </ButtonLink>
          </div>
        ) : !due.length ? null : (
          <div className="grid w-full gap-2 sm:w-72">
            <label className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">Transfer date</span>
              <Input type="date" className="h-8 w-40 text-xs" min={run.closedOn} max={today} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} />
            </label>
            {confirming ? (
              <div className="flex flex-wrap items-center justify-end gap-2" data-testid="mark-paid-confirm">
                <span className="text-xs font-medium">Mark {money(total)} as paid?</span>
                <Button size="sm" variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
                <Button size="sm" disabled={!payable.length || !paidOn} onKeyDown={ignoreKeyRepeat} onClick={() => void pay().then((ok) => ok && setConfirming(false))}>Mark paid</Button>
              </div>
            ) : (
              <HoldButton
                tone="calm"
                label={<><CircleDollarSign className="size-4" aria-hidden="true" />{payable.length ? <>Hold to mark {money(total)} paid</> : "Nothing ready to pay"}</>}
                doneLabel="Marked paid"
                disabled={!payable.length || !paidOn}
                resetKey={JSON.stringify([expected, total])}
                copy={{ hint: "Press and hold for 1 second", holding: "Keep holding to mark paid", seconds: (s) => `${s} s`, busy: "Saving…", done: "Marked paid", fallback: "Use a confirm button instead" }}
                onConfirm={pay}
                onFallback={() => setConfirming(true)}
              />
            )}
            {!payable.length ? <span className="text-right text-[11px] text-muted-foreground">Opens once the checks pass.</span>
              : waiting ? <span className="text-right text-[11px] text-muted-foreground">Pays {payable.length} of {due.length} · {waiting} waiting on checks</span>
              : null}
          </div>
        )}
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </>
  );
}
