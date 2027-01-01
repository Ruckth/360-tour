import { ToastLine, useToast } from "@/components/ui/toast";
import { CONTACT_NOT_SHOWN } from "convex/shared/customerPermissions";
import { PAY_PLAN_TITLE, payPlanToShow } from "convex/shared/payPlan";
import { needsServiceDeposit } from "convex/shared/serviceRange";
import { addOnsForService, appointmentAddOnsMinutes, visitCost } from "convex/shared/serviceAddOns";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { PageLink } from "@/components/admin/customers/PageLink";
import { canOpenCustomers } from "@/components/admin/admin-access";
import { customerPath } from "@/components/admin/customers/customer-ui";
import { visitKey } from "convex/shared/visitKey";
import { addOnLine } from "@/components/admin/AddOnChecklist";
import { AppointmentEditForm } from "@/components/admin/AppointmentEditForm";
import { WhatsappYesRow } from "@/components/admin/WhatsappYesRow";
import { ChangeAddOnsDialog } from "@/components/admin/ChangeAddOnsDialog";
import { addOnsLock, termsLock } from "@/components/admin/appointment-terms";
import { AppointmentAttendeeDialog } from "@/components/admin/AppointmentAttendeeDialog";
import { worksAtResort } from "./admin-access";
import { useStaffAccess } from "./staff-access";
import { AppointmentIntakeDetails } from "@/components/admin/AppointmentIntakeDetails";
import { SuppliesUsedList } from "@/components/admin/ServiceSuppliesEditor";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import {
  appointmentRevision,
  canBookAgain,
  canEditTurnaround,
  canCorrectAppointmentTime,
  canReschedule,
  serviceMinutes,
  turnaroundMinutes,
} from "convex/shared/appointmentWindow";
import { CalendarClock, ChevronRight, Pencil, Repeat, UserPlus, X } from "lucide-react";
import { useTranslations } from "use-intl";
import { useState, type ReactNode } from "react";
import { AppointmentCorrectionDialog } from "@/components/admin/AppointmentCorrectionDialog";
import { AppointmentFeeAction } from "@/components/admin/AppointmentFeeAction";
import { AppointmentFinancials, AppointmentMoneyBlock } from "@/components/admin/AppointmentFinancials";
import { AppointmentHistory } from "@/components/admin/AppointmentHistory";
import { BookingOrders } from "@/components/admin/BookingOrders";
import { CancelAppointmentDialog } from "@/components/admin/CancelAppointmentDialog";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { SubjectMessages } from "@/components/admin/notifications/SubjectMessages";
import { RescheduleDialog } from "@/components/admin/RescheduleDialog";
import type { AppointmentDraft } from "@/components/admin/NewAppointmentDialog";
import { hasDurations } from "@/lib/service-options";
import { resortTime24, resortTodayIso } from "convex/shared/time";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { TurnaroundDialog } from "@/components/admin/TurnaroundDialog";
import { sourceLabel } from "@/components/admin/labels";
import { formatMoney } from "@/shared/format";
import { cn } from "@/lib/utils";
import { staffLabel } from "@/components/admin/admin-bookings-shared";
import { Button, ButtonLink } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { Dialog as Modal, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetClose, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DeskSheetContent as SheetContent } from "./DeskSheetContent";
import { displayDate } from "./admin-bookings-shared";
import { LazyBookingSheet } from "./lazy-booking-sheet";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { Spinner } from "@/components/ui/spinner";
import { endTime, timeRange } from "@/lib/schedule-changes";
import {
  appointmentStatus,
  displayStatus,
  useNow,
  type AppointmentStatus,
} from "@/lib/staff-bookings";
import { errorText } from "@/shared/format/errors";
import { staffDate, staffDateTime } from "@/shared/format/dates";

type Staff = Doc<"staff">;
type Service = Doc<"services">;
type Appointment = Doc<"appointments"> & { contactHidden?: true };

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 flex-wrap items-start gap-x-3 py-3 text-sm">
      <dt className="w-24 shrink-0 pt-px text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd className="min-w-[min(10rem,100%)] flex-1 wrap-anywhere text-foreground">{children}</dd>
    </div>
  );
}

