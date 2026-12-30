import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ChevronDown, ChevronRight, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { orderPath } from "@/components/checkout/checkout-source";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { bookingPath } from "./customer-stays";
import {
  changeText, hasMoney, moneyText, opensPayments, otherCurrency, paymentText, statusText, statusTone, TRANSACTION_FILTERS, transactionText, transactionWhen,
  type TransactionFilter, type TransactionRow,
} from "./customer-transactions";
import { TOUCH } from "./customer-ui";
import { useKeptQuery } from "@/shared/convex/kept-queries";

/** Status pills: green settled, amber part way or to check, red owed, grey otherwise (dark text on light tints, light text on dark ones). */
const TONES = {
  paid: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-400/40 dark:bg-emerald-400/10 dark:text-emerald-200",
  part: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200",
  owed: "border-red-300 bg-red-50 text-red-900 dark:border-red-400/40 dark:bg-red-400/10 dark:text-red-200",
  quiet: "border-transparent bg-muted text-muted-foreground",
} as const;

/** Below 42rem of its own width (a phone, or the quick view) a row is two lines; above it the real columns. */
const TABLE = {
  table: "block w-full text-left text-sm @2xl:table",
  head: "admin-eyebrow hidden border-b border-border bg-muted/40 @2xl:table-header-group",
  th: "px-3 py-2.5",
  body: "block @2xl:table-row-group",
  row: "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 border-b border-border py-3 last:border-b-0 @2xl:table-row @2xl:p-0",
  cell: "block min-w-0 @2xl:table-cell @2xl:px-3 @2xl:py-3 @2xl:align-top",
} as const;

/** Where a row opens: its booking, or its bill or receipt in Checkout. */
function rowLink(row: TransactionRow) {
  if (row.kind === "stay") return { href: bookingPath(row.bookingId), label: "Open booking" };
  if (row.kind === "receipt") return { href: orderPath(row.orderId), label: "Open receipt" };
  if (row.kind === "bill") return { href: orderPath(row.orderId), label: "Open bill" };
  return null;
}

/** The id `customerTransactionPayments` takes for a money row. */
function paymentsId(row: Extract<TransactionRow, { kind: "stay" | "bill" | "receipt" | "visit" }>) {
  return row.kind === "stay" ? row.bookingId : row.kind === "visit" ? row.appointmentId : row.orderId;
}

/**
 * A customer's transactions, newest first with upcoming stays and visits on top: stays, open bills,
 * receipts, visits, and package, voucher and credit changes, with the filters All, Stays, Spa, Bills,
 * Credit & packages and Unpaid. `money`: the viewer's lens shows amounts; then Amount and Paid show and
 * each money row opens its payments and refunds (read when opened). Without it the server sends no
 * amounts at all, and open bills still say what is due. Fixed pages of about 20, as the timeline.
 */
