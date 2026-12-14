import { needsServiceDeposit, serviceCheckoutExpiresAt } from "convex/shared/serviceRange";
import { addOnsForService, appointmentAddOnsMinutes, appointmentAddOnsTotal, appointmentTotalPrice, hasRangedPrice } from "convex/shared/serviceAddOns";
import { AddOnChecklist, addOnLine, type AddOnChoice } from "@/components/admin/AddOnChecklist";
import { AppointmentAttendeeDialog } from "@/components/admin/AppointmentAttendeeDialog";
import { canOpenResortDesk } from "./admin-access";
import { useStaffAccess } from "./staff-access";
import { AppointmentIntakeDetails } from "@/components/admin/AppointmentIntakeDetails";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import {
  appointmentRevision,
  bookingWindow,
  canBookAgain,
  canEditTurnaround,
  canCorrectAppointmentTime,
  canReschedule,
  serviceMinutes,
  turnaroundMinutes,
} from "convex/shared/appointmentWindow";
import { CalendarClock, ChevronRight, Pencil, Repeat, X } from "lucide-react";
import { useTranslations } from "use-intl";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AppointmentCorrectionDialog } from "@/components/admin/AppointmentCorrectionDialog";
import { AppointmentFeeAction } from "@/components/admin/AppointmentFeeAction";
import { AppointmentFinancials, AppointmentMoneyBlock } from "@/components/admin/AppointmentFinancials";
import { AppointmentHistory } from "@/components/admin/AppointmentHistory";
import { BookingOrders } from "@/components/admin/BookingOrders";
import { CancelAppointmentDialog } from "@/components/admin/CancelAppointmentDialog";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { RescheduleDialog } from "@/components/admin/RescheduleDialog";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { TurnaroundDialog } from "@/components/admin/TurnaroundDialog";
import { sourceLabel } from "@/components/admin/labels";
import { formatMoney } from "@/shared/format";
import { serviceSummary } from "@/components/admin/ServicePhoto";
import { DurationChoice } from "@/components/services/DurationChoice";
import { hasDurations, serviceOption, serviceOptions } from "@/lib/service-options";
import { staffLabel } from "@/components/admin/admin-bookings-shared";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog as Modal, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetClose, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DeskSheetContent as SheetContent } from "./DeskSheetContent";
import { displayDate } from "./admin-bookings-shared";
import { BookingSheet } from "./BookingSheet";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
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
type Appointment = Doc<"appointments">;

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-h-12 grid-cols-[96px_minmax(0,1fr)] items-start gap-3 py-3 text-sm">
      <dt className="pt-px text-[13px] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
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

const CANCELLABLE: AppointmentStatus[] = ["booked", "arrived"];

type Dialog = "choose" | "reschedule" | "turnaround" | "cancel" | "correct" | "attendee" | "addons" | null;

/** Why the add-ons can't change now (the same rule as changing the service), or null. */
function addOnsLock(appointment: Appointment, service: Service | undefined, now: number): string | null {
  if (appointment.status !== "booked" && appointment.status !== "arrived") return "Add-ons can only change while the appointment is booked or arrived.";
  if (appointment.paymentStatus !== "unpaid" || appointment.amountPaid > 0) return "Already paid, so the add-ons can't change.";
  if (appointment.rangeOffer || appointment.rangeReview || (service && hasRangedPrice(service))) return "This service has a price range, so it can't take add-ons.";
  if (serviceCheckoutExpiresAt(appointment) > now) return "Checkout is in progress, so the add-ons can't change.";
  return null;
}

