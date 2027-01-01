import type { ReportData } from "convex/shared/marketingReport";
import { moneyByMethod, netOf, tenderMoves } from "convex/shared/moneyByMethod";
import { useId } from "react";
import { BarList } from "@/components/ui/bar-list";
import { formatMoney } from "@/shared/format";
import { byMethod, methodName } from "../../method-names";

/** Finance: the business net split by how it was paid. The same rule as Today's money line and the end-of-day count. */
export function MoneyByMethod({ report, everywhere }: { report: ReportData; everywhere: boolean }) {
  const title = useId();
  const sums = moneyByMethod(tenderMoves(report.tenderByDay ?? [])).sort(byMethod);
  if (!sums.length) return null;
  return (
    <section aria-labelledby={title} data-testid="money-by-method" className="grid min-w-0 gap-1">
      <h2 id={title} className="text-base font-semibold text-foreground">How it was paid</h2>
      {everywhere ? (
        <BarList label="Money by method" rows={sums.map((sum) => ({
          key: sum.method, label: methodName(sum.method), amount: netOf(sum), value: formatMoney(netOf(sum)),
          note: [
            sum.out ? `${formatMoney(sum.in)} in · ${formatMoney(sum.out)} given back` : null,
            sum.method === "order" ? "Stays paid on a bill: with a voucher, or over too many days to look each one up." : null,
          ].filter(Boolean).join(" · ") || undefined,
        }))} />
      ) : <p className="text-sm text-muted-foreground">All properties only: how it was paid isn’t split by property.</p>}
    </section>
  );
}
