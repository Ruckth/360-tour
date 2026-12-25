import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { changeText, hasMoney, moneyText, opensPayments, paymentText, statusText, transactionText, transactionWhen, type TransactionRow } from "@/components/admin/customers/customer-transactions";
import { bookingPath } from "@/components/admin/customers/customer-stays";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { orderPath } from "@/components/checkout/checkout-source";
import { Button } from "@/components/ui/button";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { cn } from "@/lib/utils";
import { billsIn, entryPapers, ownPayments, refundOf, type Entry } from "../join";
import { paperName, type MoneyRow, type Paper } from "../model";
import type { Target } from "./use-take-payment";

export type DetailsProps = {
  customerId: Id<"customers">; all: readonly Paper[]; papers: ReadonlyMap<string, Paper[]>; mayRefund: boolean;
  onOpen: (paper: Paper) => void; onRefund: (target: Target) => void;
  /** Bills of nobody's yet, with the stay or visit each is opened through, so the customer is put on it. */
  payerless: ReadonlyMap<Id<"orders">, Target>;
  /** Visits "To pay" already offers. */
  toPay: ReadonlySet<string>; busy: boolean; onTake: (target: Target) => void;
};

const link = "inline-flex min-h-11 items-center justify-self-start text-sm underline underline-offset-4";

/**
 * What can be done with a row: its other papers, refund, take payment. `open` is the paper already
 * on screen, which prints and sends itself.
 */
export function EntryActions({ entry, open, all, papers, mayRefund, onOpen, onRefund, toPay, busy, onTake }: DetailsProps & { entry: Entry; open?: Paper["ref"] }) {
  const own = entryPapers(entry, papers), shown = open ? JSON.stringify(open) : null;
  const refunds = mayRefund ? entry.rows.filter(hasMoney).flatMap((row) => { const target = refundOf(row); return target ? [{ row, target }] : []; }) : [];
  // A visit still to come isn't in "To pay"; its row offers it.
  const early = entry.rows.flatMap((row) => row.kind === "visit" && row.status === "upcoming" && row.visitStatus === "booked" && !row.onBill && row.currency === "THB" && (row.amount ?? 0) > 0 && !toPay.has(row.appointmentId) ? [row] : []);
  // The open paper's own panel already opens the receipts of its refunds, so they aren't offered twice.
  const listed = new Set<string>(all.find((paper) => JSON.stringify(paper.ref) === shown)?.refunds.map((refund) => refund.snapshotId));
  const others = own.filter((paper) => JSON.stringify(paper.ref) !== shown && !("snapshotId" in paper.ref && listed.has(paper.ref.snapshotId)));
  if (!others.length && !refunds.length && !early.length) return null;
  return (
    <div className="flex flex-wrap items-start gap-2">
      {others.map((paper) => (
        <Button key={JSON.stringify(paper.ref)} type="button" variant="outline" data-kind={paper.kind} className={cn("h-auto min-h-11 whitespace-normal text-left", paper.status !== "issued" && "text-muted-foreground line-through")} onClick={() => onOpen(paper)}>
          {paperName(paper)}
        </Button>
      ))}
      {early.map((row) => <Button key={row.key} type="button" variant="outline" className="min-h-11" disabled={busy} aria-label={`Take payment: ${row.service}`} onClick={() => onTake({ appointmentId: row.appointmentId })}>Take payment</Button>)}
      {refunds.map(({ row, target }) => {
        // After money has gone back, the button says what is still there to give.
        const left = row.status === "partRefunded" && row.paid ? moneyText(row.paid, row.currency) : null;
        return <Button key={row.key} type="button" variant="outline" className="h-auto min-h-11 whitespace-normal" aria-label={`Refund ${transactionText(row).title}${left ? `, ${left} left` : ""}`} onClick={() => onRefund(target)}>{refunds.length > 1 ? `Refund ${transactionText(row).title}` : "Refund"}{left ? `, ${left} left` : ""}</Button>;
      })}
    </div>
  );
}

/** Everything in the row, each with its own figures, payments and refunds. */
export function EntryItems({ entry, ...props }: DetailsProps & { entry: Entry }) {
  return (
    <ul aria-label="What is in this row" className="grid divide-y divide-border rounded-xl border border-border">
      {entry.rows.map((row) => <Item key={row.key} entry={entry} row={row} {...props} />)}
    </ul>
  );
}