export function AppointmentSheet({
  appointment,
  services,
  staffById,
  serviceById,
  onBookAgain,
  onClose,
}: {
  appointment: Appointment | null;
  /** Active services, for changing the service. */
  services: Service[];
  staffById: ReadonlyMap<string, Staff>;
  serviceById: ReadonlyMap<string, Service>;
  onBookAgain: (appointment: Appointment) => void;
  onClose: () => void;
}) {
  const t = useTranslations("Commerce.calendar");
  const access = useStaffAccess();
  const canLinkAttendee = access.capabilities.checkout && canOpenResortDesk(access, "bookings");
  const updateStatus = useMutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus);
  const originalReference = useQuery(api.services.admin.getAppointmentReference, appointment?.rebookedFromId ? { appointmentId: appointment.rebookedFromId } : "skip");
  const [feePending, setFeePending] = useState(false);
  const [pending, setPending] = useState<StatusAction | null>(null);
  const [editing, setEditing] = useState(false);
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
  const [stayOpen, setStayOpen] = useState(false);
  const stay = useQuery(api.bookings.admin.getForAdmin, appointment?.bookingId ? { bookingId: appointment.bookingId } : "skip");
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
  const offered = service && catalogue ? addOnsForService(catalogue, service) : [];
  const lock = appointment ? addOnsLock(appointment, service, now) : null;

  async function copyReference() {
    if (!appointment) return;
    const code = appointment.confirmationCode;
    try {
      await navigator.clipboard.writeText(code);
      setNotice(`Copied ${code}.`);
    } catch {
      setError("Could not copy the reference.");
    }
  }

  async function run(action: StatusAction) {
    if (!appointment || pending !== null || feePending) return;
    setPending(action);
    setError("");
    try {
      await updateStatus({ appointmentId: appointment._id, status: action, expectedRevision: appointmentRevision(appointment) });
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
            <header className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="mb-1 text-xs text-muted-foreground">Appointment</p>
                <SheetTitle className="text-balance font-serif text-2xl font-semibold"><span className="sr-only">Appointment · </span>{appointment.guestName || "Unnamed guest"}</SheetTitle>
                <SheetDescription className="mt-2 flex flex-wrap items-center gap-2"><StatusBadge {...status} />
                  {!editing && next ? (
                    <Button variant={balanceDue ? "outline" : "default"} onClick={() => (next === "book_again" ? bookAgain(appointment) : run(next))} disabled={feePending || pending !== null || (next === "book_again" && services.length === 0)}>
                      {pending === next ? <Spinner className="text-current" /> : null}
                      {next === "book_again" ? <><Repeat aria-hidden className="size-4" />Book again</> : ACTION_LABELS[next]}
                    </Button>
                  ) : null}
                </SheetDescription>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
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
            {editing ? (
              <AppointmentEditForm
                key={appointment._id}
                appointment={appointment}
                service={service}
                services={services}
                onDone={() => { setDraftDirty(false); setEditing(false); }}
                onCancel={async () => { if (await confirmDiscard()) { setDraftDirty(false); setEditing(false); } }}
                onDirtyChange={setDraftDirty}
                onBusyChange={setEditorSaving}
              />
            ) : (
              <>
                <AppointmentMoneyBlock appointment={appointment} disabled={feePending || pending !== null} />
                {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
                {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
                {canBookAgain(appointment) && services.length === 0 ? <p className="text-sm text-muted-foreground">Add an active service before booking again.</p> : null}
                <Card className="p-4 shadow-none"><dl className="divide-y divide-border">
                  <Detail label="Service">
                    {appointment.serviceNameSnapshot ?? service?.name ?? "—"}
                    {addOns.length ? ` · ${serviceMinutes(appointment)} min · ${formatMoney(appointment.price, appointment.currency)}` : ""}
                  </Detail>
                  {addOns.length || (offered.length && !lock) ? (
                    <Detail label="Add-ons">
                      <span className="flex items-start justify-between gap-2">
                        <span className="min-w-0">
                          {addOns.length ? addOns.map((addOn) => <span key={addOn.addOnId} className="block">{addOnLine(addOn, appointment.currency)}</span>) : "None"}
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
                      <span className="flex items-center gap-2">
                        <StaffAvatar staff={staff} className="size-6" />
                        {appointment.staffNameSnapshot ?? staff.name} <span className="text-muted-foreground">· {staff.role}</span>
                      </span>
                    ) : (
                      appointment.staffNameSnapshot ?? "—"
                    )}
                  </Detail>
                  <Detail label="When">
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        {staffDate(appointment.start, { weekday: true })}, {timeRange(appointment.start, appointment.end)}
                        {addOns.length ? ` (${serviceMinutes(appointment) + appointmentAddOnsMinutes(appointment)} min)` : ""}
                        <span className="block text-muted-foreground">
                          {turnaround ? `Room ready ${endTime(appointment.start, appointment.blockedUntil)}` : "No turnaround"}
                        </span>
                      </span>
                      {/* Moving an upcoming booking is everyday work, so it sits on the time itself; corrections stay in ⋯. */}
                      {canReschedule(appointment, now) ? (
                        <Button size="sm" variant="ghost" className="-my-2 shrink-0" disabled={feePending || pending !== null} onClick={() => setDialog("reschedule")}>
                          <CalendarClock aria-hidden className="size-4" />
                          {t("reschedule")}
                        </Button>
                      ) : null}
                    </span>
                  </Detail>
                  {addOns.length ? <Detail label="Total">{formatMoney(appointmentTotalPrice(appointment), appointment.currency)}</Detail> : null}
                  {appointment.cancelledAt ? (
                    <Detail label="Cancelled">
                      {staffDateTime(appointment.cancelledAt)}
                      {appointment.cancelledBy ? ` · ${appointment.cancelledBy === "guest" ? "Guest, in chat" : staffLabel(appointment.cancelledBy)}` : ""}
                      {appointment.cancellationReason ? (
                        <span className="block text-muted-foreground">{appointment.cancellationReason}</span>
                      ) : null}
                    </Detail>
                  ) : null}
                  {appointment.guestPhone ? <Detail label="Phone"><a className="-my-3 inline-flex min-h-11 items-center rounded underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring" href={`tel:${appointment.guestPhone}`}>{appointment.guestPhone}</a></Detail> : null}
                  {appointment.guestEmail ? <Detail label="Email"><a className="-my-3 inline-flex min-h-11 items-center rounded underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring" href={`mailto:${appointment.guestEmail}`}>{appointment.guestEmail}</a></Detail> : null}
                  {appointment.notes ? <Detail label="Notes"><span className="whitespace-pre-wrap">{appointment.notes}</span></Detail> : null}
                  {appointment.bookingId ? <Detail label="Villa stay"><Button variant="link" className="-my-3 h-auto min-h-11 pointer-coarse:min-h-11 w-full max-w-full justify-between whitespace-normal px-0 text-left font-normal text-foreground" disabled={!stay} onClick={() => setStayOpen(true)}><span className="sr-only">Open stay · </span><span className="grid min-w-0"><span className="truncate">{stay ? stay.propertyName : "Loading stay…"}</span>{stay ? <span className="text-sm text-muted-foreground"><span className="sr-only"> · </span>until {displayDate(stay.checkOut)}</span> : null}</span><ChevronRight aria-hidden className="size-4 shrink-0" /></Button></Detail> : null}
                  {appointment.rebookedFromId ? <Detail label="Booked again">{originalReference === undefined ? "Loading original reference…" : originalReference ? `From ${originalReference}` : "Original appointment unavailable"}</Detail> : null}
                  <Detail label="Source">
                    {sourceLabel(appointment.source)}
                  </Detail>
                </dl></Card>
                {appointment.intakeRevision ? <AppointmentIntakeDetails appointmentId={appointment._id} editable={appointment.status === "booked" || appointment.status === "arrived"} onDirtyChange={setIntakeDirty} /> : null}
                {appointment.status === "no_show" || appointment.status === "cancelled" ? (
                  <Card className="p-4 shadow-none"><AppointmentFeeAction key={`fee:${appointment._id}`} appointment={appointment} onPendingChange={setFeePending} /></Card>
                ) : null}
                <Card className="grid gap-4 p-4 shadow-none">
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
                /></Card>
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
            offered={offered.map((addOn) => ({ id: addOn._id, name: addOn.name, minutes: addOn.durationMin, price: addOn.price }))}
            staffName={staffName(appointment.staffId)}
            onClose={() => setDialog(null)}
          />
        ) : null}
        {appointment && dialog === "correct" ? <AppointmentCorrectionDialog appointment={appointment} onClose={() => setDialog(null)} /> : null}
        {appointment && dialog === "reschedule" ? (
          <RescheduleDialog appointment={appointment} serviceName={serviceName} staffById={staffById} onClose={() => setDialog(null)} />
        ) : null}
        {appointment && dialog === "turnaround" ? (
          <TurnaroundDialog appointment={appointment} serviceDefaultMin={service?.bufferMin} onClose={() => setDialog(null)} />
        ) : null}
        {appointment && dialog === "cancel" ? (
          <CancelAppointmentDialog
            appointment={appointment}
            serviceName={serviceName}
            staffName={staffName(appointment.staffId)}
            onClose={() => setDialog(null)}
          />
        ) : null}
        {stayOpen && appointment?.bookingId ? <BookingSheet bookingId={appointment.bookingId} properties={[]} onClose={() => setStayOpen(false)} /> : null}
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
        <div className="grid gap-2">
          {choices.filter((choice) => !choice.hidden).map((choice) => (
            <Button key={choice.value} variant="outline" className="min-h-11 justify-start" onClick={() => onPick(choice.value)}>
              {choice.label}
            </Button>
          ))}
        </div>
      </DialogContent>
    </Modal>
  );
}

/**
 * Guest details and notes can always be edited; the service only while booked or arrived and unpaid.
 * Everything is checked and saved in one write, so a bad email can't leave a half-saved service change.
 */
function AppointmentEditForm({
  appointment,
  service,
  services,
  onDone,
  onCancel,
  onDirtyChange,
  onBusyChange,
}: {
  appointment: Appointment;
  service?: Service;
  services: Service[];
  onDone: () => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const updateDetails = useMutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails);
  const intake = useQuery(api.services.intake.appointmentDetails, appointment.intakeRevision ? { appointmentId: appointment._id } : "skip");
  const [original] = useState(appointment);
  const contactRequired = original.source !== "admin" || Boolean(original.chatSessionId);
  const revision = appointmentRevision(original);
  const confirm = useConfirm();
  const [serviceId, setServiceId] = useState<Id<"services">>(appointment.serviceId);
  const originalDuration = serviceMinutes(original);
  const [durationMin, setDurationMin] = useState(originalDuration);
  const [detailsDirty, setDetailsDirty] = useState(false);
  const serviceChanged = serviceId !== original.serviceId || durationMin !== originalDuration;
  const dirty = detailsDirty || serviceChanged;
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);
  const [saving, setSaving] = useState(false);
  useEffect(() => { onBusyChange(saving); return () => onBusyChange(false); }, [saving, onBusyChange]);
  const [error, setError] = useState("");
  const canChangeService =
    (appointment.status === "booked" || appointment.status === "arrived")
    && appointment.paymentStatus === "unpaid"
    && (appointment.amountPaid ?? 0) === 0
    && !appointment.rangeReview;
  // Services this staff member performs, plus the current one so the select shows it.
  const options = intake ? [] : services.filter((s) => s.staffIds.includes(appointment.staffId) && s._id !== appointment.serviceId);
  if (service) options.unshift(service);
  const selected = options.find((s) => s._id === serviceId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    if (saving) return;
    const chosen = options.find((s) => s._id === serviceId);
    const option = chosen && serviceOption(chosen, durationMin);
    setSaving(true);
    setError("");
    try {
      if (serviceChanged) {
        if (!chosen || !option) throw new Error("This service is no longer available. Choose another service.");
        const { end, blockedUntil } = bookingWindow(original.start, option.durationMin + appointmentAddOnsMinutes(original), chosen.bufferMin);
        if (!(await confirm({
          title: "Confirm service change?",
          description: <>From: {service?.name ?? "Service"}{service && hasDurations(service) ? ` · ${originalDuration} min` : ""} · {timeRange(original.start, original.end)} · {turnaroundMinutes(original)} min turnaround · available again {endTime(original.start, original.blockedUntil)} · {formatMoney(original.price, original.currency)}.<br />To: {chosen.name}{hasDurations(chosen) ? ` · ${option.durationMin} min` : ""} · {timeRange(original.start, end)} · {chosen.bufferMin} min turnaround · available again {endTime(original.start, blockedUntil)} · {formatMoney(option.price, chosen.currency)}. Staff and start time stay the same. Guest is not notified automatically.</>,
          confirmLabel: "Change service",
          cancelLabel: "Keep editing",
        }))) return;
      }
      await updateDetails({
        appointmentId: appointment._id,
        expectedRevision: revision,
        guestName: text("guestName"),
        guestPhone: text("guestPhone"),
        guestEmail: text("guestEmail"),
        notes: text("notes"),
        ...(serviceChanged && chosen && option ? {
          serviceId,
          durationMin: option.durationMin,
          expectedService: {
            durationMin: option.durationMin,
            bufferMin: chosen.bufferMin,
            price: option.price,
            currency: chosen.currency,
            ...(option.rangedPrice ? { rangedPrice: option.rangedPrice } : {}),
          },
        } : {}),
      });
      onDone();
    } catch (err) {
      setError(errorText(err, "Could not save."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} onChange={event => {
      const form = new FormData(event.currentTarget);
      setDetailsDirty((["guestName", "guestPhone", "guestEmail", "notes"] as const).some(key => String(form.get(key) ?? "") !== String(original[key] ?? "")));
    }} className="grid gap-4">
      <fieldset disabled={saving} className="grid gap-4">
        <div className="grid gap-2">
          <Label>Service</Label>
          <Select
            value={serviceId}
            onValueChange={(value) => {
              const next = options.find((s) => s._id === value);
              setServiceId(value as Id<"services">);
              // Back to the booked service keeps the booked length; another starts on its default.
              setDurationMin(value === original.serviceId ? originalDuration : next?.durationMin ?? originalDuration);
            }}
            disabled={!canChangeService || Boolean(intake)}
          >
            <SelectTrigger className="rounded-lg" aria-label="Service">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((s) => (
                <SelectItem key={s._id} value={s._id}>
                  {s.name} · {serviceSummary(s)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selected && hasDurations(selected) ? (
            <DurationChoice
              legend="Duration"
              options={serviceOptions(selected)}
              value={durationMin}
              onChange={setDurationMin}
              formatPrice={(amount) => formatMoney(amount, selected.currency)}
              disabled={!canChangeService}
            />
          ) : null}
          <p className="text-xs text-muted-foreground">
            {intake && canChangeService
              ? "To choose a different service, cancel this appointment and book again with its own service details."
              : canChangeService
              ? "Same staff member and start time. The length, turnaround and price follow the new service."
              : "The service can only change while the appointment is booked or arrived and unpaid."}
          </p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="ap-name">Guest name{contactRequired ? "" : " (optional)"}</Label>
          <Input id="ap-name" name="guestName" required={contactRequired} aria-describedby={contactRequired ? undefined : "ap-guest-hint"} defaultValue={appointment.guestName} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="ap-phone">Phone{contactRequired ? "" : " (optional)"}</Label>
            <Input id="ap-phone" name="guestPhone" type="tel" required={contactRequired} aria-describedby={contactRequired ? undefined : "ap-guest-hint"} defaultValue={appointment.guestPhone} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="ap-email">Email (optional)</Label>
            <Input id="ap-email" name="guestEmail" type="email" aria-describedby={contactRequired ? undefined : "ap-guest-hint"} defaultValue={appointment.guestEmail} />
          </div>
        </div>
        {!contactRequired ? <p id="ap-guest-hint" className="text-sm text-muted-foreground">Guest details can be added later.</p> : null}
        <div className="grid gap-2">
          <Label htmlFor="ap-notes">Notes (optional)</Label>
          <Textarea
            id="ap-notes"
            name="notes"
            maxLength={2000}
            defaultValue={appointment.notes}
            placeholder="Allergies, pressure preference, room number…"
          />
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>
            Discard changes
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? <Spinner className="text-current" /> : null}
            Save
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

/**
 * Tick the add-ons for a booked appointment. Booked ones keep their price as sold, archived ones too;
 * adding minutes first checks the therapist is free for them (the server re-checks on save).
 */
function ChangeAddOnsDialog({ appointment, offered, staffName, onClose }: {
  appointment: Appointment;
  offered: AddOnChoice[];
  staffName: string;
  onClose: () => void;
}) {
  const updateDetails = useMutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails);
  const [original] = useState(appointment);
  const booked = original.addOns ?? [];
  // Booked add-ons as sold first, then the others this service offers.
  const choices: AddOnChoice[] = [
    ...booked.map((addOn) => ({ id: addOn.addOnId, name: addOn.name, minutes: addOn.minutes, price: addOn.price,
      note: offered.some((choice) => choice.id === addOn.addOnId) ? undefined : "No longer offered · kept as sold" })),
    ...offered.filter((choice) => !booked.some((addOn) => addOn.addOnId === choice.id)),
  ];
  const [ids, setIds] = useState(booked.map((addOn) => addOn.addOnId));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const picked = choices.filter((choice) => ids.includes(choice.id)).map((choice) => ({ minutes: choice.minutes, price: choice.price }));
  const serviceMin = serviceMinutes(original);
  const end = bookingWindow(original.start, serviceMin + appointmentAddOnsMinutes({ addOns: picked }), turnaroundMinutes(original)).end;
  const changed = [...ids].sort().join() !== booked.map((addOn) => addOn.addOnId).sort().join();

  async function save() {
    setSaving(true);
    setError("");
    try {
      await updateDetails({
        appointmentId: original._id,
        expectedRevision: appointmentRevision(original),
        guestName: original.guestName,
        guestPhone: original.guestPhone,
        guestEmail: original.guestEmail ?? "",
        notes: original.notes ?? "",
        addOnIds: ids,
      });
      onClose();
    } catch (err) {
      setError(errorText(err, "Could not change the add-ons."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open onOpenChange={(open) => (open || saving ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle className="pe-8">Change add-ons</DialogTitle>
          <DialogDescription>Adding one first checks that {staffName} is free for the extra minutes.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {choices.length ? (
            <AddOnChecklist choices={choices} value={ids} currency={original.currency} onChange={setIds} disabled={saving} />
          ) : <p className="text-sm text-muted-foreground">This service has no add-ons.</p>}
          <p aria-live="polite" className="text-sm">
            {timeRange(original.start, end)} ({serviceMin + appointmentAddOnsMinutes({ addOns: picked })} min), then {turnaroundMinutes(original)} min turnaround
            <span className="block font-medium">Total {formatMoney(original.price + appointmentAddOnsTotal({ addOns: picked }), original.currency)}</span>
          </p>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Keep as is</Button>
            <Button type="button" disabled={saving || !changed} onClick={() => void save()}>
              {saving ? <Spinner className="text-current" /> : null}
              Save add-ons
            </Button>
          </div>
        </div>
      </DialogContent>
    </Modal>
  );
}
