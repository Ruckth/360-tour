import { api } from "convex/_generated/api";
import { useMutation } from "convex/react";
import { Check, FileText } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { toCsv } from "@/lib/admin/csv";
import Link from "@/platform/link";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { WITHHOLDING_402 } from "../programme-copy";
import { money, monthName, whole, type PayoutRow, type PayoutRun } from "./types";

/** “Carried to Mar” (carry over on) or “Waits for ฿500” (wait); a minus always carries. */
function carriedLabel(row: Pick<PayoutRow, "gross" | "carriedTo" | "carryOver" | "minPayout">, monthly: boolean) {
  const to = row.carriedTo ? (monthly ? monthName(row.carriedTo).slice(0, 3) : formatDate(row.carriedTo, { style: "short" })) : "next payday";
  if (row.gross < 0) return `Minus carried to ${to}`;
  return row.carryOver ? `Carried to ${to}` : `Waits for ${whole(row.minPayout)}`;
}

const CHECK_LABEL = { approved: "In review", late: "Sale changed", method: "Needs details", tax: "Needs ID", withholding: "Needs 40(2)", changed: "Confirm details", resort: "Needs resort tax ID" } as const;

function rowStatus(row: PayoutRow, run: PayoutRun) {
  if (row.status === "paid") return <StatusBadge tone="success" label="Paid" />;
  if (row.status === "carried") return <StatusBadge tone="muted" label={carriedLabel(row, run.periodFrom.endsWith("-01"))} />;
  const open = row.checks.find((check) => !check.ok);
  if (open) return <StatusBadge tone="warning" label={CHECK_LABEL[open.key]} />;
  if (row.carry) return <StatusBadge tone="muted" label={row.gross < 0 ? "Minus carries over" : `Under ${whole(row.minPayout)} · carries over`} />;
  return row.net === 0 ? <StatusBadge tone="muted" label="Nothing to transfer" /> : <StatusBadge tone="neutral" label="To pay" />;
}

/** Why a row is left out of this payment: its first open check. */
const blockedWhy = (row: PayoutRow) => (row.status === "closed" && !row.ready ? row.checks.find((check) => !check.ok)?.detail ?? null : null);

const payToText = (row: PayoutRow) => (row.payTo ? `${row.payTo.bank} ${row.payTo.account}` : "No payout details");

