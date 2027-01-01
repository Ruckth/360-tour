import { MESSAGE_LANGUAGE_NAMES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import { PAY_PLANS, PAY_PLAN_TITLE, type PayPlan } from "convex/shared/payPlan";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { staffDateTime } from "@/shared/format/dates";
import { Disclosure } from "@/components/ui/disclosure";
import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { STATUS_LABELS } from "@/components/admin/labels";
import { formatMoney } from "@/shared/format";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

type Change = FunctionReturnType<typeof api.services.admin.listAppointmentHistoryPage>["page"][number];
type Value = Change["changes"][number]["from"];

const KIND_LABELS: Record<Change["kind"], string> = {
  rescheduled: "Rescheduled",
  turnaround: "Turnaround changed",
  details: "Details edited",
  service: "Service changed",
  addons: "Add-ons changed",
  status: "Status changed",
  cancelled: "Cancelled",
  payment: "Payment updated",
  rebooked: "Booked again",
};

const FIELD_LABELS: Record<string, string> = {
  amountPaid: "Gross paid", amountRefunded: "Refunded", financialRevision: "Financial revision", method: "Payment method", refundMethod: "Refund method", refundAmount: "Refund amount", paymentId: "Payment entry", refundId: "Refund entry",
  depositPaidAt: "Deposit paid at", receiptNumber: "Receipt", finalPrice: "Final price", discount: "Discount", finalCondition: "Applied condition", providerChargeId: "Stripe charge", providerRefundId: "Stripe refund", sessionId: "Stripe session",
  staffNameSnapshot: "Recorded staff name", serviceNameSnapshot: "Recorded service name", cancelledAt: "Cancelled at", cancelledBy: "Cancelled by", cancellationReason: "Cancellation reason", refundedAt: "Refunded at",
  created: "Reference", effectiveAt: "Effective time", warning: "Historical exception", staffName: "Staff at creation", serviceName: "Service at creation", paidAt: "Paid at", paidBy: "Payment recorded by",
  staffId: "Staff",
  serviceId: "Service",
  start: "Starts",
  end: "Service ends",
  blockedUntil: "Occupied until",
  price: "Price",
  currency: "Currency",
  status: "Status",
  paymentStatus: "Payment",
  guestName: "Guest name",
  guestPhone: "Phone",
  guestEmail: "Email",
  notes: "Notes",
  rebookedAs: "New appointment",
  payPlan: PAY_PLAN_TITLE,
  guestLocale: "Language", whatsappUpdates: "WhatsApp updates",
  addOns: "Add-ons",
  addOnsMinutes: "Add-on minutes",
  addOnsPrice: "Add-ons price",
  askedFor: "Asked for",
};

const TIME_FIELDS = new Set(["start", "end", "blockedUntil", "effectiveAt", "paidAt", "depositPaidAt", "refundedAt", "cancelledAt"]);
const appointmentLabels: Record<string, string> = STATUS_LABELS.appointment;
const paymentLabels: Record<string, string> = STATUS_LABELS.payment;

/** Who changed the appointment, when, and each old → new value. Newest first; the server caps the list. */
export function AppointmentHistory({
  appointmentId,
  staffName,
  serviceName,
}: {
  appointmentId: Id<"appointments">;
  staffName: (id: string) => string;
  serviceName: (id: string) => string;
}) {
  const { results: history, status, loadMore } = usePaginatedQuery(api.services.admin.listAppointmentHistoryPage, useForReach({ appointmentId }), { initialNumItems: 25 });

  function show(field: string, value: Value, currency: string): string {
    if (value === null || value === "") return "—";
    if (typeof value === "number") {
      if (TIME_FIELDS.has(field)) return staffDateTime(value);
      if (["price", "addOnsPrice", "amountPaid", "amountRefunded", "refundAmount", "finalPrice", "discount"].includes(field)) return formatMoney(value, currency);
      return String(value);
    }
    if (field === "staffId") return staffName(value);
    if (field === "guestLocale") return MESSAGE_LANGUAGE_NAMES[value as MessageLanguage] ?? value;
    if (field === "payPlan") return PAY_PLANS[value as PayPlan] ?? value;
    if (field === "serviceId") return serviceName(value);
    if (field === "status") return appointmentLabels[value] ?? value;
    if (field === "paymentStatus") return paymentLabels[value] ?? value;
    return value;
  }

  return (
    // One closed section per record (rule 4).
    <Disclosure label="History" summaryId="appointment-history" contentClassName="grid gap-2 pb-2">
      {status === "LoadingFirstPage" ? (
        <Skeleton className="h-12" />
      ) : history.length === 0 ? (
        <p className="text-sm text-muted-foreground">No recorded history for this legacy appointment.</p>
      ) : (
        <ol className="grid gap-3">
          {history.map((entry) => (
            <li key={entry._id} className="grid gap-1 border-s-2 border-border ps-3 text-sm">
              <p className="font-medium">
                {entry.changes.some(change => change.field === "created") ? "Appointment created" : KIND_LABELS[entry.kind]}
                <span className="font-normal text-muted-foreground">
                  {" "}· {staffDateTime(entry.at)} · {entry.actor === "guest" ? "Guest, in chat" : entry.actor}
                </span>
              </p>
              {entry.reason ? <p className="text-muted-foreground">Reason: {entry.reason}</p> : null}
              <ul className="grid gap-0.5 text-xs text-muted-foreground">
                {entry.changes.filter(change => change.field !== "financialRevision").map((change, index) => (
                  <li key={`${change.field}-${index}`}>
                    {FIELD_LABELS[change.field] ?? change.field}: {show(change.field, change.from, entry.currencyBefore)} → {show(change.field, change.to, entry.currencyAfter)}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {status === "CanLoadMore" || status === "LoadingMore" ? <Button variant="ghost" className="-ms-4 justify-self-start" disabled={status === "LoadingMore"} onClick={() => loadMore(25)}>{status === "LoadingMore" ? "Loading history…" : "Load earlier history"}</Button> : null}
    </Disclosure>
  );
}