type StatusAction = "arrived" | "in_service" | "completed" | "no_show";

const NEXT_ACTIONS: Record<AppointmentStatus, StatusAction[]> = {
  booked: ["arrived", "in_service", "completed", "no_show"],
  arrived: ["in_service", "completed", "no_show"],
  in_service: ["completed"],
  completed: [],
  cancelled: [],
  no_show: [],
};

const ACTION_LABELS: Record<StatusAction, string> = {
  arrived: "Mark arrived",
  in_service: "Start service",
  completed: "Complete",
  no_show: "No-show",
};

const RECORDED: Record<StatusAction, string> = { arrived: "Marked arrived.", in_service: "Service started.", completed: "Completed.", no_show: "Marked no-show." };

const CANCELLABLE: AppointmentStatus[] = ["booked", "arrived"];

type Dialog = "choose" | "reschedule" | "turnaround" | "cancel" | "correct" | "attendee" | "addons" | null;

export function AppointmentSheet({
  appointment,
  appointments,
  services,
  staffById,
  serviceById,
  onBookAgain,
  onAddPerson,
  party,
  editsFirst = false,
  onClose,
}: {
  /** Opened to change the guest, service or note: it closes when that is saved or left. */
  editsFirst?: boolean;
  /** The other massages under this phone number that day. */
  party?: ReactNode;
  appointment: Appointment | null;
  /** What the calendar has loaded: the turnaround window draws the next booking from it. */
  appointments?: readonly Appointment[];
  /** Active services, for changing the service. */
  services: Service[];
  staffById: ReadonlyMap<string, Staff>;
  serviceById: ReadonlyMap<string, Service>;
  onBookAgain: (appointment: Appointment) => void;
  /** "Add another person, same time". Opens New appointment filled in; it books nothing by itself. */
  onAddPerson?: (draft: AppointmentDraft) => void;
  onClose: () => void;
}) {
  const t = useTranslations("Commerce.calendar");
  const access = useStaffAccess();
  const canLinkAttendee = access.capabilities.checkout && worksAtResort(access);
  const updateStatus = useMutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus);
  const takeBack = useMutation(api.services.commands.undoAppointmentStep.undoAppointmentStep);
  const toast = useToast();
  const originalReference = useQuery(api.services.admin.getAppointmentReference, appointment?.rebookedFromId ? { appointmentId: appointment.rebookedFromId } : "skip");
  const [feePending, setFeePending] = useState(false);
  const [pending, setPending] = useState<StatusAction | null>(null);
  const [editing, setEditing] = useState(editsFirst);
  const doneEditing = () => {
    setDraftDirty(false);
    if (editsFirst) onClose();
    else setEditing(false);
  };
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editorSaving, setEditorSaving] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  // Service details answers typed on the sheet are unsaved work too.
  const [intakeDirty, setIntakeDirty] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(draftDirty || intakeDirty);
  // The edit form replaces the service details, so typed answers ask first.
  const startEditing = () => void confirmDiscard().then((discard) => { if (discard) setEditing(true); });
  // Rebooking closes this sheet without asking again, so unsaved answers are asked about here.
  const bookAgain = (appointment: Appointment) => void confirmDiscard().then((discard) => { if (discard) onBookAgain(appointment); });
  const addPerson = (draft: AppointmentDraft) => void confirmDiscard().then((discard) => { if (discard) onAddPerson?.(draft); });
  const [stayOpen, setStayOpen] = useState(false);
  const stay = useQuery(api.bookings.admin.getForAdmin, useForReach(appointment?.bookingId && access.capabilities.bookings ? { bookingId: appointment.bookingId } : "skip"));
  const now = useNow();
  // Same read as the money block (one subscription): while a balance is due, Take payment is the
  // one filled button and the next step goes outline.
  const finance = useQuery(api.services.admin.getAppointmentFinancials, appointment ? { appointmentId: appointment._id } : "skip");
  const balanceDue = Boolean(
    appointment && finance && appointment.paymentStatus === "unpaid" && appointment.status !== "cancelled" && appointment.status !== "no_show" && finance.money.owed > 0,
  );
  const service = appointment ? serviceById.get(appointment.serviceId) : undefined;
  const staff = appointment ? staffById.get(appointment.staffId) : undefined;
  const serviceName = appointment?.serviceNameSnapshot ?? service?.name ?? "Service";
  const staffName = (id: string) => staffById.get(id)?.name ?? "Former staff member";
  const addOns = appointment?.addOns ?? [];
  const catalogue = useQuery(api.services.addOns.listAddOns, appointment ? {} : "skip");
  // Only a completed visit has taken supplies from stock.
  const suppliesUsed = useQuery(api.services.admin.appointmentSupplies, appointment?.status === "completed" ? { appointmentId: appointment._id } : "skip");
  // Undefined while the add-ons load, so Change add-ons doesn't call a booked one "no longer offered".
  const offered = catalogue === undefined ? undefined : service ? addOnsForService(catalogue, service).map((addOn) => ({ id: addOn._id, name: addOn.name, minutes: addOn.durationMin, price: addOn.price })) : [];
  const lock = appointment ? addOnsLock(appointment, service, now, finance?.openOrderNumber) : null;

  async function copyReference() {
    if (!appointment) return;
    const code = appointment.confirmationCode;
    try {
      await navigator.clipboard.writeText(code);
      setNotice(`Copied ${code}.`);
    } catch {
      setError("Could not copy the reference. Select it and copy it by hand.");
    }
  }

  async function run(action: StatusAction) {
    if (!appointment || pending !== null || feePending) return;
    setPending(action);
    setError("");
    try {
      const { _id: appointmentId } = appointment, revision = appointmentRevision(appointment);
      const result = await updateStatus({ appointmentId, status: action, expectedRevision: revision });
      if (result?.undo) toast.show(RECORDED[action], { label: "Undo", run: () => takeBack({ appointmentId, expectedRevision: revision + 1 }) });
      else toast.dismiss();
    } catch (err) {
      setError(errorText(err, "Could not update the appointment."));
    } finally {
      setPending(null);
    }
  }

  const actions = appointment
    ? NEXT_ACTIONS[appointment.status].filter((action) => action === "no_show"
        ? appointment.start <= now
        : !needsServiceDeposit(appointment))
    : [];
  // One next step on screen; the other moves and corrections are in ⋯.
  const next: StatusAction | "book_again" | null = appointment
    ? actions.find((action) => action !== "no_show") ?? (canBookAgain(appointment) ? "book_again" : null)
    : null;
  const status = appointment ? appointmentStatus(displayStatus(appointment)) : null;
  const turnaround = appointment ? turnaroundMinutes(appointment) : 0;
  const visitPage = access.customerSwitches?.visit === true;
  const statusLine = appointment && status ? (
    <SheetDescription className={cn("mt-2 flex flex-wrap items-center gap-2", visitPage && "order-last w-full")}><StatusBadge {...status} />
      {!editing && next ? (
        <Button variant={balanceDue ? "ghost" : "default"} onClick={() => (next === "book_again" ? bookAgain(appointment) : run(next))} disabled={feePending || pending !== null || (next === "book_again" && services.length === 0)}>
          {pending === next ? <Spinner className="text-current" /> : null}
          {next === "book_again" ? <><Repeat aria-hidden className="size-4" />Book again</> : ACTION_LABELS[next]}
        </Button>
      ) : null}
      {/* On the status line: a line of its own pushed the answers below the fold on a phone. */}
      <PageLink target={{ visit: visitKey({ kind: "appointment", appointmentId: appointment._id }) }}
        // With the visit page off, the guest's own page is the way to them, as in Chats.
        off={appointment.attendeeId && access.companyScope && canOpenCustomers(access) ? <ButtonLink href={customerPath(appointment.attendeeId)} variant="ghost">View customer</ButtonLink> : null}>
        {href => <ButtonLink href={href} variant="ghost">Open visit</ButtonLink>}
      </PageLink>
    </SheetDescription>
  ) : null;

  return (
    <Sheet
      open={Boolean(appointment)}
      onOpenChange={async (open) => {
        if (!open && !feePending && !editorSaving && await confirmDiscard()) {
          setError("");
          setEditing(false);
          setDialog(null);
          onClose();
        }
      }}
    >
      <SheetContent showCloseButton={false} onEscapeKeyDown={(e) => { if (feePending || editorSaving) e.preventDefault(); }} onPointerDownOutside={(e) => { if (feePending || editorSaving) e.preventDefault(); }} className="w-full max-w-full overflow-y-auto bg-background p-5 sm:max-w-[30rem]">
        {appointment && status ? (
          <div className="grid gap-5">
            {/*
              With the visit page on, the status line runs the full width, under the icons too, so its buttons
              stay on one line. With it off the header is as it always was.
            */}
            <header className={cn("flex flex-wrap items-start justify-between gap-x-3", !visitPage && "gap-y-3")}>
              <div className="min-w-[min(6.5rem,100%)] flex-1">
                <p className="mb-1 text-xs text-muted-foreground">Appointment</p>
                <SheetTitle className="text-balance font-serif text-2xl font-semibold"><span className="sr-only">Appointment · </span>{appointment.guestName || "Unnamed guest"}</SheetTitle>
                {visitPage ? null : statusLine}
              </div>
              {visitPage ? statusLine : null}
              <div className="flex flex-wrap items-center gap-0.5">
                <Button size="icon" variant="ghost" aria-label="Edit appointment" disabled={feePending || pending !== null || editing} onClick={startEditing}><Pencil aria-hidden className="size-4" /></Button>
                {!editing ? (
                  <MoreMenu
                    label="More appointment actions"
                    disabled={feePending || pending !== null}
                    items={[
                      ...actions.filter((action) => action !== next).map((action) => ({ label: ACTION_LABELS[action], onSelect: () => void run(action) })),
                      // Date or time, turnaround, status and details: one item, then a choice.
                      { label: "Fix time, turnaround or status…", onSelect: () => setDialog("choose") },
                      { label: "Book again", onSelect: () => bookAgain(appointment), hidden: !canBookAgain(appointment) || next === "book_again", disabled: services.length === 0 },
                      { label: "Verify attendee…", onSelect: () => setDialog("attendee"), hidden: !canLinkAttendee, disabled: Boolean(appointment.coverage || appointment.restoredCoverageAt !== undefined) },
                      { label: "Copy reference", onSelect: () => void copyReference() },
                      { label: "Cancel appointment", onSelect: () => setDialog("cancel"), destructive: true, hidden: !CANCELLABLE.includes(appointment.status) },
                    ]}
                  />
                ) : null}
                <SheetClose asChild><Button size="icon" variant="ghost" aria-label="Close" disabled={feePending || editorSaving}><X aria-hidden className="size-4" /></Button></SheetClose>
              </div>
            </header>
            {editing ? null : party}
            {editing ? (
              <AppointmentEditForm
                key={appointment._id}
                appointment={appointment}
                service={service}
                services={services}
                serviceLock={termsLock(appointment, "service", now, finance?.openOrderNumber)}
                onDone={doneEditing}
                onCancel={async () => { if (await confirmDiscard()) doneEditing(); }}
                onDirtyChange={setDraftDirty}
                onBusyChange={setEditorSaving}
              />
            ) : (
              <>
                <AppointmentMoneyBlock appointment={appointment} disabled={feePending || pending !== null} />
                {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
                {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
                <ToastLine {...toast} />
                {canBookAgain(appointment) && services.length === 0 ? <p className="text-sm text-muted-foreground">Add an active service before booking again.</p> : null}
                <dl className="divide-y divide-border border-t border-border">
                  <Detail label="Service">
                    {appointment.serviceNameSnapshot ?? service?.name ?? "—"}
                    {addOns.length ? ` · ${serviceMinutes(appointment)} min · ${formatMoney(appointment.price, appointment.currency)}` : ""}
                  </Detail>
                  {addOns.length || (offered?.length && !lock) ? (
                    <Detail label="Add-ons">
                      <span className="flex flex-wrap items-start justify-between gap-2">
                        <span className="min-w-[min(5rem,100%)] flex-1">
                          {addOns.length ? addOns.map((addOn) => <span key={addOn.addOnId} className="block">{addOnLine(addOn, appointment.currency)}</span>) : "None"}
                          {addOns.length && appointment.paymentStatus !== "unpaid" && !appointment.rangeOffer && appointment.addOnsBilled === undefined && appointment.addOnsPaid === undefined ? <span className="block text-xs text-muted-foreground">Not charged: this visit was paid before add-ons were.</span> : null}
                          {lock && addOns.length ? <span className="block text-xs text-muted-foreground">{lock}</span> : null}
                        </span>
                        {!lock ? (
                          <Button size="sm" variant="ghost" className="-my-2 shrink-0" disabled={feePending || pending !== null} onClick={() => setDialog("addons")}>
                            Change add-ons
                          </Button>
                        ) : null}
                      </span>
                    </Detail>
                  ) : null}
                  <Detail label="Staff">
                    {staff ? (
                      <span className="flex flex-wrap items-center gap-x-2">
                        <StaffAvatar staff={staff} className="size-6" />
                        {appointment.staffNameSnapshot ?? staff.name} <span className="text-muted-foreground">· {staff.role}</span>
                      </span>
                    ) : (
                      appointment.staffNameSnapshot ?? "—"
                    )}
                  </Detail>
                  <Detail label="When">
                    {/* On a phone the time keeps the whole line and Reschedule goes below it. */}
                    <span className="flex flex-col items-start gap-1 sm:flex-row sm:justify-between sm:gap-2">
                      <span className="min-w-0">
                        {staffDate(appointment.start, { weekday: true })}, {timeRange(appointment.start, appointment.end)}
                        {addOns.length ? ` (${serviceMinutes(appointment) + appointmentAddOnsMinutes(appointment)} min)` : ""}
                        <span className="block text-muted-foreground">
                          {turnaround ? `Room ready ${endTime(appointment.start, appointment.blockedUntil)}` : "No turnaround"}
                        </span>
                      </span>
                      {/* Moving an upcoming booking is everyday work, so it sits on the time itself; corrections stay in ⋯. */}
                      {canReschedule(appointment, now) ? (
                        <Button size="sm" variant="ghost" className="-mb-2 -ms-3 shrink-0 sm:-my-2 sm:ms-0" disabled={feePending || pending !== null} onClick={() => setDialog("reschedule")}>
                          <CalendarClock aria-hidden className="size-4" />
                          {t("reschedule")}
                        </Button>
                      ) : null}
                    </span>
                  </Detail>
                  {onAddPerson && appointment.status === "booked" && appointment.start > now && !appointment.contactHidden && service ? (
                    <AddAnotherPerson appointment={appointment} service={service} onAdd={() => addPerson({
                      date: resortTodayIso(appointment.start), start: appointment.start,
                      another: {
                        serviceId: appointment.serviceId, ...(hasDurations(service) ? { durationMin: serviceMinutes(appointment) } : {}),
                        guestPhone: appointment.guestPhone, guestEmail: appointment.guestEmail, guestLocale: appointment.guestLocale,
                      },
                      ...(appointment.bookingId && stay ? { stay: { bookingId: appointment.bookingId, guestName: stay.guestName, guestPhone: appointment.guestPhone, guestEmail: appointment.guestEmail, guestLocale: appointment.guestLocale, villaName: stay.propertyName } } : {}),
                    })} />
                  ) : null}
                  {addOns.length ? <Detail label="Total">{formatMoney(visitCost(appointment), appointment.currency)}</Detail> : null}
                  {payPlanToShow(appointment) ? <Detail label={PAY_PLAN_TITLE}>{payPlanToShow(appointment)}</Detail> : null}
                  {suppliesUsed?.length ? (
                    <Detail label="Supplies used"><SuppliesUsedList lines={suppliesUsed} /></Detail>
                  ) : null}
                  {appointment.cancelledAt ? (
                    <Detail label="Cancelled">
                      {staffDateTime(appointment.cancelledAt)}
                      {appointment.cancelledBy ? ` · ${appointment.cancelledBy === "guest" ? "Guest, in chat" : staffLabel(appointment.cancelledBy)}` : ""}
                      {appointment.cancellationReason ? (
                        <span className="block text-muted-foreground">{appointment.cancellationReason}</span>
                      ) : null}
                    </Detail>
                  ) : null}
                  {appointment.contactHidden ? <Detail label="Contact"><span className="text-muted-foreground">{CONTACT_NOT_SHOWN}</span></Detail> : null}
                  {appointment.guestPhone ? <Detail label="Phone"><a className="-my-3 inline-flex min-h-11 max-w-full items-center rounded underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring" href={`tel:${appointment.guestPhone}`}>{appointment.guestPhone}</a></Detail> : null}
                  {appointment.guestEmail ? <Detail label="Email"><a className="-my-3 inline-flex min-h-11 max-w-full items-center rounded underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring" href={`mailto:${appointment.guestEmail}`}>{appointment.guestEmail}</a></Detail> : null}
                  {appointment.notes ? <Detail label="Notes"><span className="whitespace-pre-wrap">{appointment.notes}</span></Detail> : null}
                  {appointment.bookingId && access.capabilities.bookings ? <Detail label="Villa stay"><Button variant="link" className="-my-3 h-auto min-h-11 pointer-coarse:min-h-11 w-full max-w-full justify-between whitespace-normal px-0 text-left font-normal text-foreground" disabled={!stay} onPointerEnter={LazyBookingSheet.preload} onFocus={LazyBookingSheet.preload} onTouchStart={LazyBookingSheet.preload} onClick={() => setStayOpen(true)}><span className="sr-only">Open stay · </span><span className="grid min-w-0"><span className="truncate">{stay ? stay.propertyName : "Loading stay…"}</span>{stay ? <span className="text-sm text-muted-foreground"><span className="sr-only"> · </span>until {displayDate(stay.checkOut)}</span> : null}</span><ChevronRight aria-hidden className="size-4 shrink-0" /></Button></Detail> : null}
                  {appointment.rebookedFromId ? <Detail label="Booked again">{originalReference === undefined ? "Loading original reference…" : originalReference ? `From ${originalReference}` : "Original appointment unavailable"}</Detail> : null}
                  <Detail label="Source">
                    {sourceLabel(appointment.source)}
                  </Detail>
                  <WhatsappYesRow record={{ appointmentId: appointment._id }} />
                </dl>
                <InlineErrorBoundary resetKey={appointment._id} message="Couldn't load the messages."><SubjectMessages subjectType="appointment" subjectId={appointment._id} /></InlineErrorBoundary>
                {appointment.intakeRevision ? <AppointmentIntakeDetails appointmentId={appointment._id} editable={appointment.status === "booked" || appointment.status === "arrived"} onDirtyChange={setIntakeDirty} /> : null}
                {appointment.status === "no_show" || appointment.status === "cancelled" ? (
                  <div className="border-t border-border pt-4"><AppointmentFeeAction key={`fee:${appointment._id}`} appointment={appointment} onPendingChange={setFeePending} /></div>
                ) : null}
                <div className="grid gap-1 border-t border-border pt-2">
                <BookingOrders
                  source={{ appointmentId: appointment._id }}
                  currency={appointment.currency}
                  closed={appointment.status === "cancelled" || appointment.status === "no_show" || appointment.paymentStatus === "refunded"}
                  history
                />
                <AppointmentFinancials key={appointment._id} appointment={appointment} />
                <AppointmentHistory
                  appointmentId={appointment._id}
                  staffName={staffName}
                  serviceName={(id) => serviceById.get(id)?.name ?? "Former service"}
                /></div>
              </>
            )}
          </div>
        ) : null}
        {appointment && dialog === "choose" ? (
          <CorrectChoiceDialog
            canCorrectTime={canCorrectAppointmentTime(appointment, now)}
            canEditTurnaround={canEditTurnaround(appointment)}
            onClose={() => setDialog(null)}
            onPick={(choice) => {
              if (choice === "details") {
                setDialog(null);
                startEditing();
              } else setDialog(choice);
            }}
          />
        ) : null}
        {appointment && dialog === "attendee" ? <AppointmentAttendeeDialog key={appointment._id} appointment={appointment} onClose={() => setDialog(null)} /> : null}
        {appointment && dialog === "addons" ? (
          <ChangeAddOnsDialog
            key={appointment._id}
            appointment={appointment}
            offered={offered}
            staffName={staffName(appointment.staffId)}
            onClose={() => setDialog(null)}
          />
        ) : null}
        {appointment && dialog === "correct" ? <AppointmentCorrectionDialog appointment={appointment} onClose={() => setDialog(null)} /> : null}
        {appointment && dialog === "reschedule" ? (
          <RescheduleDialog appointment={appointment} serviceName={serviceName} staffById={staffById} onClose={() => setDialog(null)} />
        ) : null}
        {appointment && dialog === "turnaround" ? (
          <TurnaroundDialog appointment={appointment} appointments={appointments} serviceDefaultMin={service?.bufferMin} onClose={() => setDialog(null)} />
        ) : null}
        {appointment && dialog === "cancel" ? (
          <CancelAppointmentDialog
            appointment={appointment}
            serviceName={serviceName}
            staffName={staffName(appointment.staffId)}
            onClose={() => setDialog(null)}
          />
        ) : null}
        {stayOpen && appointment?.bookingId ? <LazyBookingSheet bookingId={appointment.bookingId} properties={[]} onClose={() => setStayOpen(false)} /> : null}
      </SheetContent>
    </Sheet>
  );
}

type Correction = "reschedule" | "turnaround" | "correct" | "details";

/** "Correct…": which part of the record was wrong. Each choice opens its own form. */
function CorrectChoiceDialog({
  canCorrectTime,
  canEditTurnaround,
  onPick,
  onClose,
}: {
  canCorrectTime: boolean;
  canEditTurnaround: boolean;
  onPick: (choice: Correction) => void;
  onClose: () => void;
}) {
  const choices: { value: Correction; label: string; hidden?: boolean }[] = [
    { value: "reschedule", label: "Date or time", hidden: !canCorrectTime },
    { value: "turnaround", label: "Turnaround", hidden: !canEditTurnaround },
    { value: "correct", label: "Status" },
    { value: "details", label: "Guest, service or notes" },
  ];
  return (
    <Modal open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="pe-8">Correct</DialogTitle>
          <DialogDescription className="sr-only">Choose what to correct</DialogDescription>
        </DialogHeader>
        <div className="divide-y divide-border">
          {choices.filter((choice) => !choice.hidden).map((choice) => (
            <Button key={choice.value} variant="ghost" className="min-h-12 w-full justify-between rounded-none px-0 font-medium" onClick={() => onPick(choice.value)}>
              {choice.label}<ChevronRight aria-hidden className="size-4 text-muted-foreground" />
            </Button>
          ))}
        </div>
      </DialogContent>
    </Modal>
  );
}

/** Shown while the booking is still to come; greyed with its reason when no other therapist is free at that time. */
function AddAnotherPerson({ appointment, service, onAdd }: { appointment: Appointment; service: Doc<"services">; onAdd: () => void }) {
  const slots = useQuery(api.services.admin.findOpenSlots, {
    serviceId: appointment.serviceId, date: resortTodayIso(appointment.start),
    ...(hasDurations(service) ? { durationMin: serviceMinutes(appointment) } : {}),
  });
  const free = slots?.some((slot) => slot.start === appointment.start);
  return (
    <div className="grid justify-items-start gap-1 py-2">
      <Button variant="ghost" className="-ms-4 h-auto min-h-11 max-w-[calc(100%+1rem)] shrink text-start whitespace-normal" disabled={!free} onClick={onAdd}>
        <UserPlus aria-hidden className="size-4" />Add another person · {resortTime24(appointment.start)}
      </Button>
      {free === false ? <p className="text-xs text-muted-foreground">Nobody else is free at that time.</p> : null}
    </div>
  );
}
