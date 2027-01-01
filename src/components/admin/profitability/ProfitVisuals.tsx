import type { CSSProperties, ReactNode } from "react";
import Link from "@/platform/link";
import { costTotal, type ProfitFilters, type ProfitMetric } from "convex/shared/profitability";
import { sessionWorth } from "convex/shared/serviceVat";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { money, type Href, type Report } from "./report-model";

/** Stripes stand for one thing only: an amount that is not known yet. */
const HATCH = {
  backgroundImage: "repeating-linear-gradient(135deg, color-mix(in oklch, var(--muted-foreground) 60%, transparent) 0 2px, transparent 2px 6px)",
};
const COST = "bg-muted-foreground/75";
const MISSING = "border border-dashed border-muted-foreground";
const LINK = "rounded underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

type Tone = "total" | "minus" | "plus" | "missing" | "held";

export type WaterfallStep = {
  key: string;
  label: string;
  /** null: not known yet. */
  amount: number | null;
  /** Where the bar lies on the running total, in satang. */
  start: number;
  end: number;
  kind: Tone;
  /** The last part of the bar whose costs are not known yet. */
  uncovered?: number;
  href?: ReturnType<Href>;
  note?: string;
};

/**
 * Pure waterfall arithmetic built straight from `report.summary` and `report.expenses`,
 * so every step sums exactly to the reported gross and net profit (in integer satang).
 */
export function buildWaterfallSteps(report: Report, narrowed: boolean, href: Href): WaterfallStep[] {
  const s = report.summary;
  const steps: WaterfallStep[] = [];
  const uncovered = Math.max(0, s.revenue - s.coveredRevenue);

  // Starting bar: total sales (with hatched uncovered part when costs are missing).
  const baseStart = s.missingCount > 0 ? s.coveredRevenue : s.revenue;
  steps.push({
    key: "sales",
    label: "Sales",
    amount: s.revenue,
    start: Math.min(0, s.revenue),
    end: Math.max(0, s.revenue),
    kind: "total",
    uncovered: s.missingCount > 0 ? uncovered : 0,
    href: href(true, { metric: "revenue", additional: null }),
    note: s.missingCount > 0 ? `${formatMoney(uncovered)} awaiting costs` : undefined,
  });

  if (s.gross === null) {
    steps.push({
      key: "gross-missing",
      label: "Gross profit",
      amount: null,
      start: 0,
      end: Math.max(0, s.revenue),
      kind: "missing",
      note: "Awaiting service costs",
      href: href(true, { metric: "gross", category: "Awaiting cost", additional: null }),
    });
    return steps;
  }

  let running = baseStart;
  for (const part of ["staff", "materials", "tools"] as const) {
    const cost = s.costs[part];
    const next = running - cost;
    steps.push({
      key: part,
      label: part[0].toUpperCase() + part.slice(1),
      amount: -cost,
      start: Math.min(running, next),
      end: Math.max(running, next),
      kind: "minus",
      href: href(true, { metric: "gross", category: part[0].toUpperCase() + part.slice(1), additional: null }),
    });
    running = next;
  }

  steps.push({
    key: "gross",
    label: "Gross profit",
    amount: s.gross,
    start: Math.min(0, s.gross),
    end: Math.max(0, s.gross),
    kind: "total",
    note: s.missingCount > 0 ? "Costed records only" : undefined,
    href: href(true, { metric: "gross", additional: null }),
  });

  if (!narrowed && report.expenses.length > 0) {
    let netRunning = s.gross;
    for (const expense of report.expenses) {
      const next = netRunning + expense.amount;
      steps.push({
        key: `exp:${expense.kind}`,
        label: expense.kind,
        amount: expense.amount,
        start: Math.min(netRunning, next),
        end: Math.max(netRunning, next),
        kind: expense.amount >= 0 ? "plus" : "minus",
        href: href(true, { metric: "net", category: expense.kind, additional: null }),
      });
      netRunning = next;
    }

    if (s.net === null) {
      const reason = s.unmappedSpend
        ? "Unclassified spend"
        : report.missingMonths.length
          ? "Awaiting monthly accounts"
          : "Awaiting service costs";
      steps.push({
        key: "net-missing",
        label: "Net profit",
        amount: null,
        start: Math.min(0, netRunning),
        end: Math.max(0, netRunning),
        kind: "missing",
        note: reason,
        href: href(true, { metric: "net", additional: null }),
      });
    } else {
      steps.push({
        key: "net",
        label: "Net profit",
        amount: s.net,
        start: Math.min(0, s.net),
        end: Math.max(0, s.net),
        kind: "total",
        href: href(true, { metric: "net", additional: null }),
      });
    }
  }

  return steps;
}

const signed = (amount: number, kind: Tone) =>
  kind === "minus" && amount < 0 ? `−${formatMoney(-amount)}` : kind === "plus" && amount > 0 ? `+${formatMoney(amount)}` : formatMoney(amount);

