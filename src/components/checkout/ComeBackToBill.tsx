import { api } from "convex/_generated/api";
import { useEffect, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useRouter } from "@/platform/navigation";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { orderPath } from "./checkout-source";
import { forgetBill } from "./kept-bill";
import { tillId } from "./pay-desk";
import { currentTab, subscribeTab } from "./pay-desk-tab";

/**
 * Plain Checkout, on a tab that was on a bill: opens it again if it is still open and nobody else is paying it, else a
 * new order. With no connection the answer never comes, so New order is always there.
 */
export function ComeBackToBill({ orderId }: { orderId: string }) {
  const router = useRouter();
  const tabKey = useSyncExternalStore(subscribeTab, currentTab, () => null);
  const answer = useQueryStatus(api.pos.commands.resumePaymentAttempt.mayReopen, tabKey ? { orderId, tillId: tillId(), tabKey } : "skip");
  const mayOpen = answer.status === "error" ? false : answer.data;
  useEffect(() => {
    if (mayOpen === false) forgetBill();
    else if (mayOpen) router.replace(orderPath(orderId), { onlyWhileOn: "/admin/checkout" });
  }, [mayOpen, orderId, router]);
  return (
    <div role="status" className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-sm text-muted-foreground">
      <p className="flex items-center gap-2"><Spinner aria-hidden />Opening the bill you were on…</p>
      <Button type="button" variant="outline" className="h-11" onClick={forgetBill}>New order</Button>
    </div>
  );
}
