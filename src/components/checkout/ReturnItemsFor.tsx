import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { Sheet, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { CheckoutSheetContent } from "./CheckoutLayers";
import ReturnItemsSheet from "./ReturnItemsSheet";
import { returnableParts } from "./returnable-parts";
import type { OrderView } from "./types";

type Props = { orderId: Id<"orders">; appointmentId?: Id<"appointments">; onClose: () => void; onCompleted?: (message: string) => void };

/** Return items on a receipt opened from another page: on a visit's row, or on the return already open there. */
export function ReturnItemsFor({ orderId, appointmentId, onClose, onCompleted }: Props) {
  const view = useQuery(api.pos.orders.getOrder, useForReach({ orderId }));
  // The row staff came for stays chosen while the receipt behind it changes.
  const [row, setRow] = useState<{ lineId: Id<"orderLines"> | null } | null>(null);
  if (view && !row) setRow({ lineId: appointmentId ? visitRow(view, appointmentId) : null });
  if (view && row) return <ReturnItemsSheet view={view} lineId={row.lineId} onClose={onClose} onCompleted={onCompleted} />;
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <CheckoutSheetContent side="right" className="grid h-full w-full max-w-full content-center justify-items-center gap-3 bg-card p-6 text-center sm:w-[30rem]">
        <SheetTitle>Return items</SheetTitle>
        <SheetDescription className="sr-only">The receipt this return belongs to</SheetDescription>
        {view === null ? <p role="alert" className="text-sm">This receipt can&apos;t be opened. Ask a manager to give it back.</p> : <Spinner label="Opening the receipt" />}
      </CheckoutSheetContent>
    </Sheet>
  );
}

/** The receipt row of a visit, when it can still be given back. */
function visitRow(view: OrderView, appointmentId: Id<"appointments">) {
  const parts = returnableParts(view);
  const linked = view.links.filter((link) => link.kind === "appointment" && link.status === "active" && link.target?.id === appointmentId).map((link) => link.lineId);
  return view.lines.find((line) => (line.appointmentId === appointmentId || linked.includes(line._id)) && parts.some((part) => part.lineId === line._id))?._id ?? null;
}
