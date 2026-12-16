import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { Printer } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { printOnlyCss } from "@/lib/print-only-css";
import { formatDate, formatDateRange } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format/money";

/**
 * A partner statement (ใบแจ้งยอด) as a print view, printed with `window.print()` like the
 * guest receipt. Shared by the finance print page (English copy) and the partner portal (its own
 * dictionary). Lines carry no guest details. Black on white in any theme; only `.affiliate-print`
 * prints.
 */

export type StatementPrintData = FunctionReturnType<typeof api.marketing.statements.portalStatement>;
type Category = StatementPrintData["lines"][number]["categories"][number];

/** Every word the statement prints, so each caller brings its own language. */
export type StatementPrintCopy = {
  title: string;
  period: string;
  reference: string;
  payBy: string;
  payer: string;
  partner: string;
  taxId: string;
  payTo: string;
  noPayTo: string;
  date: string;
  sale: string;
  amount: string;
  kinds: Record<"earn" | "reversal" | "milestone", string>;
  categories: Record<Category, string>;
  commission: string;
  reversals: string;
  carriedIn: string;
  gross: string;
  withheld: string;
  net: string;
  status: Record<"closed" | "carried" | "paid", string>;
  paidOn: string;
  transferRef: string;
  carriedTo: string;
  noLines: string;
};

export const STATEMENT_COPY_EN: StatementPrintCopy = {
  title: "Commission statement",
  period: "Period",
  reference: "Reference",
  payBy: "Pay by",
  payer: "From",
  partner: "Partner",
  taxId: "Tax ID",
  payTo: "Paid to",
  noPayTo: "No payout details",
  date: "Date",
  sale: "Sale",
  amount: "Amount",
  kinds: { earn: "Commission", reversal: "Refund or correction", milestone: "Bonus" },
  categories: { stays: "Stay", spa: "Spa", dining: "Dining" },
  commission: "Commission",
  reversals: "Refunds and corrections",
  carriedIn: "Carried from earlier",
  gross: "Total",
  withheld: "Tax withheld",
  net: "Transfer",
  status: { closed: "To pay", carried: "Carried over", paid: "Paid" },
  paidOn: "Paid",
  transferRef: "Transfer ref.",
  carriedTo: "Carried to",
  noLines: "No lines.",
};

export const AFFILIATE_PRINT_CSS = printOnlyCss(".affiliate-print", {
  page: "margin: 12mm;",
  box: "border: 0 !important; padding: 0 !important;",
  extra: ".affiliate-print { break-after: page; } .affiliate-print:last-of-type { break-after: auto; } .affiliate-print * { background: transparent !important; }",
});

/** The screen-only bar above a print view: a way back and Print / Save PDF. */
export function PrintBar({ back, print, children }: { back?: ReactNode; print: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      {back}
      <div className="ms-auto flex flex-wrap items-center gap-2">
        {children}
        <Button size="sm" onClick={() => window.print()}><Printer className="size-4" aria-hidden="true" />{print}</Button>
      </div>
    </div>
  );
}

function Amount({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={strong ? "flex justify-between gap-4 border-t border-border pt-1.5 font-semibold" : "flex justify-between gap-4"}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

export function StatementPrint({ data, copy, locale }: { data: StatementPrintData; copy: StatementPrintCopy; locale: string }) {
  const { statement, payer, payee, partner, lines } = data;
  const money = (satang: number) => formatMoney(satang, "THB", { locale, decimals: "always" });
  const date = (value: string | number) => formatDate(value, { locale });
  const paidOn = statement.paidOn ?? statement.paidAt;
  const carriedTo = statement.status === "carried" && statement.carriedTo ? `${copy.carriedTo} ${date(statement.carriedTo)}` : null;
  return (
    <article className="affiliate-print grid gap-5 rounded-lg border border-border bg-background p-5 text-sm" data-testid="statement-print">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
        <div className="grid gap-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{copy.title}</p>
          <h1 className="text-lg font-semibold">{partner.name}</h1>
          <p className="text-xs text-muted-foreground">{copy.period} {formatDateRange(statement.periodFrom, statement.periodTo, { locale })}</p>
        </div>
        {/* Under the name on a phone, so lined up with it; beside it from sm (and on paper), flush right. */}
        <dl className="grid gap-0.5 text-xs sm:text-right">
          <div><dt className="inline text-muted-foreground">{copy.reference} </dt><dd className="inline font-mono">{statement.reference}</dd></div>
          {statement.status === "paid" && paidOn ? (
            <div><dt className="inline text-muted-foreground">{copy.paidOn} </dt><dd className="inline">{date(paidOn)}</dd></div>
          ) : (
            <div><dt className="inline text-muted-foreground">{copy.status[statement.status]} · </dt><dd className="inline">{carriedTo ?? `${copy.payBy} ${date(statement.payBy)}`}</dd></div>
          )}
          {statement.transferRef ? <div><dt className="inline text-muted-foreground">{copy.transferRef} </dt><dd className="inline font-mono">{statement.transferRef}</dd></div> : null}
        </dl>
      </header>

      <section className="grid gap-4 text-xs sm:grid-cols-2">
        <div className="grid gap-0.5">
          <p className="font-semibold">{copy.payer}</p>
          <p>{payer.name}</p>
          {payer.taxId ? <p className="text-muted-foreground">{copy.taxId} {payer.taxId}{payer.branch ? ` · ${payer.branch}` : ""}</p> : null}
          {payer.address ? <p className="whitespace-pre-wrap text-muted-foreground">{payer.address}</p> : null}
        </div>
        <div className="grid gap-0.5">
          <p className="font-semibold">{copy.partner}</p>
          <p>{payee?.legalName || partner.name}</p>
          {payee?.taxId ? <p className="text-muted-foreground">{copy.taxId} {payee.taxId}</p> : null}
          <p className="text-muted-foreground">{statement.payTo ? `${copy.payTo} ${statement.payTo.bank} ${statement.payTo.account}` : copy.noPayTo}</p>
        </div>
      </section>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">{copy.date}</th>
              <th scope="col" className="py-2 pr-3 font-medium">{copy.sale}</th>
              <th scope="col" className="py-2 text-right font-medium">{copy.amount}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {lines.length ? lines.map((line, index) => (
              <tr key={`${line.at}-${index}`}>
                <td className="py-1.5 pr-3 tabular-nums">{date(line.at)}</td>
                <td className="py-1.5 pr-3">{copy.kinds[line.kind]}{line.categories.length ? ` · ${line.categories.map((category) => copy.categories[category]).join(", ")}` : ""}</td>
                <td className="py-1.5 text-right tabular-nums">{money(line.amount)}</td>
              </tr>
            )) : (
              // A carried balance's lines open again and close into the next statement.
              <tr><td colSpan={3} className="py-2 text-muted-foreground">{carriedTo ?? copy.noLines}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <dl className="ms-auto grid w-full max-w-xs gap-1 text-xs">
        <Amount label={copy.commission} value={money(statement.commission)} />
        {statement.reversals ? <Amount label={copy.reversals} value={money(statement.reversals)} /> : null}
        {statement.carriedIn ? <Amount label={copy.carriedIn} value={money(statement.carriedIn)} /> : null}
        <Amount label={copy.gross} value={money(statement.gross)} strong />
        {statement.withholding ? <Amount label={`${copy.withheld} (${statement.withholding.form})`} value={`-${money(statement.withholding.amount)}`} /> : null}
        {statement.status !== "carried" ? <Amount label={copy.net} value={money(statement.net)} strong /> : null}
      </dl>
    </article>
  );
}
