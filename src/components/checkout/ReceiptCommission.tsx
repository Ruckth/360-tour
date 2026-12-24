import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { rateText } from "convex/shared/staffPay/programme";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/shared/format";
import type { BillCommissionLine } from "./CommissionAside";
import { CommissionLineEditor } from "./CommissionLineEditor";
import type { OrderLine } from "./types";

/**
 * A paid receipt line's commission for managers and the owner: who earns what, at which rate, with
 * the same rate and split editors (a reason is always kept). Screen only: the printed receipt never shows it.
 * The receipt loads it only when there is commission to show.
 */
export function ReceiptCommission({ line, bill, editable }: { line: OrderLine; bill: BillCommissionLine; editable: boolean }) {
  const [editing, setEditing] = useState(false);
  const team = useQuery(api.pos.catalog.stableCatalog, editing ? {} : "skip")?.staff;
  // A voided or fully returned line credits no one, and there is nothing to change.
  if (!bill.people.length && !editable) return null;
  return (
    <div data-screen-only="" data-testid="receipt-commission" className="mt-1 grid gap-2 font-sans text-xs text-muted-foreground print:hidden">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span>Commission</span>
        <span className="text-foreground">
          {bill.people.length ? bill.people.map((p) => `${p.name.split(" ")[0]} ${formatMoney(p.amount)} (${p.scope === "override" ? "set for this line" : rateText(p.rate)})`).join(" · ") : "Nobody"}
        </span>
        {editable && !editing ? (
          <Button variant="ghost" size="sm" aria-label={`Change commission on ${line.name}`} onClick={() => setEditing(true)}>Change</Button>
        ) : null}
      </div>
      {editing ? (
        <div className="rounded-lg border border-border p-3 text-sm text-foreground">
          <CommissionLineEditor line={line} bill={bill} team={team} paid initiallyOpen onDone={() => setEditing(false)} />
        </div>
      ) : null}
    </div>
  );
}
