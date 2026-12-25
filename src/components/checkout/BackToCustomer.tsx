import { Suspense, useEffect } from "react";
import { lazyPart } from "@/components/admin/customer-visit/load/lazy-part";
import { clearReturn, savedReturn } from "@/components/admin/customer-visit/money/pieces/return-link";

// Only a way back: a bill without it is still the whole bill.
const ReturnToCustomer = lazyPart(() => import("@/components/admin/customer-visit/money/pieces/ReturnToCustomer"), "default", { failed: () => null });

/** The way back to the customer and visit that opened this bill; loaded only when there is one. */
export function BackToCustomer({ orderId }: { orderId: string | null }) {
  // Another bill or a new sale: from then on it is Checkout as it always is, whether or not the part was loaded.
  useEffect(() => {
    const saved = savedReturn();
    if (saved && saved.orderId !== orderId) clearReturn();
  }, [orderId]);
  // Its own height while it loads, so the bill under it doesn't jump.
  return savedReturn()?.orderId === orderId ? <Suspense fallback={<div className="h-14 print:hidden" />}><ReturnToCustomer orderId={orderId} /></Suspense> : null;
}
