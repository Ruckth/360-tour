"use client";

import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { appointmentRevision } from "convex/shared/appointmentWindow";
import { useState } from "react";
import { ChangeConfirmDialog } from "@/components/admin/ChangeConfirmDialog";
import { formatMoney } from "@/components/admin/labels";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { timeRange } from "@/lib/schedule-changes";
import { appointmentGuestLabel, PAYMENT_LABELS, appointmentStatus } from "@/lib/staff-bookings";
import { staffDate } from "@/lib/staff-time";

const REASON_MAX = 500;

function paymentConsequence(appointment: Doc<"appointments">) {
  const net = Math.max(0, (appointment.amountPaid ?? 0) - (appointment.amountRefunded ?? 0));
  if (appointment.paymentStatus === "paid") {
    return `${formatMoney(net || appointment.price, appointment.currency)} was paid. Cancelling doesn't refund it: if you return the money, record the refund afterwards.`;
  }
  if (appointment.rangeOffer && net > 0) {
    return `${formatMoney(net, appointment.currency)} net deposit was received. Cancelling releases the slot without moving money—apply the saved cancellation policy below and record any refund afterwards.`;
  }
  if (appointment.paymentStatus === "refunded") return "The payment was already refunded.";
  return "Nothing was paid, so there is nothing to refund.";
}

/** Cancels with an optional reason. The record, its payment state and its history stay; the time is freed. */
export function CancelAppointmentDialog({
  appointment,
  serviceName,
  staffName,
  onClose,
}: {
  appointment: Doc<"appointments">;
  serviceName: string;
  staffName: string;
  onClose: () => void;
}) {
  const cancel = useMutation(api.services.commands.cancelAppointment.cancelAppointment);
  const [original] = useState(appointment);
  const [reason, setReason] = useState("");
  const same = (label: string, value: string) => ({ label, before: value, after: value });
  const payment = PAYMENT_LABELS[original.paymentStatus];

  return (
    <ChangeConfirmDialog
      title={`Cancel ${serviceName} for ${appointmentGuestLabel(original)}?`}
      description={`${staffName}'s time is freed for other bookings. The appointment, its payment state and history are kept. ${paymentConsequence(original)}`}
      rows={[
        same("Service", serviceName),
        same("When", `${staffDate(original.start, { weekday: true })}, ${timeRange(original.start, original.end)}`),
        same("Staff", staffName),
        { label: "Status", before: appointmentStatus(original.status).label, after: appointmentStatus("cancelled").label },
        same("Payment", payment),
      ]}
      footnote={<p>The guest isn&apos;t notified automatically.</p>}
      confirmLabel="Cancel appointment"
      keepLabel="Keep appointment"
      destructive
      onConfirm={async () => {
        await cancel({ appointmentId: original._id, expectedRevision: appointmentRevision(original), reason: reason.trim() || undefined });
      }}
      onClose={onClose}
    >
      <div className="grid gap-3">
        {original.rangeOffer ? (
          <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">
              Saved cancellation terms · Net deposit held: {formatMoney(Math.max(0, (original.amountPaid ?? 0) - (original.amountRefunded ?? 0)), original.currency)}
            </p>
            <p className="mt-1 whitespace-pre-wrap">{original.rangeOffer.cancellationPolicy}</p>
          </div>
        ) : null}
        <div className="grid gap-2">
          <Label htmlFor="cancel-reason">Reason (optional)</Label>
          <Textarea
            id="cancel-reason"
            maxLength={REASON_MAX}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Guest unwell, changed plans…"
          />
        </div>
      </div>
    </ChangeConfirmDialog>
  );
}