/** Steps on one shared scale: words, a bar, the amount. Where the words are large, the bar takes a line of its own. */
function Steps({ steps, label }: { steps: readonly WaterfallStep[]; label: string }) {
  const min = Math.min(0, ...steps.map((step) => step.start));
  const max = Math.max(1, ...steps.map((step) => step.end));
  const at = (value: number) => ((value - min) / (max - min)) * 100;
  const amounts = steps.map((step) => (step.amount === null ? money(null) : signed(step.amount, step.kind)));
  // Every row keeps the same room for its amount, so all the bars lie on one scale.
  const room = { "--amount": `${Math.max(...amounts.map((text) => text.length))}ch` } as CSSProperties;
  return (
    <ol aria-label={label} style={room} className="@container divide-y divide-border">
      {steps.map((step, index) => {
        const total = step.kind === "total";
        const left = `${at(step.start)}%`;
        const width = step.start === step.end ? "0%" : `${Math.max(at(step.end) - at(step.start), 1)}%`;
        const known = step.uncovered ? 100 - (step.uncovered / (step.end - step.start)) * 100 : 100;
        return (
          <li key={step.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2 text-sm @min-[20rem]:grid-cols-[7.25rem_minmax(0,1fr)_var(--amount)] @min-[28rem]:grid-cols-[9rem_minmax(0,1fr)_var(--amount)] @min-[40rem]:grid-cols-[13rem_minmax(0,1fr)_var(--amount)]">
            <div className={cn("min-w-0", total && "font-semibold")}>
              {step.href ? <Link href={step.href} className={cn(LINK, "inline-flex items-center pointer-coarse:min-h-11")}>{step.label}</Link> : step.label}
              {step.note ? <span className="block text-xs font-normal text-muted-foreground">{step.note}</span> : null}
            </div>
            <div aria-hidden className="relative order-last col-span-2 h-4 min-w-0 @min-[20rem]:order-none @min-[20rem]:col-span-1">
              <span className="absolute inset-y-0 w-px bg-border" style={{ left: `${at(0)}%` }} />
              {step.kind === "missing" || step.kind === "held" ? (
                <span data-missing={step.kind === "missing" || undefined} className={cn("absolute inset-y-0 rounded-sm", MISSING)} style={{ left, width, ...(step.kind === "missing" ? HATCH : {}) }} />
              ) : (
                <span className="absolute inset-y-0 flex overflow-hidden rounded-sm" style={{ left, width }}>
                  <span
                    className={cn("h-full shrink-0", !total ? (step.kind === "plus" ? "bg-emerald-600 dark:bg-emerald-500" : COST) : (step.amount ?? 0) < 0 ? "bg-destructive" : "bg-primary")}
                    style={{ width: `${known}%` }}
                  />
                  {step.uncovered ? <span data-missing className={cn("h-full min-w-0 flex-1 rounded-e-sm border-s-0", MISSING)} style={HATCH} /> : null}
                </span>
              )}
            </div>
            <span className={cn("whitespace-nowrap text-right tabular-nums", total && "font-semibold", step.amount === null && "text-muted-foreground")}>
              {amounts[index]}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Profit in steps (93): sales, each cost taken off, what is left; stripes where an amount is not known yet. */
export function ProfitWaterfall({ report, narrowed, href }: { report: Report; narrowed: boolean; href: Href }) {
  if (!report.summary.count && !report.expenses.length) return null;
  return (
    <section aria-labelledby="profit-waterfall-title" data-slot="profit-waterfall" className="grid min-w-0 gap-1 border-t border-border pt-4">
      <h3 id="profit-waterfall-title" className="text-base font-semibold">Profit in steps</h3>
      <Steps steps={buildWaterfallSteps(report, narrowed, href)} label="Profit in steps" />
    </section>
  );
}

/** What the parts of a service's bar stand for. */
export function ServiceBarKey({ missing }: { missing: boolean }) {
  const item = (swatch: ReactNode, text: string) => <span className="inline-flex items-center gap-1.5">{swatch}{text}</span>;
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {item(<span aria-hidden className={cn("size-2.5 rounded-sm", COST)} />, "Cost")}
      {item(<span aria-hidden className="size-2.5 rounded-sm bg-primary" />, "Gross profit")}
      {missing ? item(<span aria-hidden className={cn("size-2.5 rounded-sm", MISSING)} style={HATCH} />, "Cost missing") : null}
    </p>
  );
}

/** Profit by service (90): one row each, the sale as a bar with its cost part, the gross profit at the end. */
export function ServiceProfitBarList({ rows, href }: { rows: Report["breakdown"]; href: Href }) {
  const most = Math.max(1, ...rows.map((row) => row.revenue));
  return (
    <ul className="divide-y divide-border" aria-label="Revenue and costs by service">
      {rows.map((row) => {
        const group: ProfitFilters = { join: "and", rules: [{ field: "service", operator: "is", value: row.id }] };
        const url = (metric: ProfitMetric, category?: string) => href(true, { metric, additional: JSON.stringify(group), category: category ?? null });
        const cost = costTotal(row.costs);
        const share = (amount: number) => (row.revenue > 0 ? Math.min(100, Math.max(0, (amount / row.revenue) * 100)) : 0);
        const costPart = row.gross === null ? 0 : share(cost);
        const missingPart = row.gross === null ? 100 : row.missingCount ? Math.min(100 - costPart, share(row.revenue - row.coveredRevenue)) : 0;
        return (
          <li key={row.id} className="grid gap-1.5 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="flex min-w-0 flex-[1_1_10rem] flex-wrap items-baseline gap-x-2 gap-y-1">
                <Link href={url("revenue")} className={cn(LINK, "inline-flex items-center font-semibold pointer-coarse:min-h-11")}>{row.name}</Link>
                {row.missingCount ? (
                  <Link
                    href={url("gross", "Awaiting cost")}
                    aria-label={`Cost missing · ${row.missingCount}, review missing costs for ${row.name}`}
                    className="inline-flex items-center text-xs pointer-coarse:min-h-11"
                  >
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-900 hover:underline dark:bg-amber-400/15 dark:text-amber-200">Cost missing · {row.missingCount}</span>
                  </Link>
                ) : null}
              </div>
              <Link href={url("gross")} className={cn(LINK, "ms-auto inline-flex items-center font-semibold tabular-nums pointer-coarse:min-h-11", row.gross === null ? "text-sm text-muted-foreground" : row.gross < 0 && "text-destructive")}>
                <span className="sr-only">Gross profit </span>{money(row.gross)}
              </Link>
            </div>
            {row.revenue > 0 ? (
              <div aria-hidden className="flex h-3 overflow-hidden rounded-full" style={{ width: `${Math.max(2, (row.revenue / most) * 100)}%` }}>
                {costPart ? <span data-segment="cost" className={cn("h-full shrink-0", COST)} style={{ width: `${costPart}%` }} /> : null}
                {100 - costPart - missingPart > 0.01 ? <span data-segment="profit" className="h-full min-w-0 flex-1 bg-primary" /> : null}
                {missingPart ? <span data-segment="missing" className={cn("h-full shrink-0 rounded-e-full", MISSING)} style={{ width: `${missingPart}%`, ...HATCH }} /> : null}
              </div>
            ) : null}
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>Sales <span className="tabular-nums text-foreground">{formatMoney(row.revenue)}</span></span>
              {row.gross === null ? null : (
                <details>
                  <summary className="cursor-pointer pointer-coarse:min-h-11 pointer-coarse:content-center">
                    Cost <span className="tabular-nums text-foreground">{formatMoney(cost)}</span>{row.missingCount ? " · Partial" : ""}
                  </summary>
                  <ul className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
                    {(["staff", "materials", "tools"] as const).map((part) => (
                      <li key={part}>
                        <Link className="inline-flex items-center capitalize underline underline-offset-2 pointer-coarse:min-h-11" href={url("gross", part[0].toUpperCase() + part.slice(1))}>
                          {part} {formatMoney(row.costs[part])}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const PACKAGE = { paidShare: 600_000, vatBase: 0, units: 4 };

/** A prepaid package, three visits done and the last one given back: what each does to revenue, by the report's own rule. */
export function visitDaySteps(missingMonth?: string): WaterfallStep[] {
  const visit = (unit: number) => sessionWorth(PACKAGE, unit, 0).share;
  const steps: WaterfallStep[] = [{ key: "paid", label: "4 visits paid once", amount: PACKAGE.paidShare, start: 0, end: PACKAGE.paidShare, kind: "held", note: "Not revenue yet" }];
  let revenue = 0;
  for (const unit of [1, 2, 3]) {
    steps.push({ key: `visit-${unit}`, label: `Visit ${unit} done`, amount: visit(unit), start: revenue, end: revenue + visit(unit), kind: "plus" });
    revenue += visit(unit);
  }
  steps.push({ key: "refund", label: "Visit 3 refunded", amount: -visit(3), start: revenue - visit(3), end: revenue, kind: "minus" });
  revenue -= visit(3);
  return [
    ...steps,
    { key: "revenue", label: "Revenue", amount: revenue, start: 0, end: revenue, kind: "total" },
    { key: "net", label: "Net profit", amount: null, start: 0, end: revenue, kind: "missing", note: missingMonth ? `${missingMonth} accounts missing` : "Needs the month’s accounts" },
  ];
}

/** Money counts on the visit day (340): one prepaid package, step by step. */
export function VisitDayDiagram({ missingMonths = [] }: { missingMonths?: readonly string[] }) {
  return (
    <div data-slot="visit-day-diagram" className="grid max-w-2xl gap-1 pt-2 text-foreground">
      <p className="text-xs text-muted-foreground">Example, before VAT. Each visit counts on its own day; a refund on the day it is given.</p>
      <Steps steps={visitDaySteps(missingMonths[0])} label="Example: when a prepaid package becomes revenue" />
    </div>
  );
}
