import { Suspense, lazy } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { OrderId, OrderView } from "./types";
import { usePayMode } from "./pay-desk-backend";

// A ฿0 close is a keyed attempt with no parts (v27 Paying).
const CloseWithAttempt = lazy(() => import("./PayDeskNotices").then((module) => ({ default: module.CloseWithAttempt })));

export function CloseNothingDue(props: { view: OrderView; disabled: boolean; onPaid: (orderId: OrderId) => void; onReview: () => void }) {
  const mode = usePayMode();
  return <Suspense fallback={<Button className="h-12 w-full rounded-xl" disabled><Spinner className="text-current" /></Button>}><CloseWithAttempt {...props} mode={mode} /></Suspense>;
}
