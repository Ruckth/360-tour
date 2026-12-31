import { useConvex } from "convex/react";
import { useState } from "react";
import { api } from "convex/_generated/api";
import { useStaffAccess } from "@/components/admin/staff-access";
import { askHandOver, serverTillId } from "@/components/checkout/pay-desk";
import { orderPath } from "@/components/checkout/checkout-source";
import { waitingWords, type WaitingBill } from "@/components/checkout/waiting-words";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import Link from "@/platform/link";

/** Signing out never waits long for this: a till with no connection signs out as before. */
const WAIT_MS = 2000;

/**
 * Before signing out: a payment this person holds on this till is listed, to finish or hand over.
 * Asked only when Sign out is tapped. Signing out all the same stays possible; a manager's takeover
 * covers a payment left behind, as before.
 */
export function useSignOutGate() {
  const convex = useConvex();
  const checkout = useStaffAccess().capabilities?.checkout;
  const [held, setHeld] = useState<{ bills: WaitingBill[]; leave: () => void } | null>(null);
  async function guard(leave: () => void) {
    const till = checkout ? serverTillId() : null;
    const bills = till ? await Promise.race([
      convex.query(api.pos.payDesk.waitingBills, {}).then((rows) => rows.filter((bill) => bill.mine && bill.tillId === till), () => []),
      new Promise<WaitingBill[]>((done) => setTimeout(done, WAIT_MS, [])),
    ]) : [];
    if (bills.length) setHeld({ bills, leave });
    else leave();
  }
  const close = () => setHeld(null);
  const dialog = held ? (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{held.bills.length === 1 ? "A payment is still open on this till" : `${held.bills.length} payments are still open on this till`}</DialogTitle>
          <DialogDescription>Finish it, or hand it over to another till, before you go.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y divide-border">
          {held.bills.map((bill) => (
            <li key={bill.orderId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{bill.title}</span>
                <span className="block text-sm tabular-nums">{waitingWords(bill)}</span>
              </span>
              <span className="flex gap-1">
                <Button asChild variant="outline" className="min-h-11"><Link href={orderPath(bill.orderId)} onClick={close}>Finish</Link></Button>
                <Button asChild variant="ghost" className="min-h-11"><Link href={orderPath(bill.orderId)} onClick={() => { askHandOver(bill.attemptId); close(); }}>Hand over</Link></Button>
              </span>
            </li>
          ))}
        </ul>
        <Button variant="ghost" className="min-h-11 justify-self-start text-muted-foreground" onClick={() => { const { leave } = held; close(); leave(); }}>Sign out anyway</Button>
      </DialogContent>
    </Dialog>
  ) : null;
  return { guard, dialog };
}
