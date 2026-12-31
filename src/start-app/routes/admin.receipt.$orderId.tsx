import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";
import { lazyPart } from "@/components/admin/customer-visit/load/lazy-part";
import { BackToCustomer } from "@/components/checkout/BackToCustomer";
import type { OrderId } from "@/components/checkout/types";
import { orderPath } from "@/components/checkout/checkout-source";
import { forgetBill } from "@/components/checkout/kept-bill";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { useCheckoutTiming } from "@/components/checkout/timing-gate";
import { useRouter } from "@/platform/navigation";
import { StartAdminViewError } from "../admin/AdminBoundaries";

const BillPapers = lazyPart(() => import("@/components/admin/customer-visit/papers/BillPapers"));

export const Route = createFileRoute("/admin/receipt/$orderId")({
  component: StartAdminReceiptRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminReceiptRoute() {
  const router = useRouter();
  const { orderId } = Route.useParams();
  const timing = useCheckoutTiming();
  return (
    <>
      <BackToCustomer orderId={orderId} />
      {timing.timed(
        <ReceiptView
          orderId={orderId as OrderId}
          // New sale asks before discarding a refund or task draft.
          onNewSale={() => { forgetBill(); router.push("/admin/checkout", { ignoreBlocker: true }); }}
          onOpenOrder={(id) => router.push(orderPath(id))}
        />,
      )}
      <Suspense fallback={null}><BillPapers orderId={orderId as OrderId} /></Suspense>
      {/* Room for the phone's "New sale" bar, so it covers nothing. */}
      <div aria-hidden className="h-20 shrink-0 sm:hidden print:hidden" />
      {timing.readout}
    </>
  );
}