export function CustomerTransactions({ customerId, money, className, id }: {
  customerId: Id<"customers">; money: boolean; className?: string; id?: string;
}) {
  const headingId = useId();
  const panelId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [filter, setFilter] = useState<TransactionFilter>("all");
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const moved = useRef(false);
  const today = useResortBusinessDate();
  const page = useKeptQuery(api.pos.customerHistory.customerTransactions, { customerId, cursor: cursors[cursors.length - 1], kind: filter === "all" ? null : filter, today });
  const pageNumber = cursors.length;
  useEffect(() => {
    if (!moved.current || page === undefined) return;
    moved.current = false;
    heading.current?.focus();
  }, [page]);
  const go = (next: (string | null)[]) => { moved.current = true; setOpen(new Set()); setCursors(next); };
  const choose = (value: TransactionFilter) => { setFilter(value); setOpen(new Set()); setCursors([null]); };
  const toggle = (key: string) => setOpen((keys) => {
    const next = new Set(keys);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const columns = money ? 5 : 3;

  return (
    <section id={id} aria-labelledby={headingId} className={cn("@container grid content-start gap-3", className)}>
      {/* The tab above already says Transactions; the heading stays for screen readers and for focus after paging. */}
      <h3 ref={heading} id={headingId} tabIndex={-1} className="sr-only">Transactions</h3>
      <SegmentedTabs variant="pill" label="Show transactions" tabs={TRANSACTION_FILTERS} value={filter} onValueChange={choose} controls={panelId} className="max-sm:flex-wrap max-sm:rounded-2xl" />
      <div id={panelId} role="tabpanel" aria-label="Transactions list" className="grid gap-3">
        {page === undefined ? <SkeletonRows label="Loading transactions" rows={4} />
          : page.rows.length === 0 ? (
            <EmptyState compact>{pageNumber > 1 ? "Nothing more on this page." : filter === "all" ? "No transactions yet. Stays, bills, visits and package or voucher use show here." : "Nothing here for this filter."}</EmptyState>
          ) : (
            <table className={TABLE.table}>
              <thead className={TABLE.head}>
                <tr>
                  <th scope="col" className={TABLE.th}>Date</th>
                  <th scope="col" className={TABLE.th}>What</th>
                  {money ? <th scope="col" className={cn(TABLE.th, "text-right")}>Amount</th> : null}
                  {money ? <th scope="col" className={cn(TABLE.th, "text-right")}>Paid</th> : null}
                  <th scope="col" className={TABLE.th}>Status</th>
                </tr>
              </thead>
              <tbody className={TABLE.body}>
                {page.rows.map((row) => (
                  <TransactionRows key={row.key} row={row} money={money} columns={columns} customerId={customerId} open={open.has(row.key)} onToggle={() => toggle(row.key)} />
                ))}
              </tbody>
            </table>
          )}
        {page?.rows.some(otherCurrency) ? <p className="text-xs text-muted-foreground">Amounts in other currencies are shown in their own currency and are not added to lifetime spend.</p> : null}
        {page && !money ? <p className="text-xs text-muted-foreground">Amounts are hidden for your role. Open bills show what is due.</p> : null}
        {page?.partial ? (
          <p className="flex gap-1.5 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            This history is too long to read in full, so some transactions or amounts on this page may be missing.
          </p>
        ) : null}
      </div>
      {pageNumber > 1 || page?.next ? (
        <nav aria-label="Transactions pages" className="flex flex-wrap items-center gap-2">
          {pageNumber > 1 ? <span className="text-sm text-muted-foreground">Page {pageNumber}</span> : null}
          <Button variant="outline" disabled={pageNumber === 1} onClick={() => go(cursors.slice(0, -1))}>Newer</Button>
          <Button variant="outline" disabled={!page?.next} onClick={() => page?.next && go([...cursors, page.next])}>Older</Button>
        </nav>
      ) : null}
    </section>
  );
}

function TransactionRows({ row, money, columns, customerId, open, onToggle }: {
  row: TransactionRow; money: boolean; columns: number; customerId: Id<"customers">; open: boolean; onToggle: () => void;
}) {
  const paymentsRow = useId();
  const text = transactionText(row);
  const link = rowLink(row);
  const status = statusText(row);
  const expandable = money && opensPayments(row);
  const change = changeText(row);
  return (
    <>
      <tr className={TABLE.row}>
        <td data-label="Date" className={cn(TABLE.cell, "col-start-1 row-start-2 whitespace-nowrap text-xs text-muted-foreground tabular-nums @2xl:text-sm")}>{transactionWhen(row)}</td>
        <td data-label="What" className={cn(TABLE.cell, "col-start-1 row-start-1")}>
          <div className="flex min-w-0 items-start gap-1">
            {expandable ? (
              <button type="button" aria-expanded={open} aria-controls={paymentsRow} aria-label={`Payments and refunds: ${text.title}`} onClick={onToggle}
                className="-ml-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-11">
                {open ? <ChevronDown aria-hidden className="size-4" /> : <ChevronRight aria-hidden className="size-4" />}
              </button>
            ) : money ? <span aria-hidden className="-ml-1 size-7 shrink-0 pointer-coarse:size-11" /> : null}
            <div className="grid min-w-0 gap-0.5">
              {link ? (
                <Link href={link.href} aria-label={`${link.label}: ${text.title}`} className={cn("justify-self-start font-medium underline-offset-4 [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-ring", TOUCH, "inline-flex items-center")}>{text.title}</Link>
              ) : <span className={cn("font-medium [overflow-wrap:anywhere]", expandable && "py-1")}>{text.title}</span>}
              {text.detail ? <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{text.detail}</span> : null}
              {hasMoney(row) && row.onBill ? (
                <Link href={orderPath(row.onBill.orderId)} className="justify-self-start text-xs underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">On {row.onBill.title}</Link>
              ) : null}
              {row.from ? <span><Badge variant="muted">From merged profile {row.from}</Badge></span> : null}
            </div>
          </div>
        </td>
        {money ? <td data-label="Amount" className={cn(TABLE.cell, "col-start-2 row-start-1 text-right font-medium tabular-nums @2xl:font-normal")}>{hasMoney(row) ? moneyText(row.amount, row.currency) : change ?? "—"}</td> : null}
        {money ? <td data-label="Paid" className={cn(TABLE.cell, "hidden text-right tabular-nums @2xl:table-cell")}>{hasMoney(row) ? moneyText(row.paid, row.currency) : "—"}</td> : null}
        <td data-label="Status" className={cn(TABLE.cell, "col-start-2 row-start-2 justify-self-end whitespace-nowrap")}>
          {status && hasMoney(row) ? <Badge className={cn("whitespace-nowrap", TONES[statusTone(row.status)])}>{status}</Badge> : <span className="text-xs text-muted-foreground">—</span>}
        </td>
      </tr>
      {expandable && open && hasMoney(row) ? (
        <tr id={paymentsRow} className="block border-b border-border bg-muted/30 px-3 py-3 @2xl:table-row @2xl:p-0">
          <td colSpan={columns} className="block @2xl:table-cell @2xl:px-4 @2xl:py-3">
            <RowPayments customerId={customerId} row={row} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** One row's payments and refunds, read when the row opens. A refused read (the row moved to another customer) stays in the row. */
function RowPayments({ customerId, row }: { customerId: Id<"customers">; row: Extract<TransactionRow, { kind: "stay" | "bill" | "receipt" | "visit" }> }) {
  const { data: result, status } = useQueryStatus(api.pos.customerHistory.customerTransactionPayments, { customerId, kind: row.kind, id: paymentsId(row) });
  if (status === "error") return <p role="alert" className="text-xs text-amber-900 dark:text-amber-200">Couldn&apos;t load the payments for this row. It may have moved to another customer: reload the profile.</p>;
  if (result === undefined) return <SkeletonRows label="Loading payments" rows={1} />;
  if (!result.payments.length) {
    return <p className="text-xs text-muted-foreground">{row.onBill ? `No payments on this row. Its money is on ${row.onBill.title}.` : "No payments or refunds recorded on this row."}</p>;
  }
  return (
    <div className="grid gap-1">
      <ul aria-label={`Payments and refunds: ${transactionText(row).title}`} className="grid divide-y divide-border text-xs">
        {result.payments.map((payment) => {
          const line = paymentText(payment, row.currency);
          return (
            <li key={payment.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-1.5">
              <span className="[overflow-wrap:anywhere]">{line.when} · {line.what}{line.detail ? ` · ${line.detail}` : ""}</span>
              <span className="font-medium tabular-nums">{line.amount}</span>
            </li>
          );
        })}
      </ul>
      {result.more ? <p className="text-xs text-muted-foreground">Only the first 50 payments and refunds of each kind are listed.</p> : null}
    </div>
  );
}
