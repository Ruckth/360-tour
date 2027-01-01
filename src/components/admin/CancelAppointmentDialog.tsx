import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { appointmentRevision } from "convex/shared/appointmentWindow";
import { useState } from "react";
import { ChangeConfirmDialog } from "@/components/admin/ChangeConfirmDialog";
import { formatMoney } from "@/shared/format";
import { Disclosure } from "@/components/ui/disclosure";
import { ReasonField } from "@/components/ui/reason-field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { newAttemptKey } from "./admin-bookings-shared";
import { LazyReturnItems } from "./lazy-return-items";
import { timeRange } from "@/lib/schedule-changes";
import { appointmentGuestLabel } from "@/lib/staff-bookings";
import { staffDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { PaidBar } from "./PaidBar";
import { VisitNews } from "./guest-news";
import { RefundRows, useRefundRows } from "./RefundRows";
import { useStaffAccess } from "./staff-access";
import { useFreedTime } from "./waiting/freed";
import { visitGiveBack } from "./visit-refund";

export const REASONS = ["Guest changed plans", "Guest unwell", "No therapist free", "Booked twice"];

const NOTHING_YET: ReturnType<typeof visitGiveBack> = { sources: [], session: null, returnItems: null, returnOrder: null, viaReturn: false, can: false };

/**
 * Cancels, and settles what was paid in the same window: a refund is recorded in the same save, a package
 * session or a receipt that is refunded through Return items opens there once the time is freed.
 */
export function CancelAppointmentDialog({
  appointment,
  serviceName,
  staffName,
  opening,
  onClose,
}: {
  appointment: Doc<"appointments">;
  serviceName: string;
  staffName: string;
  /** Chosen before it opened: why, whether the guest is told, and that what was paid goes back. */
  opening?: { reason: string; tell: boolean };
  onClose: () => void;
}) {
  const cancel = useMutation(api.services.commands.cancelAppointment.cancelAppointment), freed = useFreedTime();
  const { capabilities } = useStaffAccess();
  const [original] = useState(appointment);
  const [key] = useState(() => newAttemptKey("cancel-visit"));
  const [reason, setReason] = useState(opening?.reason ?? "");
  const [choice, setChoice] = useState<"keep" | "back">(opening ? "back" : "keep");
  const [tell, setTell] = useState(opening?.tell ?? true);
  const [attempt, setAttempt] = useState<Parameters<typeof cancel>[0] | null>(null);
  const [returning, setReturning] = useState<Id<"orders"> | null>(null);
  const data = useQuery(api.services.admin.getAppointmentFinancials, { appointmentId: original._id });
  const { currency } = original;
  const net = data?.money.net ?? 0;
  const { sources, session, returnItems, returnOrder, viaReturn, can: canGiveBack } = data ? visitGiveBack(data, capabilities) : NOTHING_YET;
  const refund = useRefundRows(sources, { cap: net, currency, attempt: key });
  const back = canGiveBack && choice === "back";
  const refunding = back && !viaReturn;
  const listed = refund.parts.reduce((sum, part) => sum + part.amount, 0);
  const parts = [...refund.parts.map((part) => ({ ...part, back: refunding ? part.back : 0 })),
    ...(net > listed ? [{ key: "rest", label: returnItems ? "On its receipt" : "Not listed", amount: net - listed, back: 0 }] : [])];

  if (returning) return <LazyReturnItems orderId={returning} appointmentId={original._id} onClose={onClose} />;
  return (
    <ChangeConfirmDialog
      title={`Cancel ${serviceName} for ${appointmentGuestLabel(original)}?`}
      description={`${staffDate(original.start, { weekday: true })}, ${timeRange(original.start, original.end)}. ${staffName}'s time is free again.`}
      rows={[]}
      footnote={refunding ? <p>{refund.stripe ? "Refund online payments in Stripe first. This only records it." : "Give the money back yourself. This only records it."}</p>
        : back ? <p>One more step: Return items opens next and gives {session ? "the session back" : "back what was paid"}.</p> : null}
      confirmLabel={refunding ? `Cancel & record refund ${formatMoney(refund.total, currency)}` : back ? "Cancel & open Return items" : "Cancel appointment"}
      keepLabel="Keep appointment"
      destructive
      confirmDisabled={!attempt && (!data || (refunding && (!reason.trim() || !refund.ready)))}
      onConfirm={async () => {
        const args = attempt ?? {
          appointmentId: original._id, expectedRevision: appointmentRevision(original), reason: reason.trim() || undefined, ...(tell ? {} : { tellGuest: false }),
          ...(refunding ? { refunds: refund.refunds({ reason: reason.trim(), effectiveAt: Date.now() }) } : {}),
        };
        if (refunding) setAttempt(args);
        await cancel(args);
        freed([{ staffId: original.staffId, from: original.start, to: original.blockedUntil }]);
        if (!back || !viaReturn || !returnOrder) return;
        setReturning(returnOrder);
        return false;
      }}
      onClose={onClose}
    >
      {attempt ? <p className="text-sm text-muted-foreground">Retry sends the same cancellation and refund. Reopen to change it.</p> : null}
      <fieldset disabled={Boolean(attempt)} className="grid min-w-0 gap-4 disabled:opacity-70">
        {!data ? <p role="status" className="text-sm text-muted-foreground">Loading what was paid…</p> : null}
        {session ? <SessionDots name={session.packageName} total={session.total} left={session.left} back={back} /> : null}
        {net > 0 ? <PaidBar parts={parts} currency={currency} /> : null}
        {data && net <= 0 && !session ? <p className="text-sm text-muted-foreground">{original.paymentStatus === "refunded" ? "Already refunded." : "Nothing was paid."}</p> : null}
        {canGiveBack ? (
          <ToggleGroup value={choice} onValueChange={setChoice} aria-label={session ? "What happens to the session" : "What happens to the payment"}>
            <ToggleGroupItem value="keep" className="min-h-11 flex-1">{session ? "Keep it used" : "Keep the payment"}</ToggleGroupItem>
            <ToggleGroupItem value="back" className="min-h-11 flex-1">{session ? "Give the session back" : viaReturn ? "Return items" : "Record a refund"}</ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        {!viaReturn && sources.length > 0 && !capabilities.approve ? <p className="text-sm">The payment is kept. Someone who approves refunds can give money back afterwards.</p> : null}
        {refunding ? <RefundRows id="visit-refund" refund={refund} currency={currency} /> : null}
        <ReasonField id="cancel-reason" label={refunding ? "Reason (required)" : "Reason (optional)"} required={refunding} chips={REASONS} maxLength={500} value={reason} onChange={setReason} />
        <VisitNews appointmentId={original._id} start={null} tell={tell} onTell={setTell} off={<p className="text-sm text-muted-foreground">The guest isn&apos;t told automatically.</p>} />
        {original.rangeOffer ? <Disclosure label="Cancellation terms"><p className="whitespace-pre-wrap text-sm text-muted-foreground">{original.rangeOffer.cancellationPolicy}</p></Disclosure> : null}
      </fieldset>
    </ChangeConfirmDialog>
  );
}

/** A long package is told in words only. */
const DOTS = 20;

/** The package that paid: a dot for each session, filled while it is left; the one given back fills in. */
function SessionDots({ name, total, left, back }: { name: string; total: number; left: number; back: boolean }) {
  const now = Math.min(total, left + (back ? 1 : 0));
  return (
    <div className="grid gap-2 text-sm">
      <p className="font-medium wrap-anywhere">Paid with 1 session of {name}</p>
      {total <= DOTS ? <div aria-hidden className="flex flex-wrap gap-1.5">
        {Array.from({ length: total }, (_, index) => (
          <span key={index} className={cn("size-4 rounded-full border border-foreground/50 transition-colors duration-200 motion-reduce:transition-none", index < now && "bg-foreground", back && index === left && "ring-2 ring-foreground/40 ring-offset-2 ring-offset-background")} />
        ))}
      </div> : null}
      <p role="status" className="text-muted-foreground tabular-nums">{back ? `${left} left → ${now} left` : `${left} of ${total} left`}</p>
    </div>
  );
}
