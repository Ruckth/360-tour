import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { useStayCheckout } from "@/components/admin/stay-spa";
import { dueParts } from "@/components/admin/admin-bookings-shared";
import { paidOnText } from "@/components/admin/site-guests/paid-on";
import { BookedOnBill } from "@/components/admin/BookedOnBill";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { saveReturn } from "../money/pieces/return-link";
import type { VisitCardComponent } from "../types";
import { PART } from "../look";

const HEADLINE = {
  due: "Balance due", deposit: "Deposit due", deposit_paid: "Deposit received · final price pending",
  credit: "Credit", paid: "Paid in full", cancelled: "Cancelled stay", failed: "Payment failed",
} as const;

const LOCKED = { transfer: "A bank transfer from the guest is waiting to be checked.", online: "An online payment is in progress." } as const;

/** The stay's balance, the booking page's own figure, and the way to Checkout. Back returns here. */
const BalanceCard: VisitCardComponent = ({ visit, permissions, customerId }) =>
  visit.bookingId && permissions.includes("money") ? <Balance visitKey={visit.key} customerId={customerId} /> : null;

function Balance({ visitKey, customerId }: { visitKey: string; customerId: Id<"customers"> | null }) {
  const balance = useQuery(api.visits.stay.balance, { visit: visitKey });
  const openCheckout = useStayCheckout();
  const [opening, setOpening] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  if (!balance) return <SkeletonRows label="Loading balance" rows={2} />;
  const money = (value: number) => formatMoney(value, balance.currency);
  const site = paidOnText(balance);
  const parts = balance.state === "due" ? dueParts({ stay: balance.stayOwed, spa: balance.spa, extras: balance.extras }, balance.currency) : null;

  async function collect() {
    if (opening || !balance) return;
    setOpening(true);
    setProblems([]);
    try {
      // The sale is theirs and Checkout then leads back to them, as from the Money tab.
      setProblems(await openCheckout(balance.bookingId, (orderId) => { if (customerId) saveReturn(customerId, orderId, visitKey); }, customerId ?? undefined));
    } catch (error) {
      setProblems([errorText(error, "Couldn’t open checkout for this stay.")]);
    } finally {
      setOpening(false);
    }
  }

  return (
    <section aria-label="Balance" className={PART}>
      <h2 className="text-base font-semibold">Balance</h2>
      <div>
        {site && balance.state === "paid" && balance.paid === 0 ? <p className="text-xl font-semibold">{site}</p> : <>
          <p className="text-xs text-muted-foreground">{HEADLINE[balance.state]}</p>
          <p className="text-3xl font-semibold tabular-nums [overflow-wrap:anywhere]">{money(balance.amount)}</p>
        </>}
        {site && balance.state === "due" ? <p className="text-sm text-muted-foreground">The villa is p{site.slice(1)}.</p> : null}
        {balance.state === "due" && !(site && balance.total === 0) ? <p className="text-sm text-muted-foreground tabular-nums">{money(balance.paid)} of {money(balance.total)} paid for the stay.</p> : null}
        {parts ? <p className="text-sm text-muted-foreground tabular-nums">{parts}</p> : null}
        {balance.state === "due" && balance.extrasApart > 0 ? <p className="text-sm text-muted-foreground tabular-nums">{money(balance.extrasApart)} of it is on a separate bill.</p> : null}
        {balance.complete === false ? <p className="text-sm text-destructive">There may be more to pay: too many visits or open bills to count them all.</p> : null}
      </div>
      {balance.collect !== null ? (
        <Button variant="secondary" className="min-h-11 scroll-mb-[calc(var(--admin-tab-bar,0px)+1rem)] justify-self-start" disabled={balance.locked !== null || opening} onClick={() => void collect()}>
          {opening ? <Spinner className="text-current" /> : null}
          Collect {money(balance.ahead.reduce((sum, visit) => sum + visit.due, balance.collect))}
        </Button>
      ) : null}
      {balance.collect !== null ? <BookedOnBill visits={balance.ahead} currency={balance.currency} /> : null}
      {balance.state === "failed" ? <p className="text-sm text-muted-foreground">Nothing can be collected until the booking is reopened.</p> : null}
      {balance.locked ? <p className="text-sm text-muted-foreground">{LOCKED[balance.locked]}</p> : null}
      {problems.map((problem) => <p key={problem} role="alert" className="text-sm text-destructive">{problem}</p>)}
    </section>
  );
}

export default BalanceCard;
