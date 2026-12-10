import { createFileRoute } from "@tanstack/react-router";
import type { OrderId } from "@/components/checkout/types";
import { orderPath } from "@/components/checkout/checkout-source";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { useCheckoutTiming } from "@/components/checkout/timing-gate";
import { useRouter } from "@/platform/navigation";
import { StartAdminViewError } from "../admin/AdminBoundaries";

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
      {timing.timed(
        <ReceiptView
          orderId={orderId as OrderId}
          // New sale asks before discarding a refund or task draft.
          onNewSale={() => router.push("/admin/checkout", { ignoreBlocker: true })}
          onOpenOrder={(id) => router.push(orderPath(id))}
        />,
      )}
      {timing.readout}
    </>
  );
}