function Item({ entry, row, customerId, papers, payerless, busy, onTake }: Omit<DetailsProps, "all" | "mayRefund" | "onOpen" | "onRefund" | "toPay"> & { entry: Entry; row: TransactionRow }) {
  const text = transactionText(row), status = statusText(row);
  // A bill in this same row is listed here already; only one elsewhere is named.
  const bill = hasMoney(row) && row.onBill && !billsIn(entry).has(row.onBill.orderId) ? row.onBill : null;
  const unnamed = bill ? payerless.get(bill.orderId) : undefined;
  const without = !(papers.get(row.key) ?? []).length;
  // A receipt from before papers were kept still opens where it always did.
  const elsewhere = row.kind === "stay" ? { href: bookingPath(row.bookingId), label: "Open booking" }
    : without && (row.kind === "receipt" || row.kind === "bill") ? { href: orderPath(row.orderId), label: row.kind === "bill" ? "Open bill" : "Open receipt" } : null;
  return (
    <li data-testid="row-item" data-kind={row.kind} className="grid gap-1 p-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
        <span className="grid min-w-0 content-start gap-0.5">
          <span className="font-medium [overflow-wrap:anywhere]">{text.title}</span>
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{[transactionWhen(row), text.detail].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="grid content-start justify-items-end text-right tabular-nums">
          {hasMoney(row) ? typeof row.amount === "number" ? <span data-testid="item-amount" className="text-sm font-medium">{moneyText(row.amount, row.currency)}</span> : null : <span className="text-sm font-medium">{changeText(row)}</span>}
          {hasMoney(row) && typeof row.paid === "number" ? <span data-testid="item-paid" className="text-xs text-muted-foreground">Paid {moneyText(row.paid, row.currency)}</span> : null}
          {status ? <span className="text-xs text-muted-foreground">{status}</span> : null}
        </span>
      </div>
      {bill ? unnamed
        ? <button type="button" disabled={busy} onClick={() => onTake(unnamed)} className={link}>On {bill.title}</button>
        : <Link href={orderPath(bill.orderId)} className={link}>On {bill.title}</Link> : null}
      {elsewhere ? <Link href={elsewhere.href} className={link}>{elsewhere.label}</Link> : null}
      {row.kind === "credit" && row.reason ? <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{row.reason}</p> : null}
      {hasMoney(row) && opensPayments(row) ? <Payments customerId={customerId} entry={entry} row={row} /> : null}
    </li>
  );
}

/** One row's payments and refunds, read when the details open. */
function Payments({ customerId, entry, row }: { customerId: Id<"customers">; entry: Entry; row: MoneyRow }) {
  const id = row.kind === "stay" ? row.bookingId : row.kind === "visit" ? row.appointmentId : row.orderId;
  const { data, status } = useQueryStatus(api.pos.customerMoney.payments, useForToday({ customerId, kind: row.kind, id }));
  if (status === "error") return <p role="alert" className="text-xs">Couldn&apos;t load the payments for this row. Reload the page.</p>;
  if (data === undefined) return <SkeletonRows label="Loading payments" rows={1} />;
  const payments = ownPayments(entry, row, data.payments);
  if (!payments.length) return row.onBill ? billsIn(entry).has(row.onBill.orderId) ? null : <p className="text-xs text-muted-foreground">No payments of its own. Its money is on {row.onBill.title}.</p>
    : <p className="text-xs text-muted-foreground">No payments or refunds recorded.</p>;
  return (
    <ul aria-label="Payments and refunds" className="grid divide-y divide-border rounded-lg bg-muted/40 px-3 text-xs">
      {payments.map((payment) => {
        const line = paymentText(payment, row.currency);
        return (
          <li key={payment.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-1.5">
            <span className="[overflow-wrap:anywhere]">{line.when} · {line.what}{line.detail ? ` · ${line.detail}` : ""}</span>
            <span className="font-medium tabular-nums">{line.amount}</span>
          </li>
        );
      })}
      {data.more ? <li className="py-1.5 text-muted-foreground">Only the first 50 of each are listed.</li> : null}
    </ul>
  );
}
