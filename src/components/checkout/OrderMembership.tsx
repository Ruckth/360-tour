import type { Id } from "convex/_generated/dataModel";
import { BadgePercent } from "lucide-react";
import { useState } from "react";
import { formatMoney } from "@/shared/format";
import { Button } from "@/components/ui/button";
import { staffDate } from "@/shared/format/dates";
import { resortMidnight } from "convex/shared/time";
import { cn } from "@/lib/utils";
import type { OrderMembership, OrderId } from "./types";
import type { Run } from "./useOrderWrites";
import { usePayActions } from "./pay-desk-backend";

/** Whether the bill's member prices must be updated before payment (the server refuses otherwise). */
export const memberPricesStale = (membership: OrderMembership | null | undefined) => Boolean(membership?.stale);

/**
 * The order's paid membership (Customers Phase 4d): the payer's active plan and its benefit, a notice
 * with "Update member prices" when they changed since the rows were priced, and "Sell a membership"
 * with the plans this staff member may sell to a payer who has none. Hidden while memberships are off.
 */
export function OrderMembershipPanel({ orderId, customerId, membership, run, disabled, refreshDisabled = disabled, className }: {
  orderId?: OrderId; customerId?: Id<"customers">; membership: OrderMembership | null | undefined; run: Run; disabled?: boolean; refreshDisabled?: boolean; className?: string;
}) {
  const actions = usePayActions();
  const [choosing, setChoosing] = useState(false);
  if (!membership) return null;
  const sell = (planId: Id<"membershipPlans">) => {
    if (!customerId) return;
    void run((target) => actions.addMembershipSale({ orderId: target, customerId, planId }), () => setChoosing(false));
  };
  return (
    <div className={cn("grid gap-1.5 text-sm", className)} data-testid="order-membership">
      {membership.memberships.map((plan, index) => (
        <p key={index} className="flex items-start gap-2 text-xs text-muted-foreground">
          <BadgePercent aria-hidden className="mt-0.5 size-3.5 shrink-0 text-gold-text" />
          <span>Member · {plan.name}: {plan.benefit} until {staffDate(resortMidnight(plan.endsOn))}</span>
        </p>
      ))}
      {membership.merging ? <p role="status">Payment is paused while this customer’s profiles are merged.</p> : null}
      {membership.stale && orderId ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-300">
          <span>The guest&apos;s membership changed. Update member prices before taking payment.</span>
          <Button variant="outline" size="sm" className="min-h-11" disabled={refreshDisabled}
            onClick={() => void run(() => actions.refreshMemberPrices({ orderId }))}>Update member prices</Button>
        </div>
      ) : null}
      {membership.plans.length && customerId ? (choosing ? (
        <div className="grid divide-y divide-border" role="group" aria-label="Choose a membership plan">
          {membership.plans.map((plan) => (
            <Button key={plan._id} variant="ghost" className="h-auto min-h-11 justify-between rounded-none whitespace-normal py-2 text-left" disabled={disabled} onClick={() => sell(plan._id)}>
              <span className="min-w-0"><span className="font-medium">{plan.name}</span><span className="block text-xs text-muted-foreground">{plan.durationMonths} month{plan.durationMonths === 1 ? "" : "s"} · {plan.benefit}</span></span>
              <span className="shrink-0 font-sans tabular-nums">{formatMoney(plan.price)}</span>
            </Button>
          ))}
          <Button variant="ghost" className="min-h-11 justify-self-start" onClick={() => setChoosing(false)}>Cancel</Button>
        </div>
      ) : (
        <Button variant="link" className="h-auto min-h-11 justify-self-start p-0" disabled={disabled} onClick={() => setChoosing(true)}>Sell a membership</Button>
      )) : null}
    </div>
  );
}
