import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { appointmentRevision } from "convex/shared/appointmentWindow";
import { CONTACT_NOT_SHOWN } from "convex/shared/customerPermissions";
import { pressureQuestion } from "convex/shared/intakeRules";
import { MAX_TOGETHER } from "convex/shared/places";
import { addOnsForService } from "convex/shared/serviceAddOns";
import { DAY_MS, resortTime24, resortTodayIso } from "convex/shared/time";
import { visitKey } from "convex/shared/visitKey";
import { CreditCard, MoreHorizontal, Move, UserPlus, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { AppointmentMoneyDialog } from "@/components/admin/AppointmentFinancials";
import { AskedHeart, hasAskedFor } from "@/components/admin/AskedFor";
import { addOnsLock } from "@/components/admin/appointment-terms";
import { CancelAppointmentDialog } from "@/components/admin/CancelAppointmentDialog";
import { ChangeAddOnsDialog } from "@/components/admin/ChangeAddOnsDialog";
import { canOpenCustomers } from "@/components/admin/admin-access";
import { customerPath } from "@/components/admin/customers/customer-ui";
import { PageLink } from "@/components/admin/customers/PageLink";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { LazyReturnItems } from "@/components/admin/lazy-return-items";
import { useStaffAccess } from "@/components/admin/staff-access";
import { visitGiveBack } from "@/components/admin/visit-refund";
import { Button, ButtonLink } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { canMove, firstName } from "@/lib/admin/in-hand/calendar";
import { addPerson, bookAgain, type Stay } from "@/lib/admin/in-hand/hold";
import { canCancel, DONE, isOver, moneyWords, nextStep } from "@/lib/admin/in-hand/opened";
import { firstName as tabName, useTabTitle } from "@/lib/react/use-tab-title";
import { appointmentServiceLabel } from "@/lib/service-options";
import { appointmentStatus, displayStatus, useNow } from "@/lib/staff-bookings";
import { useRouter } from "@/platform/navigation";
import type { TimeWish } from "@/lib/admin/in-hand/places";
import { useConnected } from "@/shared/convex/use-connected";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { CancelTray, type Cancelled } from "./CancelTray";
import { focusMain } from "./Choice";
import { Frame, type Main } from "./Frame";
import type { HandStart } from "./scene";
import { useHeard } from "./Tell";
import { LINE, TrayLine } from "./TrayLine";

type Appointment = Doc<"appointments"> & { contactHidden?: true };
type Service = Doc<"services">;

/** A booking that was tapped: who, when and what is to pay, its next step, and what else can be done with it. */
export function OpenBooking({ appointment, cancelling = false, waits, mates, services, serviceById, staffById, mayBook, onMove, onStart, onOpen, onPage, onClose, onSize, onSaid, onCancelled }: {
  appointment: Appointment;
  /** Opens at why it is cancelled. */
  cancelling?: boolean;
  /** Cancelled for the waiting list: they wait for this time of day. */
  waits?: TimeWish;
  /** Who came along, or was cancelled together with it. */
  mates: readonly Appointment[];
  /** Active ones. */
  services: readonly Service[];
  serviceById: ReadonlyMap<string, Service>;
  staffById: ReadonlyMap<string, Doc<"staff">>;
  mayBook: boolean;
  onMove: () => void;
  onStart: (start: HandStart) => void;
  onOpen: (id: Id<"appointments">) => void;
  /** The full page, or straight to changing it. */
  onPage: (editing?: boolean) => void;
  onClose: () => void;
  onSize: () => void;
  onSaid: (message: string, undo?: () => Promise<unknown>) => void;
  onCancelled: (cancelled: Cancelled) => void;
}) {
  const access = useStaffAccess(), { capabilities } = access, now = useNow(), router = useRouter(), connected = useConnected();
  const service = serviceById.get(appointment.serviceId), offered = services.some((one) => one._id === appointment.serviceId);
  const finance = useQuery(api.services.admin.getAppointmentFinancials, { appointmentId: appointment._id });
  const villa = useQuery(api.bookings.admin.getForAdmin, useForReach(appointment.bookingId && capabilities.bookings ? { bookingId: appointment.bookingId } : "skip"));
  // A new booking for this guest is linked to their stay too, so it waits until that is known.
  const finding = appointment.bookingId !== undefined && capabilities.bookings && villa === undefined;
  const asked = useQuery(api.services.intake.appointmentDetails, useForReach(appointment.intakeRevision ? { appointmentId: appointment._id } : "skip"));
  const catalogue = useQuery(api.services.addOns.listAddOns, {});
  const updateStatus = useMutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus);
  const correct = useMutation(api.services.commands.correctAppointmentStatus.correctAppointmentStatus);
  const setAsked = useMutation(api.services.commands.setAskedFor.setAskedFor), nameOf = (id: Id<"staff">) => staffById.get(id)?.name ?? "a former staff member";
  const takeBack = useMutation(api.services.commands.undoAppointmentStep.undoAppointmentStep);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [tray, setTray] = useState<"more" | "cancel" | null>(cancelling && canCancel(appointment) ? "cancel" : null);
  const [dialog, setDialog] = useState<{ kind: "addons" | "money" | "return" } | { kind: "cancel"; reason: string; tell: boolean } | null>(null);

  // Asked when More opens, so it is known by the time somebody cancels.
  const heard = useHeard(tray && canCancel(appointment) ? { appointmentId: appointment._id, start: null } : "skip");
  const name = firstName(appointment.guestName) || "The guest", together = mates.filter((one) => !isOver(one) && one.start === appointment.start);
  useTabTitle(tabName(appointment.guestName));
  const back = finance && visitGiveBack(finance, capabilities), step = nextStep(appointment, now);
  const stay: Stay | undefined = villa && appointment.bookingId ? { bookingId: appointment.bookingId, villaName: villa.propertyName, checkIn: villa.checkIn, checkOut: villa.checkOut } : undefined;
  const pressure = asked && pressureQuestion(asked.snapshot.fields), wants = pressure && (asked.beforeServiceAnswers?.[pressure.key] ?? asked.bookingAnswers[pressure.key]);

  async function mark(to: "arrived" | "in_service" | "completed" | "no_show") {
    if (busy) return;
    const { _id: appointmentId, status: before } = appointment, revision = appointmentRevision(appointment);
    setBusy(true);
    setError("");
    try {
      const result = await updateStatus({ appointmentId, status: to, expectedRevision: revision });
      // Taken back only while nothing else changed on it. A clock that is a little fast is no reason to refuse.
      // Arrived, in service and no-show are taken back in full, or not offered. A finished visit is corrected.
      onSaid(`${name} ${DONE[to]}`, to === "completed"
        ? () => correct({ appointmentId, status: before, reason: "Undo", expectedRevision: revision + 1, effectiveAt: Date.now() - 10_000 })
        : result?.undo ? () => takeBack({ appointmentId, expectedRevision: revision + 1 }) : undefined);
    } catch (failure) {
      setError(errorText(failure, "Couldn’t save this. Try again."));
    } finally {
      setBusy(false);
    }
  }
  async function ask(staffId: Id<"staff"> | null) {
    if (busy) return;
    const { _id: appointmentId, askedStaffId: before } = appointment, expectedRevision = appointmentRevision(appointment);
    setBusy(true);
    setError("");
    try {
      await setAsked({ appointmentId, expectedRevision, staffId });
      onSaid(staffId ? `${name} asked for ${nameOf(staffId)}` : `“Asked for ${before ? nameOf(before) : ""}” is off`, () => setAsked({ appointmentId, expectedRevision: expectedRevision + 1, staffId: before ?? null }));
    } catch (failure) {
      setError(errorText(failure, "Couldn’t save this. Try again."));
    } finally {
      setBusy(false);
    }
  }
  const again = () => { if (service) onStart({ date: resortTodayIso(Math.max(now, appointment.start)), booking: bookAgain(appointment, service, stay), wanted: { start: Math.max(now, appointment.start), staffId: appointment.staffId } }); };
  const checkout = `/admin/checkout?appointment=${appointment._id}` as const;
  const main = ((): Main | null => {
    if (busy) return { label: "Saving…", run: () => {}, off: true };
    if (step?.kind === "status") return { label: step.label, run: () => void mark(step.to) };
    if (step?.kind === "pay") return capabilities.checkout ? { label: step.label, run: () => router.push(checkout) } : null;
    if (step?.kind === "page") return { label: step.label, run: () => onPage() };
    // Whoever can't give it back sees that it is still there, and goes on.
    if (step?.kind === "back" && back?.can !== false) return { label: step.label, off: !back, run: () => setDialog({ kind: back!.viaReturn ? "return" : "money" }) };
    return isOver(appointment) && offered && mayBook ? { label: "Book again", off: finding, run: again } : null;
  })();

  // Pressed on the calendar with the keyboard or the mouse: Enter goes on with the button, Escape goes back.
  const close = useRef<HTMLButtonElement>(null), asksWhy = useRef(tray === "cancel");
  useEffect(() => {
    // Opened at why it is cancelled, the focus is in there: taken out of it, that list would close.
    if (asksWhy.current) return;
    const frame = requestAnimationFrame(() => { focusMain(); if (!document.activeElement?.closest("[data-in-hand]")) close.current?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [appointment._id]);

  const status = appointmentStatus(displayStatus(appointment)), lock = addOnsLock(appointment, service, now, finance?.openOrderNumber);
  const extras = catalogue && service ? addOnsForService(catalogue, service).map((addOn) => ({ id: addOn._id, name: addOn.name, minutes: addOn.durationMin, price: addOn.price })) : catalogue && [];
  const pays = capabilities.checkout && step?.kind !== "pay" && step?.kind !== "page" && !isOver(appointment) && appointment.paymentStatus === "unpaid" && !appointment.coverage;
  const choose = (run: () => void) => () => { setTray(null); run(); };
  const day = resortTodayIso(appointment.start), other = appointment.end - appointment.start < DAY_MS && day !== resortTodayIso(now);
  return (
    <>
      <Frame
        label={`Booking of ${appointment.guestName || "an unnamed guest"}`} testid="open-booking" wide main={main} busy={busy} closeLabel="Close" closeRef={close} onClose={onClose} onSize={onSize}
        who={<>
          <p className="text-base leading-tight font-semibold break-words">{appointment.guestName || "Unnamed guest"}</p>
          <p className="text-sm text-muted-foreground tabular-nums">
            {other ? `${formatDate(day, { style: "short", weekday: true })}, ` : ""}{resortTime24(appointment.start)}–{resortTime24(appointment.end)} · {appointmentServiceLabel(service, appointment)} · {staffById.get(appointment.staffId)?.name ?? "Former staff member"}{stay ? ` · ${stay.villaName}` : ""}
          </p>
          <p className="text-sm font-medium">{[status.label, moneyWords(appointment)].filter(Boolean).join(" · ")}</p>
          {appointment.askedStaffId ? <p className="flex items-center gap-1 text-sm text-muted-foreground">{hasAskedFor(appointment) ? <AskedHeart /> : null}Asked for {nameOf(appointment.askedStaffId)}</p> : null}
          {appointment.contactHidden ? <p className="text-sm text-muted-foreground">{CONTACT_NOT_SHOWN}</p> : appointment.guestPhone ? (
            <a href={`tel:${appointment.guestPhone}`} className="inline-flex min-h-6 items-center rounded-sm text-sm tabular-nums underline decoration-muted-foreground/40 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">{appointment.guestPhone}</a>
          ) : null}
        </>}
        choices={(
          <div className="flex w-full items-stretch justify-around @min-[38rem]:w-auto @min-[38rem]:justify-start">
            {canMove(appointment, now) ? <Act icon={Move} label="Move" disabled={busy} onClick={onMove} /> : null}
            {appointment.status === "booked" && appointment.start > now && mayBook && offered && !appointment.contactHidden && together.length + 1 < MAX_TOGETHER && service
              ? <Act icon={UserPlus} label="Add person" disabled={busy || finding} onClick={() => onStart({ date: day, booking: addPerson(appointment, [appointment, ...together].map((one) => one._id), service, stay), wanted: { start: appointment.start } })} /> : null}
            {!pays ? null : appointment.rangeOffer ? <Act icon={CreditCard} label="Payment" disabled={busy} onClick={() => onPage()} />
              : <ButtonLink href={checkout} variant="ghost" className={ACT}><CreditCard aria-hidden className="size-4" />Payment</ButtonLink>}
            <Popover open={tray !== null} onOpenChange={(open) => setTray(open ? "more" : null)}>
              <PopoverTrigger asChild><Act icon={MoreHorizontal} label="More" disabled={busy} /></PopoverTrigger>
              <PopoverContent side="top" align="end" collisionPadding={8} aria-label={tray === "cancel" ? "Cancel this booking" : "More"} className="w-80 p-1.5">
                {tray === "cancel" ? (
                  <CancelTray
                    people={[appointment, ...together.filter(canCancel)]} waits={waits} back={back} heard={heard}
                    onDialog={(reason, tell) => { setTray(null); setDialog({ kind: "cancel", reason, tell }); }}
                    onCancelled={(cancelled) => { setTray(null); onCancelled(cancelled); }}
                  />
                ) : (
                  <div className="grid gap-0.5">
                    <TrayLine onClick={choose(() => onPage(true))}>Change massage, guest or note</TrayLine>
                    {extras && !lock && (extras.length || appointment.addOns?.length) ? <TrayLine onClick={choose(() => setDialog({ kind: "addons" }))}>Change add-ons</TrayLine> : null}
                    {offered && mayBook && main?.run !== again ? <TrayLine disabled={finding} onClick={choose(again)}>Book again</TrayLine> : null}
                    {!mayBook || isOver(appointment) ? null : appointment.askedStaffId
                      ? <TrayLine onClick={choose(() => void ask(null))}>Take off “asked for {nameOf(appointment.askedStaffId)}”</TrayLine>
                      : <TrayLine onClick={choose(() => void ask(appointment.staffId))}>{name} asked for {nameOf(appointment.staffId)}</TrayLine>}
                    {canCancel(appointment) && appointment.start <= now ? <TrayLine onClick={choose(() => void mark("no_show"))}>No-show</TrayLine> : null}
                    <PageLink target={{ visit: visitKey({ kind: "appointment", appointmentId: appointment._id }) }}
                      // With the visit page off, the guest's own page is the way to them.
                      off={appointment.attendeeId && access.companyScope && canOpenCustomers(access) ? <ButtonLink href={customerPath(appointment.attendeeId)} variant="ghost" className={LINE}>View customer</ButtonLink> : null}
                    >{(href) => <ButtonLink href={href} variant="ghost" className={LINE}>Open visit</ButtonLink>}</PageLink>
                    <TrayLine onClick={choose(() => onPage())}>Open the full page</TrayLine>
                    {canCancel(appointment) ? <TrayLine className="text-destructive" onClick={() => setTray("cancel")}>Cancel this booking</TrayLine> : null}
                  </div>
                )}
              </PopoverContent>
            </Popover>
          </div>
        )}
        line={error || busy && !connected || mates.length || wants || appointment.notes ? (
          <div className="grid max-h-28 gap-0.5 overflow-y-auto pt-1 text-sm text-muted-foreground">
            {error ? <p role="alert" className="text-destructive">{error}</p> : busy && !connected ? <p role="status" className="font-medium text-foreground">No connection. This is saved as soon as you are back online.</p> : null}
            {mates.length ? (
              <p>Together with {mates.map((one, i) => (
                <span key={one._id}>{i ? i === mates.length - 1 ? " and " : ", " : ""}<button type="button" onClick={() => onOpen(one._id)} className="rounded-sm text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">{one.guestName || "an unnamed guest"}</button></span>
              ))}</p>
            ) : null}
            {wants ? <p>Pressure: <span className="text-foreground">{String(wants)}</span></p> : null}
            {appointment.notes ? <p className="whitespace-pre-wrap text-foreground wrap-anywhere">{appointment.notes}</p> : null}
          </div>
        ) : null}
      />
      {dialog?.kind === "addons" ? <ChangeAddOnsDialog appointment={appointment} offered={extras} staffName={staffById.get(appointment.staffId)?.name ?? "The therapist"} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "cancel" ? <CancelAppointmentDialog appointment={appointment} serviceName={appointment.serviceNameSnapshot ?? service?.name ?? "Service"} staffName={staffById.get(appointment.staffId)?.name ?? "The therapist"} opening={dialog} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "return" && back?.returnOrder ? <LazyReturnItems orderId={back.returnOrder} appointmentId={appointment._id} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "money" && finance && back?.sources[0] ? (
        <AppointmentMoneyDialog appointment={appointment} revision={finance.revision} data={finance} quickReasons dialog={{ kind: "refund", ...back.sources[0].reference, max: Math.min(back.sources[0].left, finance.money.net) }} onClose={() => setDialog(null)} />
      ) : null}
    </>
  );
}

const ACT = "h-auto min-h-12 flex-col gap-1 border-0 px-3 py-1.5 text-xs font-semibold";
function Act({ icon: Icon, label, ...props }: { icon: LucideIcon; label: string } & ComponentProps<typeof Button>) {
  return <Button variant="ghost" className={ACT} {...props}><Icon aria-hidden className="size-4" />{label}</Button>;
}
