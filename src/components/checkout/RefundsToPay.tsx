import { Undo2 } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import type { Id } from "convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatMoney } from "@/shared/format";
import { useRefundsToPay } from "./refunds-to-pay";

/** Only the line loads with Checkout; the list and the payout load when somebody opens them. */
const RefundsToPayList = lazy(() => import("./RefundsToPayList"));

/**
 * Checkout's way to the refunds guests still wait for: one line while there are any, the list by date, then the payout
 * itself. `onShown`: the list or a payout is open, or no longer.
 */
export function RefundsToPay({ open: asked = false, onClose, onShown }: { open?: boolean; onClose: () => void; onShown?: (shown: boolean) => void }) {
  const list = useRefundsToPay(true);
  const [tapped, setTapped] = useState(false);
  const [paying, setPaying] = useState<Id<"orders"> | null>(null);
  const rows = list?.rows ?? [];
  const shown = Boolean((asked && list) || tapped || paying);
  useEffect(() => { onShown?.(shown); return () => onShown?.(false); }, [shown, onShown]);
  if (!rows.length && !paying && !(asked && list)) return null;
  return (
    <>
      {rows.length ? (
        <Button type="button" variant="outline" data-refunds-to-pay="" className="mx-3 mt-2 h-auto min-h-11 justify-start gap-2 whitespace-normal text-left" onClick={() => setTapped(true)}>
          <Undo2 aria-hidden className="size-4 shrink-0" />
          <span>Refunds to pay: {rows.length}{list?.more ? "+" : ""} · {formatMoney(rows.reduce((sum, row) => sum + row.amount, 0))}</span>
        </Button>
      ) : null}
      {asked || tapped || paying ? (
        <Suspense fallback={<span role="status" className="mx-3 mt-2 inline-flex items-center"><Spinner label="Loading" /></span>}>
          <RefundsToPayList rows={rows} more={list?.more ?? false} paying={paying} onPay={setPaying} onClose={() => { setTapped(false); onClose(); }} />
        </Suspense>
      ) : null}
    </>
  );
}