export function StatementsTable({ run, withholdingEnabled, refs, onRef }: {
  run: PayoutRun; withholdingEnabled: boolean; refs: Record<string, string>; onRef: (statementId: string, ref: string) => void;
}) {
  const refColumn = !run.paid && run.rows.some((row) => row.status === "closed" && row.ready && row.net > 0);
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="admin-eyebrow border-b border-border bg-muted/40">
          <tr>
            <th scope="col" className="px-3 py-2">Partner</th>
            <th scope="col" className="px-3 py-2 text-right">Commission</th>
            <th scope="col" className="px-3 py-2 text-right">Tax withheld</th>
            <th scope="col" className="px-3 py-2 text-right">Transfer</th>
            {refColumn ? <th scope="col" className="px-3 py-2">Bank ref</th> : null}
            <th scope="col" className="px-3 py-2">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {run.rows.map((row) => (
            <tr key={row.statementId} data-testid="payout-row">
              <td className="px-3 py-2">
                {/* The partner's own statement (print view, its 50 ทวิ once paid). */}
                <Link
                  href={`/admin/marketing/affiliates/statement/${row.statementId}`}
                  target="_blank"
                  rel="noopener"
                  aria-label={`${row.name} statement`}
                  className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {row.name}
                  <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
                <span className="block text-xs text-muted-foreground">{[row.payeeLabel, payToText(row)].filter(Boolean).join(" · ")}</span>
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {whole(row.gross)}
                {row.reversals || row.carriedIn ? (
                  <span className="block text-[11px] text-muted-foreground">
                    {[row.reversals ? `${money(row.reversals)} refunds` : null, row.carriedIn ? `${money(row.carriedIn)} carried in` : null].filter(Boolean).join(" · ")}
                  </span>
                ) : null}
              </td>
              <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                {withholdingEnabled && row.status === "closed" && row.withholding?.payee === "individual" && row.net + row.withholding.amount > 0
                  ? <WithholdingInput key={`${row.statementId}:${row.revision}`} row={row} />
                  : row.withholding?.amount ? money(row.withholding.amount) : "—"}
              </td>
              <td className="px-3 py-2 text-right font-medium tabular-nums">{row.status === "carried" || row.carry ? "—" : money(row.net)}</td>
              {refColumn ? (
                <td className="px-3 py-2">
                  {row.status === "closed" && row.ready && row.net > 0 ? (
                    <Input aria-label={`Bank reference for ${row.name}`} className="h-8 w-32 max-w-full text-xs" maxLength={60} placeholder="Optional" value={refs[row.statementId] ?? ""} onChange={(event) => onRef(row.statementId, event.target.value)} />
                  ) : null}
                </td>
              ) : null}
              <td className="px-3 py-2">
                <span className="grid justify-items-start gap-0.5">
                  {rowStatus(row, run)}
                  {blockedWhy(row) ? <span className="text-[11px] text-muted-foreground">{blockedWhy(row)} · not in this payment</span> : null}
                  {row.transferRef ? <span className="text-[11px] text-muted-foreground">Ref {row.transferRef}</span> : null}
                  {row.certificateNo ? <span className="text-[11px] text-muted-foreground">50 ทวิ {row.certificateNo}</span> : null}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** “51.40” → 5140 satang; null when it isn't a baht amount with at most two decimals. */
export function parseBaht(text: string): number | null {
  const clean = text.replace(/[฿,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [baht, satang = ""] = clean.split(".");
  return Number(baht) * 100 + Number(satang.padEnd(2, "0"));
}
const bahtInput = (satang: number) => (satang / 100).toFixed(2);

/** A Thai individual's 40(2) withholding: progressive, so finance enters what the accountant confirms. */
function WithholdingInput({ row }: { row: PayoutRow }) {
  const save = useMutation(api.marketing.statements.setWithholding);
  const confirmed = row.withholding?.confirmed ?? false;
  const [text, setText] = useState(confirmed ? bahtInput(row.withholding?.amount ?? 0) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const amount = parseBaht(text);
  const changed = amount !== null && (!confirmed || amount !== row.withholding?.amount);
  async function submit() {
    if (amount === null) return;
    setBusy(true);
    setError("");
    try {
      await save({ statementId: row.statementId, amount, expectedRevision: row.revision });
    } catch (failure) {
      setError(errorText(failure, "Couldn't save the amount."));
      setBusy(false);
    }
  }
  return (
    <form className="grid justify-items-end gap-1" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <span className="flex items-center gap-1.5">
        <InfoTip label="About 40(2) withholding">{WITHHOLDING_402}</InfoTip>
        <Input
          aria-label={`40(2) withholding for ${row.name}`}
          inputMode="decimal"
          className="h-8 w-24 text-right text-xs tabular-nums"
          placeholder="0.00"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" size="sm" variant={changed ? "outline" : "ghost"} disabled={!changed || busy}>
          {busy ? <Spinner label="Saving…" className="text-current" /> : confirmed && !changed ? <Check className="size-3.5" aria-hidden="true" /> : null}
          {confirmed && !changed ? "Confirmed" : "Confirm"}
        </Button>
      </span>
      {!confirmed && !error ? <span className="text-[11px] text-amber-800 dark:text-amber-300">Not confirmed</span> : null}
      {error ? <span role="alert" className="text-[11px] text-destructive">{error}</span> : null}
    </form>
  );
}

/** The transfer list the owner works through in their bank: partner, method, masked account, amount, reference. */
export function transferListCsv(rows: readonly PayoutRow[]) {
  return toCsv([
    ["Partner", "Method", "Account", "Amount (THB)", "Reference"],
    ...rows.filter((row) => row.status !== "carried" && !row.carry && row.net > 0).map((row) => [
      row.name,
      row.payTo?.bank ?? "",
      row.payTo?.account ?? "",
      (row.net / 100).toFixed(2),
      row.transferRef ?? row.reference,
    ]),
  ]);
}

export function downloadCsv(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
