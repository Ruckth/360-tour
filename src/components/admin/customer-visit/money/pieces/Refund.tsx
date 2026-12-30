import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { AppointmentMoneyDialog } from "@/components/admin/AppointmentFinancials";
import { RefundDialog } from "@/components/admin/BookingFinancials";
import { bookingPath } from "@/components/admin/customers/customer-stays";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import Link from "@/platform/link";
import { formatMoney } from "@/shared/format";
import type { Target } from "./use-take-payment";

type Targets = NonNullable<ReturnType<typeof useTargets>>;
const useTargets = (customerId: Id<"customers">, source: Target) => useQuery(api.pos.customerMoney.refundTargets, useForToday({ customerId, source }));
type Choice = { appointment: Targets["appointments"][number] } | { bookingId: Id<"bookings"> };

/**
 * Money back through the forms the resort already uses: the appointment's, the booking's, or for goods the
 * receipt's own Refund and Return. With one thing to give back for, its form opens straight away.
 */
export default function Refund({ customerId, source, onReceipt, onClose }: { customerId: Id<"customers">; source: Target; onReceipt: (orderId: Id<"orders">) => void; onClose: () => void }) {
  const targets = useTargets(customerId, source);
  const [picked, setPicked] = useState<Choice | null>(null);
  const choices: Choice[] = targets ? [...targets.appointments.map((appointment) => ({ appointment })), ...targets.bookings.map((bookingId) => ({ bookingId }))] : [];
  const only = targets && choices.length === 1 && !targets.goods ? choices[0] : null;
  const choice = picked ?? only;
  if (choice) return "bookingId" in choice ? <StayRefund bookingId={choice.bookingId} receipt={"orderId" in source ? source.orderId : undefined} onClose={onClose} /> : <VisitRefund appointment={choice.appointment} source={source} onClose={onClose} />;
  const goods = targets?.goods && "orderId" in source ? source.orderId : null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogTitle>Refund</DialogTitle>
        <DialogDescription>{!targets ? "Looking up what was paid." : choices.length || goods ? "What is the money back for?" : "Ask a manager to refund this."}</DialogDescription>
        {!targets ? <SkeletonRows label="Loading refund choices" rows={2} /> : (
          <div className="grid gap-2">
            {choices.map((one) => "bookingId" in one
              ? <Button key={one.bookingId} variant="outline" className="min-h-11 justify-start" onClick={() => setPicked(one)}>The stay</Button>
              : <Button key={one.appointment._id} variant="outline" className="h-auto min-h-11 justify-start whitespace-normal text-left" onClick={() => setPicked(one)}>{one.appointment.name} · {formatMoney(one.appointment.price, one.appointment.currency)}</Button>)}
            {goods ? <Button variant="outline" className="h-auto min-h-11 justify-start whitespace-normal text-left" onClick={() => onReceipt(goods)}>Goods and add-ons: refund them on the receipt</Button> : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Nothing({ onClose, why = "Nothing is left to give back here.", bookingId }: { onClose: () => void; why?: string; bookingId?: Id<"bookings"> }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent><DialogTitle>Refund</DialogTitle><DialogDescription>{why}</DialogDescription>
        {bookingId ? <Button asChild variant="outline" className="min-h-11"><Link href={bookingPath(bookingId)}>Open booking</Link></Button> : null}
      </DialogContent>
    </Dialog>
  );
}

function VisitRefund({ appointment, source, onClose }: { appointment: Targets["appointments"][number]; source: Target; onClose: () => void }) {
  const data = useQuery(api.services.admin.getAppointmentFinancials, { appointmentId: appointment._id });
  // What the form was opened on: a refund that lands must not swap the form under it.
  const [kept, setKept] = useState<{ max: number; orderId?: Id<"orders">; paymentId?: Id<"appointmentPayments">; revision: number } | null>(null);
  if (data && !kept) {
    const order = "orderId" in source ? data.orders.find((row) => row.orderId === source.orderId) : data.orders.find((row) => row.refundable > 0);
    const payment = data.payments.find((row) => row.status === "recorded" && row.amount > row.refunded);
    const max = Math.min(order ? order.refundable : payment ? payment.amount - payment.refunded : 0, data.money.net);
    if (max > 0) setKept({ max, revision: data.revision, ...(order ? { orderId: order.orderId } : { paymentId: payment!._id }) });
  }
  if (!data) return null;
  if (!kept) return <Nothing onClose={onClose} />;
  // The form reads only these of the appointment for a refund.
  const form = { _id: appointment._id, currency: appointment.currency, price: appointment.price, paymentStatus: appointment.paymentStatus, revision: appointment.revision } as Doc<"appointments">;
  const { revision, ...dialog } = kept;
  return <AppointmentMoneyDialog appointment={form} revision={revision} data={data} dialog={{ kind: "refund", ...dialog }} onClose={onClose} quickReasons />;
}

function StayRefund({ bookingId, receipt, onClose }: { bookingId: Id<"bookings">; receipt?: Id<"orders">; onClose: () => void }) {
  const booking = useQuery(api.bookings.admin.getForAdmin, { bookingId });
  const data = useQuery(api.bookings.admin.bookingFinancials, { bookingId });
  if (booking === undefined || data === undefined) return null;
  if (!booking || !data) return <Nothing onClose={onClose} />;
  if (data.money.refundable <= 0) {
    return booking.status === "cancelled" ? <Nothing onClose={onClose} />
      : <Nothing onClose={onClose} bookingId={bookingId} why="This stay only gives back money paid above its price. Correct the price or cancel the booking first." />;
  }
  // Opened from a receipt: the form starts on the payment that receipt took.
  const taken = receipt ? data.payments.find((row) => row.order?._id === receipt && row.refundable > 0) : undefined;
  return <RefundDialog booking={booking} data={data} initialTarget={taken ? `payment:${taken._id}` : undefined} onClose={onClose} quickReasons />;
}
