import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { FilePlus2 } from "lucide-react";
import { useState } from "react";
import { flushSync } from "react-dom";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { moneyText } from "@/components/admin/customers/customer-transactions";
import { bookingPath } from "@/components/admin/customers/customer-stays";
import { resortDateLabel } from "@/components/admin/customers/customer-value";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import Link from "@/platform/link";
import { staffDate } from "@/shared/format/dates";
import MakePaper, { type MadePaper } from "../../papers/MakePaper";
import { paperName, primaryPaper, type Paper } from "../model";
import SendRow from "./SendRow";
import type { Target } from "./use-take-payment";

export type Unpaid = FunctionReturnType<typeof api.pos.customerMoney.unpaid>;
type Bill = Unpaid["bills"][number];
/** Why a bill can't be taken as it stands, in the words Checkout uses. */
const BLOCKED: Partial<Record<Bill["state"], string>> = {
  checkPayment: "A payment has to be checked in Checkout", awaitingApproval: "Waiting for a manager's approval",
  couponReview: "A coupon has to be checked in Checkout", reviewRows: "An item changed since it was added", unchecked: "Couldn't be checked here",
};

/**
 * What is still to pay, without a tap, as the server reads it (pos/customerMoney.unpaid): the open bills
 * and every stay and visit with money to take, each debt once, with one total for each currency.
 */
export default function ToPay({ customerId, unpaid, papers, taxOn, busy, onTake, onOpen, onMade }: {
  customerId: Id<"customers">; unpaid: Unpaid | undefined; papers: readonly Paper[]; taxOn: boolean; busy: boolean;
  onTake: (target: Target) => void; onOpen: (paper: Paper) => void; onMade: (paper: MadePaper) => void;
}) {
  const [invoicing, setInvoicing] = useState<Id<"orders"> | null>(null);
  const invoiceOf = (orderId: Id<"orders">) => primaryPaper(papers.filter((paper) => paper.kind === "invoice" && paper.billState !== "closed" && paper.source && "orderId" in paper.source && paper.source.orderId === orderId));
  const bills = unpaid ? [
    ...unpaid.bills.map((bill) => ({ ...bill, whole: bill.due, own: true, shared: false })),
    // Nobody's yet (or still on a merged profile): this customer's own part, when somebody else is on it too.
    ...unpaid.otherBills.map((bill) => ({ ...bill, own: false })),
  ] : [];
  const empty = unpaid && !bills.length && !unpaid.items.length;
  const open = (shared: boolean, blocked?: string) => shared ? "Open shared bill" : blocked ? "Open at checkout" : "Take payment";
  // One thing to pay: its button is the one to press. Several: none stands out, as any may come first.
  const take = bills.length + (unpaid?.items.length ?? 0) > 1 ? "secondary" : "default";
  return (
    <section aria-labelledby="money-to-pay" className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="money-to-pay" className="text-lg font-semibold">To pay</h2>
        {unpaid?.totals.length ? (
          <p className="text-sm text-muted-foreground">{unpaid.mayBeMore ? "At least " : "In total "}
            <strong data-testid="unpaid-total" className="text-2xl font-semibold tabular-nums text-foreground">{unpaid.totals.map((total) => moneyText(total.amount, total.currency)).join(" + ")}</strong>
          </p>
        ) : null}
      </div>
      {unpaid === undefined ? <SkeletonRows label="Loading what is to pay" rows={1} />
        : empty ? <p className="text-sm text-muted-foreground">{unpaid.mayBeMore ? "There may be more to pay. Check Checkout and the bookings." : "Nothing to pay."}</p>
        : (
          <ul className="grid divide-y divide-border border-y border-border">
            {bills.map((bill) => {
              const invoice = bill.own ? invoiceOf(bill._id) : undefined;
              const blocked = BLOCKED[bill.state as Bill["state"]];
              // While a payment is in progress on a shared bill, whose part it takes isn't known.
              const busy = bill.shared && bill.state === "paying";
              const about = !bill.shared ? [blocked ?? (invoice ? paperName(invoice) : "Open bill")]
                : busy ? ["On a shared bill", "Payment in progress", "left on the bill"]
                : [`On a shared bill · their part of ${moneyText(bill.whole, bill.currency)} on the bill`, blocked];
              return (
                <ToPayRow key={bill._id} testId="to-pay-bill" title={bill.title} amount={moneyText(busy ? bill.whole : bill.due, bill.currency)} detail={about.filter(Boolean).join(" · ")}>
                  <Button variant={take} className="min-h-11" disabled={busy} onClick={() => onTake({ orderId: bill._id })}>{open(bill.shared, blocked)}</Button>
                  {invoice ? <><Button variant="ghost" className="min-h-11" onClick={() => onOpen(invoice)}>Open invoice</Button><SendRow paper={invoice} all={papers} onOpen={onOpen} /></> : null}
                  {bill.own && !invoice && taxOn && !blocked ? <Button variant="ghost" className="min-h-11" onClick={() => setInvoicing(bill._id)}><FilePlus2 aria-hidden className="size-4" />Pay later: make invoice</Button> : null}
                </ToPayRow>
              );
            })}
            {unpaid.items.map((item) => {
              const when = item.checkIn && item.checkOut ? `${resortDateLabel(item.checkIn)} → ${resortDateLabel(item.checkOut)}` : staffDate(item.at);
              const paid = item.paid > 0 ? `${moneyText(item.paid, item.currency)} of ${moneyText(item.charge, item.currency)} is paid` : item.member ? "Member price" : "Nothing paid yet";
              const target: Target = item.bookingId ? { bookingId: item.bookingId } : { appointmentId: item.appointmentId! };
              return (
                <ToPayRow key={item.key} testId="to-pay-row" title={item.title} amount={item.owed === null ? "Price not set" : moneyText(item.owed, item.currency)}
                  detail={[when, paid, item.shared ? "On a shared bill" : item.goesOn && `Goes on ${item.goesOn}`, item.note].filter(Boolean).join(" · ")}>
                  {!item.note && !item.elsewhere ? <Button variant={take} className="min-h-11" disabled={busy} onClick={() => onTake(target)}>{open(item.shared)}</Button>
                    : item.bookingId && !item.elsewhere ? <Button asChild variant="ghost" className="min-h-11"><Link href={bookingPath(item.bookingId)}>Open booking</Link></Button> : null}
                </ToPayRow>
              );
            })}
          </ul>
        )}
      {unpaid?.mayBeMore && !empty ? <p className="text-xs text-muted-foreground">There may be more. Not everything could be read here.</p> : null}
      {invoicing ? <MakeInvoice customerId={customerId} orderId={invoicing} person={papers.find((paper) => paper.buyer)?.buyer ?? null} onClose={() => setInvoicing(null)} onDone={(paper) => { flushSync(() => setInvoicing(null)); onMade(paper); }} /> : null}
    </section>
  );
}

