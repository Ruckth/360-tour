import { api } from "convex/_generated/api";
import { useEffect } from "react";
import { Spinner } from "@/components/ui/spinner";
import { useRouter } from "@/platform/navigation";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { orderPath } from "./checkout-source";
import { claimTab } from "./kept-bill";
import { tillId } from "./pay-desk";

/** Long enough for a slow line, short enough for a guest who is waiting. */
export const GIVE_UP_MS = 5_000;

/**
 * Plain Checkout, on a tab that was on a bill: opens it again if it is still open and nobody else is paying it. There is
 * nothing to tap meanwhile, so no second bill starts. `onGone`: it is paid, discarded or somebody else's now. `onLost`:
 * no answer in time, or no network.
 */
export function ComeBackToBill({ orderId, tabKey, onGone, onLost }: { orderId: string; tabKey: string | null; onGone: () => void; onLost: () => void }) {
  const router = useRouter();
  const answer = useQueryStatus(api.pos.commands.resumePaymentAttempt.mayReopen, tabKey ? { orderId, tillId: tillId(), tabKey } : "skip");
  const mayOpen = answer.status === "error" ? "lost" : answer.data;
  useEffect(() => {
    if (tabKey) return;
    let on = true;
    claimTab().catch(() => { if (on) onLost(); });
    return () => { on = false; };
  }, [tabKey, onLost]);
  useEffect(() => {
    if (mayOpen === "lost") onLost();
    else if (mayOpen === false) onGone();
    else if (mayOpen) router.replace(orderPath(orderId), { onlyWhileOn: "/admin/checkout" });
    if (mayOpen !== undefined) return;
    const timer = setTimeout(onLost, GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [mayOpen, onGone, onLost, orderId, router]);
  return <OpeningBill />;
}

export function OpeningBill() {
  return (
    <p role="status" className="flex flex-1 items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
      <Spinner aria-hidden />Opening the bill you were on…
    </p>
  );
}
