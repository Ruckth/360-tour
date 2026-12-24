import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { useStaffAccess } from "@/components/admin/staff-access";
import { formatMoney } from "@/shared/format";
import { monthNameLong } from "@/shared/format/dates";
import { InlineErrorBoundary } from "./ErrorBoundary";

/** "November", or "November 2026" when the other month is in another year. */
function monthName(month: string, other?: string) {
  const [year, number] = month.split("-").map(Number);
  const name = monthNameLong(number!, "en");
  return other && other.slice(0, 4) !== month.slice(0, 4) ? `${name} ${year}` : name;
}

function MovePreview({ appointmentId, staffId, nameOf }: { appointmentId: Id<"appointments">; staffId: Id<"staff">; nameOf: (id: Id<"staff">) => string }) {
  const preview = useQuery(api.services.pay.commission.previewStaffChange, { appointmentId, staffId });
  if (!preview?.enabled) return null;
  const { from, to, month, paidMonth, monthClosed, splitCleared } = preview;
  // A refunded visit has no commission left to move.
  if (!from?.amount && !to.amount) return null;
  const first = (id: Id<"staff">) => nameOf(id).split(" ")[0];
  const where = monthClosed ? `${monthName(paidMonth, month)} is closed, counted in ${monthName(month, paidMonth)}` : `counted in ${monthName(month)}`;
  const move = from ? `Commission moves: ${first(from.staffId)} ${formatMoney(from.amount)} → ${first(to.staffId)} ${formatMoney(to.amount)}` : `Commission: ${first(to.staffId)} ${formatMoney(to.amount)}`;
  return (
    <p role="status" data-testid="commission-move" className="text-sm text-muted-foreground">
      {move} · {where}{splitCleared ? " · the shared split ends" : ""}
    </p>
  );
}

/**
 * The reschedule dialog's commission line: shown to managers and the owner when a paid visit moves to
 * another person. Nothing shows while staff pay is off or the read fails.
 */
export function CommissionMove({ appointment, staffId, nameOf }: {
  appointment: Pick<Doc<"appointments">, "_id" | "staffId" | "paymentStatus">; staffId: Id<"staff">; nameOf: (id: Id<"staff">) => string;
}) {
  const approve = useStaffAccess().capabilities.approve;
  if (!approve || staffId === appointment.staffId || appointment.paymentStatus === "unpaid") return null;
  return (
    <InlineErrorBoundary message="" resetKey={staffId} renderFallback={() => null}>
      <MovePreview appointmentId={appointment._id} staffId={staffId} nameOf={nameOf} />
    </InlineErrorBoundary>
  );
}