function ToPayRow({ title, detail, amount, testId, children }: { title: string; detail: string; amount: string; testId: string; children: React.ReactNode }) {
  return (
    <li data-testid={testId} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 py-3">
      <div className="grid min-w-0 gap-0.5"><span className="font-medium [overflow-wrap:anywhere]">{title}</span><span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{detail}</span></div>
      <span className="text-lg font-semibold tabular-nums">{amount}</span>
      {children ? <div className="col-span-2 flex flex-wrap items-start gap-2">{children}</div> : null}
    </li>
  );
}

/** An invoice for one open bill, in the papers' own form. */
function MakeInvoice({ customerId, orderId, person, onDone, onClose }: { customerId: Id<"customers">; orderId: Id<"orders">; person: Paper["buyer"]; onDone: (paper: MadePaper) => void; onClose: () => void }) {
  const view = useQuery(api.pos.orders.getOrder, { orderId });
  const [typed, setTyped] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(typed);
  const leave = async () => { if (await confirmDiscard()) onClose(); };
  return (
    <Sheet open onOpenChange={(open) => { if (!open) void leave(); }}>
      <SheetContent className="w-full max-w-full sm:w-[min(36rem,calc(100vw-2rem))] sm:max-w-none" header={<><SheetTitle>Make an invoice</SheetTitle><SheetDescription>To be paid later.</SheetDescription></>}>
        {view === undefined ? <SkeletonRows label="Loading the bill" rows={3} />
          : view === null ? <p role="alert" className="text-sm">This bill can&apos;t be opened here. Open it in Checkout.</p>
          : <div onInput={() => setTyped(true)}><MakePaper customerId={customerId} task={{ kind: "invoice", source: { orderId }, revision: view.order.revision ?? 0 }} person={person} onDone={onDone} onCancel={() => void leave()} /></div>}
      </SheetContent>
    </Sheet>
  );
}
