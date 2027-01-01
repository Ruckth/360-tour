import { useState } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { StayStatusButtons } from "@/components/admin/StayStatusPanel";
import { ToastLine, useToast } from "@/components/ui/toast";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useResortBusinessDate } from "@/shared/format/dates";

/** On the receipt of a stay's bill: the check-out the guest was paying for, without looking the stay up again. */
export function ReceiptCheckOut({ bookingId }: { bookingId: Id<"bookings"> }) {
  const { data: stay } = useQueryStatus(api.bookings.admin.getForAdmin, useForReach({ bookingId }));
  const today = useResortBusinessDate();
  const [notice, setNotice] = useState("");
  const toast = useToast();
  if (notice) return toast.current ? <ToastLine {...toast} /> : <p role="status" className="text-sm font-medium">{notice}</p>;
  if (!stay || stay.status !== "confirmed" || stay.stayStatus === "checked_out" || (stay.stayStatus !== "checked_in" && stay.checkOut > today)) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-3 py-2">
      <p className="min-w-0 flex-1 text-sm wrap-anywhere">{stay.guestName} · {stay.propertyName}</p>
      <StayStatusButtons stay={stay} only="checked_out" size="default" onDone={(done, undo) => {
        setNotice(`${stay.guestName}: ${done}`);
        if (undo) toast.show(`${stay.guestName}: ${done}`, { label: "Undo", run: async () => { await undo(); setNotice(""); } });
      }} />
    </div>
  );
}
