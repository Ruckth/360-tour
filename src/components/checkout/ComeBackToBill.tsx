import { api } from "convex/_generated/api";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useRouter } from "@/platform/navigation";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { orderPath } from "./checkout-source";
import { tillId } from "./pay-desk";

/**
 * Plain Checkout, on a tab that was on a bill: opens it again if it is still open and nobody else is paying it, else a
 * new order. With no connection the answer never comes, so New order is always there.
 */
export default function ComeBackToBill({ orderId, tabKey, onNew }: { orderId: string; tabKey: string; onNew: () => void }) {
  const router = useRouter();
  const answer = useQueryStatus(api.pos.commands.resumePaymentAttempt.mayReopen, { orderId, tillId: tillId(), tabKey });
  const mayOpen = answer.status === "error" ? false : answer.data;
  useEffect(() => {
    if (mayOpen === false) onNew();
    else if (mayOpen) router.replace(orderPath(orderId), { onlyWhileOn: "/admin/checkout" });
  }, [mayOpen, onNew, orderId, router]);
  return (
    <div role="status" className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-sm text-muted-foreground">
      <p className="flex items-center gap-2"><Spinner aria-hidden />Opening the bill you were on…</p>
      <Button type="button" variant="outline" className="h-11" onClick={onNew}>New order</Button>
    </div>
  );
}
