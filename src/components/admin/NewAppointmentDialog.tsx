import { useForReach } from "@/components/admin/customers/use-for-today";
import { GuestLanguageField, useNewGuestLanguage } from "@/components/admin/GuestLanguageField";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { AppointmentIntakeFields } from "@/components/admin/AppointmentIntakeFields";
import { applicableIntakeFields, validateIntakeAnswers, type IntakeAnswers } from "convex/shared/intakeRules";
import { staffDateTime, staffDate } from "@/shared/format/dates";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { ChoiceButton } from "@/components/admin/ChoiceButton";
import { NextOpenTime } from "@/components/admin/NextOpenTime";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { BedDouble, Shuffle } from "lucide-react";
import { useTranslations } from "use-intl";
import { appointmentEntrySlot, appointmentEntryStatus, isPastEntry } from "@/components/admin/appointment-entry";
import { PickedGuest, ReturningGuestList, useReturningGuest } from "@/components/admin/ReturningGuests";
import { ServicePicker } from "@/components/admin/ServicePicker";
import { StaffPicker } from "@/components/admin/StaffPicker";
import { formatMoney } from "@/shared/format";
import { DurationChoice } from "@/components/services/DurationChoice";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { formatOptionPrice, hasDurations, priceFrom, serviceAndAddOnsName, serviceOption, serviceOptions } from "@/lib/service-options";
import { DEFAULT_RANGE_CANCELLATION } from "convex/shared/rangedPrice";
import { blockMinutes, serviceMinutes } from "convex/shared/appointmentWindow";
import { addOnsForService } from "convex/shared/serviceAddOns";
import { AddOnChecklist } from "@/components/admin/AddOnChecklist";
import type { HeldForm } from "@/lib/admin/in-hand/hold";
import { RULE_TEXT } from "@/components/admin/customer-visit/list/parts/rules";
import { useStaffAccess } from "@/components/admin/staff-access";
import { SelectField } from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";
import { PAY_PLAN_TITLE, PAY_PLANS, type PayPlan } from "convex/shared/payPlan";
import { readLastLengths, readLastService, rememberMassage } from "@/components/admin/in-hand/last-massage";
import { AppointmentTimeSection } from "@/components/admin/AppointmentTimeSection";
import { useNow } from "@/lib/staff-bookings";
import { DAY_MS, resortTodayIso, resortMidnight, resortTime24 } from "convex/shared/time";
import { errorText } from "@/shared/format/errors";

type Staff = Doc<"staff">;
type Service = Doc<"services">;

/**
 * Where the new appointment dialog starts; `rebook` copies a cancelled or no-show appointment's
 * guest and service, and `stay` books for a villa guest (their details and the stay's bookingId).
 */
export type AppointmentDraft = {
  date: string;
  staffId?: Id<"staff">;
  start?: number;
  rebook?: Doc<"appointments">;
  /** "Add another person, same time": everything of the first booking but the name. Nothing is booked until Book. */
  another?: { serviceId: Id<"services">; durationMin?: number; guestPhone: string; guestEmail?: string; guestLocale?: MessageLanguage };
  /** What was in the hand on the calendar, for a start or work the bar can't take. */
  held?: HeldForm;
  stay?: { bookingId: Id<"bookings">; guestName: string; guestPhone: string; guestEmail?: string; guestLocale?: MessageLanguage; villaName: string };
  /** Made once by a page that offers Undo after it (undoTogether). */
  undoKey?: string;
};

/** Up to this many services show as one-tap chips; more get the searchable picker. */
const SERVICE_CHIPS = 6;

/** What was just booked, for the offer to add the next person. `said`: what staff must read about this guest now. */
export type BookedPerson = { guestName: string; serviceId: Id<"services">; durationMin?: number; someoneElseFree: boolean; said?: string };

/**
 * Service → date → time; the least-busy qualified staff member is pre-assigned and can be changed.
 * Booking again creates a new appointment linked to the original, which stays as it was.
 */
export function NewAppointmentDialog({
  draft,
  services: initialServices,
  staff: initialStaff,
  onClose,
  onCreated,
}: {
  draft: AppointmentDraft;
  services: Service[];
  staff: Staff[];
  onClose: () => void;
  onCreated: (id: Id<"appointments">, start: number, booked: BookedPerson) => void;
}) {
  const t = useTranslations("Commerce.calendar");
  const createAppointment = useMutation(api.services.commands.createAppointment.createAppointment);
  const { rebook, stay, another, held } = draft, { massage } = held ?? {}, { ownList } = useStaffAccess();
  // Another day isn't the stay's: then it isn't linked, as in the bar.
  const heldStay = held?.stay && held.stay.checkIn <= draft.date && draft.date <= held.stay.checkOut ? held.stay : undefined;
  const openingName = rebook?.guestName ?? held?.name ?? "";
  const linked = useQuery(api.bookings.admin.stayAppointments, stay ? { bookingId: stay.bookingId } : "skip");
  const allServices = useQuery(api.services.admin.listServices, { includeArchived: true });
  const allStaff = useQuery(api.services.admin.listStaff, { includeArchived: true });
  const services = allServices ?? initialServices;
  const staff = allStaff ?? initialStaff;
  const [wanted] = useState(() => another?.serviceId ?? rebook?.serviceId ?? massage?.serviceId ?? readLastService());
  const [pickedServiceId, setServiceId] = useState<Id<"services"> | undefined>();
  // The picked service, else the rebooked or last used one (once services load), as long as the
  // staff member picked on the calendar performs it.
  const fits = (s: Service) => !draft.staffId || s.staffIds.includes(draft.staffId);
  const serviceId = pickedServiceId ?? (services.find((s) => s._id === wanted && fits(s)) ?? services.find(fits) ?? services[0])?._id;
  const service = services.find((s) => s._id === serviceId);
  const [lastDurations] = useState(readLastLengths);
  const [pickedDuration, setDuration] = useState<number | undefined>();
  // The picked length, else the rebooked one, else the last booked for this service, else the default.
  const option = service
    ? serviceOption(service, pickedDuration ?? (another?.serviceId === service._id ? another.durationMin : undefined) ?? (rebook?.serviceId === service._id ? serviceMinutes(rebook) : undefined) ?? (massage?.serviceId === service._id ? massage.durationMin : undefined) ?? lastDurations[service._id])
    : undefined;
  const multiple = service ? hasDurations(service) : false;
  // Only a service with several lengths names one, so a single-length service books as before.
  const durationArg = multiple && option ? { durationMin: option.durationMin } : {};
  const catalogue = useQuery(api.services.addOns.listAddOns, {});
  // Add-ons that go with this service (none for a range-priced one), ticked per service.
  const offered = service && catalogue ? addOnsForService(catalogue, service) : [];
  // Booking again starts with the add-ons booked last time, as long as they are still offered.
  const [picked, setPicked] = useState<{ serviceId?: Id<"services">; ids: Id<"serviceAddOns">[] }>(() => ({
    serviceId: rebook?.serviceId ?? massage?.serviceId, ids: rebook?.addOns?.map((addOn) => addOn.addOnId) ?? massage?.addOnIds ?? [],
  }));
  const chosenAddOns = picked.serviceId === serviceId ? offered.filter((addOn) => picked.ids.includes(addOn._id)) : [];
  const addOnIds = chosenAddOns.map((addOn) => addOn._id);
  const addOnsMin = chosenAddOns.reduce((total, addOn) => total + addOn.durationMin, 0);
  const addOnsPrice = chosenAddOns.reduce((total, addOn) => total + addOn.price, 0);
  // Without add-ons the queries and the booking stay exactly as before.
  const addOnArg = addOnIds.length ? { addOnIds } : {};
  const [staffChoice, setStaffChoice] = useState<string>(draft.staffId ?? "auto");
  const [date, setDate] = useState(draft.date);
  const [start, setStart] = useState<number | null>(draft.start ?? null);
  const [startChange, setStartChange] = useState<"duration" | "staff" | "slot" | null>(null);
  /** The chosen time was struck on the Day rail when picked, rather than taken by someone else since. */
  const [struck, setStruck] = useState(false);
  const clearStart = () => {
    setStart(null);
    setStartChange(null);
    setStruck(false);
  };
  /** Another service keeps the tapped or chosen time when it is open, else shows the next open one. */
  const keepStart = () => {
    setStartChange(null);
    setStruck(false);
  };
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  /** "Other time…": the typed time replaces the chips (a past time today is past work). */
  const [otherTime, setOtherTime] = useState(false);
  const now = useNow();
  const today = resortTodayIso(now);
  const historicalDate = isPastEntry(date, start, now, service && option ? blockMinutes(option.durationMin + addOnsMin, service.bufferMin ?? 0) : 0);
  const qualified = staff.filter(person => historicalDate || (person.status === "active" && service?.staffIds.includes(person._id)));
  const staffId = qualified.some(person => person._id === staffChoice) ? staffChoice as Id<"staff"> : undefined;
  const [historicalReason, setHistoricalReason] = useState("");
  // D19: an explicit stay attachment, separate from the guest contact fields and from any payment.
  const [attachedStay, setAttachedStay] = useState<LinkedStay | null>(() => heldStay ? { _id: heldStay.bookingId, guestName: held?.found ? held.name : undefined, villaName: heldStay.villaName, checkIn: heldStay.checkIn, checkOut: heldStay.checkOut } : null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [opening] = useState(() => ({ phone: rebook?.guestPhone ?? another?.guestPhone ?? held?.contact.phone ?? "", email: rebook?.guestEmail ?? another?.guestEmail ?? held?.contact.email ?? "" }));
  const [contact, setContact] = useState(opening);
  // Book spa: whose massage it is. The phone, messages and money stay with whoever booked the villa.
  const [who, setWho] = useState(another ? "" : stay?.guestName ?? "");
  const party = [...new Set([stay?.guestName, ...(linked?.appointments ?? []).map((appointment) => appointment.guestName)].filter(Boolean))] as string[];
  const [guestName, setGuestName] = useState(openingName);
  /** The stay came from a guest-name suggestion, so it belongs to whoever that name says. */
  const [linkedByName, setLinkedByName] = useState(heldStay !== undefined && held?.found === true);
  const [unlinked, setUnlinked] = useState(false);
  const setName = (value: string) => {
    if (nameInput.current) nameInput.current.value = value;
    setGuestName(value);
  };
  const phoneInput = useRef<HTMLInputElement>(null), emailInput = useRef<HTMLInputElement>(null);
  // A guest who comes back, found by what is typed into these fields.
  const returning = useReturningGuest({
    fields: { name: guestName, ...contact },
    date,
    write: ({ name, phone, email }, gone) => {
      if (name !== undefined) {
        if (nameInput.current) nameInput.current.value = name;
        changeName(name, gone);
      }
      if (phone !== undefined && phoneInput.current) phoneInput.current.value = phone;
      if (email !== undefined && emailInput.current) emailInput.current.value = email;
      if (phone !== undefined || email !== undefined) setContact((current) => ({ phone: phone ?? current.phone, email: email ?? current.email }));
      if (gone) nameInput.current?.focus();
    },
  });
  const [language, setLanguage] = useNewGuestLanguage(stay ? { phone: stay.guestPhone, email: stay.guestEmail } : contact, returning.language ?? another?.guestLocale ?? rebook?.guestLocale ?? stay?.guestLocale ?? held?.contact.language);
  /** A guest-name suggestion names the guest and links their stay. */
  const pickStayingGuest = (next: LinkedStay & { guestName: string }) => {
    returning.choose({ name: next.guestName, bookingId: next._id });
    setAttachedStay(next);
    setLinkedByName(true);
    setUnlinked(false);
    setName(next.guestName);
  };
  /** The manual stay picker links a stay (a companion can book on it) and fills only an empty name. */
  const pickStay = (next: AttachableStay | null) => {
    setAttachedStay(next);
    setLinkedByName(false);
    setUnlinked(false);
    if (next && !nameInput.current?.value.trim()) setName(next.guestName);
  };
  function changeName(value: string, gone = false) {
    setGuestName(value);
    // Renaming a suggested guest means someone else: their stay must be picked again. So does "Not them".
    if (linkedByName && attachedStay && (gone || value.trim() !== attachedStay.guestName)) {
      setAttachedStay(null);
      setLinkedByName(false);
      setUnlinked(true);
    }
  }
  // Another name is another person: what goes with the guest who was found stays behind.
  const same = held?.found === true && guestName.trim() === openingName.trim();
  const [notes, setNotes] = useState(held?.notes ?? ""), [pickedPlan, setPlan] = useState<PayPlan | undefined>(held?.payPlan);
  const stayOutsideDate = attachedStay !== null && (date < attachedStay.checkIn || date > attachedStay.checkOut);
  const pickable = services.filter(s => historicalDate || s.status === "active").map(s => s.status === "archived" ? { ...s, name: `${s.name} (archived)` } : s);

  // As in the bar (hold.ts planFor): a villa bill needs the stay, a session this guest with this massage.
  const plans = held && service && option ? (Object.keys(PAY_PLANS) as PayPlan[]).filter((plan) => plan === "villa_bill" ? attachedStay && !stayOutsideDate
    : plan === "package" ? same && held.sessions.some((one) => one.left > 0 && one.serviceIds.includes(service._id) && (one.minutes?.includes(option.durationMin) ?? true)) : true) : [];
  const payPlan = plans.find((plan) => plan === pickedPlan);

  const slots = useQuery(
    api.services.admin.findOpenSlots,
    serviceId ? { serviceId, ...durationArg, ...addOnArg, date, staffId } : "skip",
  );
  // A time that has already started is past work, never a new booking's default.
  const openSlots = slots?.filter((slot) => slot.start >= now);
  // Keep an explicit time selected until staff choose another one.
  const exact = startChange !== null && start !== null && start >= now && !otherTime;
  const selectedSlot = exact ? openSlots?.find((slot) => slot.start === start) : appointmentEntrySlot(openSlots, start, staffId, now);
  const closedStart = exact && openSlots !== undefined && !selectedSlot ? start : null;
  const assignedId = staffId ?? selectedSlot?.autoStaffId;
  const review = useQuery(api.services.admin.previewAppointmentTime, serviceId && assignedId && selectedSlot ? { serviceId, ...durationArg, ...addOnArg, staffId: assignedId, start: selectedSlot.start } : "skip");
  const assigned = staff.find((person) => person._id === assignedId);
  let closedStartMessage = "";
  if (closedStart !== null && option) {
    const time = resortTime24(closedStart);
    closedStartMessage = startChange === "slot"
      ? `${time} is no longer open. Pick another time.`
      : startChange === "staff"
      ? assigned ? `${assigned.name} isn't available at ${time}. Pick another time.` : `No qualified staff are available at ${time}. Pick another time.`
      : `${time} isn't open for ${option.durationMin + addOnsMin} min. Pick another time.`;
  }
  const entryStart = selectedSlot?.start ?? start;
  const completed = entryStart !== null && service !== undefined && appointmentEntryStatus(entryStart, (option?.durationMin ?? service.durationMin) + addOnsMin, now) === "completed";
  const inProgress = entryStart !== null && !completed && entryStart <= now;
  const intake = useQuery(api.services.intake.bookingFields, serviceId && !completed ? { serviceId } : "skip");
  const intakeKey = `${serviceId}:${intake?.revision}`;
  const [intakeDraft, setIntakeDraft] = useState<{ key: string; answers: IntakeAnswers }>();
  // Said in the bar already, to the questions this massage asks too.
  const said = intake && massage?.answers ? Object.fromEntries(applicableIntakeFields(intake.fields, "booking", "desk", massage.answers).flatMap(({ key }) => massage.answers?.[key] === undefined ? [] : [[key, massage.answers[key]]])) : {};
  const intakeAnswers = intakeDraft?.key === intakeKey ? intakeDraft.answers : said;
  const pressure = !completed && massage?.serviceId === serviceId ? massage?.pressure : undefined;
  // Only what was typed is worth a question on the way out; a tap on a chip is one tap to redo.
  const [booked, setBooked] = useState(false);
  const typed = !booked && (guestName.trim() !== openingName.trim() || contact.phone !== opening.phone || contact.email !== opening.email || who !== (another ? "" : stay?.guestName ?? "")
    || Boolean(historicalReason.trim()) || notes.trim() !== (held?.notes ?? "").trim()
    || Object.entries(intakeAnswers).some(([key, answer]) => answer !== "" && answer !== false && answer !== said[key]));
  const { confirmDiscard } = useUnsavedGuard(typed);
  const close = async () => { if (!submitting.current && await confirmDiscard()) onClose(); };
  // Chips or the typed time, never both: earlier days and "Other time…" type it.
  const typedTime = date < today || otherTime || (start !== null && start < now);
  const chooseStart = (next: number, isStruck = false) => {
    setStart(next);
    setStartChange("slot");
    setStruck(isStruck);
    setError("");
  };
  /** Ticking an add-on keeps the chosen time when it still fits, and says so when it doesn't. */
  const pickAddOns = (ids: Id<"serviceAddOns">[]) => {
    setPicked({ serviceId, ids });
    setStart(selectedSlot?.start ?? start);
    setStartChange("duration");
    setStruck(false);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSlot || !serviceId || stayOutsideDate || submitting.current) return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      const answers = intake ? validateIntakeAnswers(intake.fields, "booking", "desk", intakeAnswers) : undefined;
      const person = stay
        ? { guestName: who.trim() || stay.guestName, guestPhone: stay.guestPhone, guestEmail: stay.guestEmail, bookingId: stay.bookingId }
        : { guestName: text("guestName"), guestPhone: text("guestPhone"), guestEmail: text("guestEmail") || undefined, ...(attachedStay ? { bookingId: attachedStay._id } : {}) };
      const result = await createAppointment({
        serviceId,
        ...(intake ? { intakeRevision: intake.revision, intakeAnswers: answers } : {}),
        ...durationArg,
        ...(addOnIds.length ? { addOnIds, expectedAddOns: { minutes: addOnsMin, price: addOnsPrice } } : {}),
        // The server refuses the booking if this price or range changed since staff saw it.
        expectedPrice: option?.price ?? service?.price,
        expectedRange: option ? (option.rangedPrice ?? null) : undefined,
        start: selectedSlot.start,
        historicalReason: historicalReason.trim() || undefined,
        // Book exactly who the preview showed.
        staffId: assignedId,
        // The therapist they asked for in the bar, while the same one is chosen here.
        ...(massage?.staffId && massage.staffId === staffId ? { askedStaffId: massage.staffId } : {}),
        ...(held?.waitingId ? { waitingId: held.waitingId } : {}),
        ...person,
        // A booking is kept with its chat only with a name and a phone.
        ...(held?.chat && person.guestName && person.guestPhone ? { chatSessionId: held.chat } : {}),
        ...(rebook || held?.again ? { rebookedFromId: rebook?._id ?? held?.again } : {}),
        ...(returning.pick ? { found: true, ...(returning.customerId ? { customerId: returning.customerId } : {}) }
          : same ? { found: true, ...(held?.customerId ? { customerId: held.customerId } : {}) } : {}),
        ...(payPlan ? { payPlan } : {}),
        ...(pressure ? { pressure } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        guestLocale: language,
        ...(draft.undoKey ? { undoKey: draft.undoKey } : {}),
      });
      rememberMassage(serviceId, option?.durationMin ?? service?.durationMin ?? 0);
      // Booked: nothing is lost by leaving, so where the page goes next is not asked about.
      flushSync(() => setBooked(true));
      onCreated(result.appointmentId, selectedSlot.start, {
        guestName: stay ? who.trim() || stay.guestName : text("guestName"), serviceId, ...durationArg,
        someoneElseFree: selectedSlot.staffIds.some((id) => id !== assignedId),
        ...(result.rule ? { said: `${text("guestName") || "The guest"} is booked. ${RULE_TEXT[result.rule]}` } : {}),
      });
    } catch (err) {
      if (!typedTime) chooseStart(selectedSlot.start);
      setError(errorText(err, "Could not create the appointment."));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  const summary = service && option && chosenAddOns.length
    ? `${serviceAndAddOnsName(service.name, option.durationMin, chosenAddOns)} · ${option.durationMin + addOnsMin} min · ${formatMoney(option.price + addOnsPrice, service.currency)}`
    : "";
  const otherTimeChip = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="col-span-2 px-2"
      onClick={() => {
        if (start === null && selectedSlot) setStart(selectedSlot.start);
        setOtherTime(true);
      }}
    >
      Other time…
    </Button>
  );

  const noOpenTimes = (
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      No open times
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => {
          setDate(resortTodayIso(resortMidnight(date) + DAY_MS));
          clearStart();
        }}
      >
        Next day
      </Button>
      {otherTimeChip}
      {serviceId && date >= today ? (
        <NextOpenTime
          args={{ serviceId, ...durationArg, ...addOnArg, afterDate: date, staffId }}
          onChoose={(slot) => {
            setDate(slot.date);
            chooseStart(slot.start);
          }}
        />
      ) : null}
    </div>
  );

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) void close();
      }}
    >
      <DialogContent
        className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-lg lg:max-w-4xl"
        showCloseButton={!saving}
      >
        <DialogHeader>
          <DialogTitle>
            {another ? "Add another person" : stay ? "Book spa" : rebook
              ? rebook.guestName
                ? `Book ${rebook.guestName} again`
                : "Book again"
              : "New appointment"}
          </DialogTitle>
          <DialogDescription>
            {stay ? `On ${stay.guestName}’s stay · ${stay.villaName}` : rebook
              ? `Linked to ${rebook.confirmationCode} · open times only`
              : historicalDate ? "Past work · pick who did it" : "Only open times are shown."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 flex-col gap-4">
          <div className="min-h-0 overflow-y-auto">
            <fieldset disabled={saving} className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-x-6">
              {stay ? (
                <section aria-label="Linked spa appointments" className="grid gap-1 text-sm lg:col-span-2">
                  <h3 className="font-medium">Linked spa appointments</h3>
                  {!linked ? <p role="status">Loading appointments…</p> : linked.appointments.length ? (
                    <ul>{linked.appointments.map((appointment) => (
                      <li key={appointment._id}>{[appointment.guestName, appointment.serviceName, staffDateTime(appointment.start), appointment.therapist, appointment.status.replaceAll("_", " ")].filter(Boolean).join(" · ")}</li>
                    ))}</ul>
                  ) : <p>No linked appointments.</p>}
                  {linked?.complete === false ? <p>Some linked appointments could not be shown.</p> : null}
                </section>
              ) : null}
              <div className="grid min-w-0 content-start gap-4">
              <div className="grid gap-2">
                {pickable.length <= SERVICE_CHIPS ? (
                  <fieldset className="grid gap-2">
                    <legend className="text-sm font-medium">Service</legend>
                    <div className="flex flex-wrap">
                      {pickable.map((s) => (
                        <ChoiceButton
                          key={s._id}
                          chosen={s._id === serviceId}
                          className="px-2.5"
                          onClick={() => {
                            setServiceId(s._id);
                            setDuration(undefined);
                            keepStart();
                          }}
                        >
                          {s.name} · {priceFrom(s, (amount) => formatMoney(amount, s.currency))}
                        </ChoiceButton>
                      ))}
                    </div>
                  </fieldset>
                ) : (
                  <>
                    <Label id="na-service-label" htmlFor="na-service">Service</Label>
                    <ServicePicker
                      id="na-service"
                      labelId="na-service-label"
                      services={pickable}
                      value={serviceId}
                      disabled={saving}
                      onChange={(value) => {
                        setServiceId(value);
                        setDuration(undefined);
                        keepStart();
                      }}
                    />
                  </>
                )}
                {service && option && multiple ? (
                  <DurationChoice
                    legend="Duration"
                    options={serviceOptions(service)}
                    value={option.durationMin}
                    onChange={(minutes) => {
                      setDuration(minutes);
                      setStart(selectedSlot?.start ?? start);
                      setStartChange("duration");
                      setStruck(false);
                    }}
                    formatPrice={(amount) => formatMoney(amount, service.currency)}
                    className="mt-2"
                  />
                ) : null}
                {service && option ? (
                  <div className="grid gap-1 text-xs text-muted-foreground">
                    <p>
                      {option.durationMin} min · {formatOptionPrice(option, (amount) => formatMoney(amount, service.currency))}
                      {service.bufferMin ? ` · ${service.bufferMin} min turnaround` : ""}
                    </p>
                    {option.rangedPrice ? (
                      <div>
                        <p className="font-medium text-foreground">
                          Disclosed deposit: {formatMoney(option.rangedPrice.deposit, service.currency)} · Final price set within {formatOptionPrice(option, (amount) => formatMoney(amount, service.currency))}
                        </p>
                        <p className="mt-1">{option.rangedPrice.conditions}</p>
                        <p className="mt-1">{option.rangedPrice.cancellationPolicy ?? DEFAULT_RANGE_CANCELLATION}</p>
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {service && offered.length ? (
                  <AddOnChecklist
                    choices={offered.map((addOn) => ({ id: addOn._id, name: addOn.name, minutes: addOn.durationMin, price: addOn.price }))}
                    value={addOnIds}
                    currency={service.currency}
                    onChange={pickAddOns}
                  />
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="na-date">Date</Label>
                  <DatePicker
                    disabled={saving}
                    id="na-date"
                    value={date}
                    required
                    onValueChange={(next) => {
                      setDate(next);
                      clearStart();
                      setOtherTime(false);
                    }}
                  />
                </div>
                <div className="grid gap-2 sm:col-span-2">
                  <span id="na-staff-label" className="text-sm font-medium leading-none">Staff</span>
                  <StaffPicker
                    id="na-staff"
                    labelledBy="na-staff-label"
                    disabled={saving}
                    value={staffId ?? (historicalDate ? "" : "auto")}
                    onValueChange={(choice) => {
                      setStaffChoice(choice);
                      if (startChange !== null) setStartChange("staff");
                      setStruck(false);
                    }}
                    options={[
                      // Auto shows who it would pick once a time is chosen.
                      ...(!historicalDate ? [{ value: "auto", label: "Auto", note: (!staffId && assigned?.name) || "Least busy", icon: <Shuffle /> }] : []),
                      ...qualified.map((person) => ({ value: person._id, label: person.name, note: person.status === "archived" ? "Archived" : undefined, staff: person })),
                    ]}
                  />
                </div>
              </div>
              </div>
              <div className="grid min-w-0 content-start gap-4">
              <AppointmentTimeSection
                terms={serviceId ? { serviceId, ...durationArg, ...addOnArg } : null}
                date={date}
                staffId={staffId}
                serviceLabel={service?.name ?? "Service"}
                typedTime={typedTime}
                entryStart={entryStart}
                slots={slots}
                openSlots={openSlots}
                selectedSlot={selectedSlot}
                start={start}
                closedStart={closedStart}
                closedStartMessage={closedStartMessage}
                struck={struck}
                assignedName={assigned?.name}
                noOpenTimes={noOpenTimes}
                otherTimeChip={otherTimeChip}
                onChooseStart={chooseStart}
                onTypeTime={(next) => {
                  // Typing keeps the box, even once the time is later than now.
                  setOtherTime(true);
                  setStart(next);
                }}
                onOpenTimes={date >= today ? () => {
                  setOtherTime(false);
                  clearStart();
                } : undefined}
                onOtherStaff={(id, at) => {
                  setStaffChoice(id);
                  chooseStart(at);
                }}
                onDropAddOnMinutes={(at) => {
                  // Only the add-ons that add minutes go; an oil upgrade stays.
                  setPicked({ serviceId, ids: chosenAddOns.filter((addOn) => addOn.durationMin === 0).map((addOn) => addOn._id) });
                  chooseStart(at);
                }}
                keepsSomeAddOns={chosenAddOns.some((addOn) => addOn.durationMin === 0)}
              />
              {completed || inProgress ? <p className="text-sm">{completed ? "Completed · Unpaid" : "In progress · Unpaid"}</p> : null}
              {completed ? <p className="text-xs text-muted-foreground">Past work · Verify service and staff. No guest notification.</p> : null}
              {review?.problem ? <p role="alert" className="text-sm text-destructive">{review.problem}</p> : null}
              {review?.warnings.map(warning => <p key={warning} className="text-sm text-muted-foreground">{warning}</p>)}
              {review?.needsReason ? <div className="grid gap-2"><Label htmlFor="na-reason">Reason for the historical overlap</Label><Input id="na-reason" required maxLength={500} value={historicalReason} onChange={event => setHistoricalReason(event.target.value)} /></div> : null}
              </div>
              {stay ? (
                <div className="grid min-w-0 gap-2 lg:col-span-2">
                  <Label htmlFor="na-who">Who is it for?</Label>
                  <Input id="na-who" autoComplete="off" autoFocus={Boolean(another)} required={Boolean(another)} value={who} onChange={(event) => setWho(event.target.value)} />
                  {party.length > 1 || (another && party.length) ? (
                    <div role="group" aria-label="Already on this stay" className="flex flex-wrap">
                      {party.map((name) => <ChoiceButton key={name} chosen={who === name} className="h-11 max-w-full px-2.5 whitespace-normal [overflow-wrap:anywhere]" onClick={() => setWho(name)}>{name}</ChoiceButton>)}
                    </div>
                  ) : null}
                  <p className="text-xs text-muted-foreground">Messages and the bill stay with {stay.guestName}.</p>
                </div>
              ) : (
                <div className="grid min-w-0 gap-4 lg:col-span-2">
                  <StayAttachPicker date={date} value={attachedStay} onChange={pickStay} />
                  <div className="grid gap-2">
                    <Label htmlFor="na-name">Guest name (optional)</Label>
                    <Input ref={nameInput} id="na-name" name="guestName" autoComplete="off" autoFocus={Boolean(another)} defaultValue={openingName} onChange={(event) => { changeName(event.target.value); returning.type("name", event.target.value); }} />
                    {unlinked ? <p role="status" className="text-xs text-muted-foreground">{t("stayUnlinked")}</p> : null}
                    <PickedGuest guest={returning} />
                    {attachedStay || returning.pick ? null : <StayingGuestSuggestions date={date} name={guestName} onPick={pickStayingGuest} />}
                    {/* Staying guests have the list above, by name; a phone or email finds them here. */}
                    <ReturningGuestList guest={returning} staying={returning.typedIn === "name" || attachedStay ? undefined : date}
                      onStay={({ bookingId, name, villaName, checkIn, checkOut }) => pickStayingGuest({ _id: bookingId, guestName: name, villaName, checkIn, checkOut })} />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="na-phone">Phone (optional)</Label>
                      <Input ref={phoneInput} id="na-phone" name="guestPhone" type="tel" defaultValue={opening.phone} onChange={(event) => { const phone = event.target.value; setContact((current) => ({ ...current, phone })); returning.type("phone", phone); }} />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="na-email">Email (optional)</Label>
                      <Input ref={emailInput} id="na-email" name="guestEmail" type="email" defaultValue={opening.email} onChange={(event) => { const email = event.target.value; setContact((current) => ({ ...current, email })); returning.type("email", email); }} />
                    </div>
                  </div>
                  {same && (held?.customerId || !ownList) ? <p className="text-xs text-muted-foreground">Leave phone and email empty to use the ones we have for {openingName}.</p> : null}
                </div>
              )}
              {held ? (
                <div className="grid min-w-0 content-start gap-4 sm:grid-cols-2 lg:col-span-2">
                  <div className="grid content-start gap-2">
                    <Label htmlFor="na-plan">{PAY_PLAN_TITLE}</Label>
                    <SelectField id="na-plan" value={payPlan ?? ""} options={[{ value: "", label: "Not said yet" }, ...plans.map((plan) => ({ value: plan, label: PAY_PLANS[plan] }))]} onValueChange={(plan) => setPlan(plan ? plan as PayPlan : undefined)} />
                    {pressure ? <p className="text-sm">Pressure: {pressure}</p> : null}
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="na-note">Note for the therapist</Label>
                    <Textarea id="na-note" rows={2} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} className="max-md:text-base" />
                  </div>
                </div>
              ) : null}
              <div className="min-w-0 lg:col-span-2 sm:max-w-xs">
                <GuestLanguageField id="na-language" value={language} onChange={setLanguage} noticed={rebook?.noticedLocale} own={same} disabled={saving} />
              </div>
              {intake ? <div className="min-w-0 lg:col-span-2"><AppointmentIntakeFields prefix="na-intake" fields={intake.fields} stage="booking" answers={intakeAnswers}
                onChange={answers => setIntakeDraft({ key: intakeKey, answers })} /></div> : null}
              {error ? (
                <p role="alert" className="text-sm text-destructive lg:col-span-2">
                  {error}
                </p>
              ) : null}
            </fieldset>
          </div>
          <DialogFooter className="shrink-0 border-t border-border bg-card pt-3">
            <p aria-live="polite" className={summary ? "min-w-0 self-center text-sm text-muted-foreground sm:me-auto" : "sr-only"}>{summary}</p>
            <Button type="submit" className="h-auto min-h-10 shrink whitespace-normal" disabled={saving || returning.loading || (!completed && intake === undefined) || stayOutsideDate || !selectedSlot || review === undefined || Boolean(review.problem) || Boolean(review.needsReason && !historicalReason.trim())}>
              {saving ? <Spinner className="text-current" /> : null}
              {service && selectedSlot ? `Book ${service.name}${multiple && option ? ` · ${option.durationMin} min` : ""} · ${resortTime24(selectedSlot.start)}` : rebook ? "Book again" : "Book appointment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type AttachableStay = FunctionReturnType<typeof api.bookings.admin.searchAttachableStays>["stays"][number];
/** A stay from the calendar's bar comes without its status and code, and without the name on it when the massage is for somebody else. */
type LinkedStay = Omit<AttachableStay, "status" | "confirmationCode" | "guestName"> & Partial<AttachableStay>;

/**
 * Up to three staying guests whose name starts like the one being typed (after a short pause), so
 * an in-house guest is picked, named and put on their stay with one tap instead of a second search.
 */
function StayingGuestSuggestions({ date, name, onPick }: { date: string; name: string; onPick: (stay: AttachableStay) => void }) {
  const t = useTranslations("Commerce.calendar");
  const typed = name.trim();
  const [query, setQuery] = useState(typed);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const found = useQuery(api.bookings.admin.searchAttachableStays, useForReach(query.length >= 2 && query === typed ? { query, date } : "skip"));
  const all = (found?.stays ?? []).filter((stay) => stay.guestName.toLowerCase() !== typed.toLowerCase());
  // Stays that would read the same can't be told apart with one tap; the stay picker shows more.
  const count = new Map<string, number>();
  for (const stay of all) count.set(stayLabel(stay), (count.get(stayLabel(stay)) ?? 0) + 1);
  const matches = all.filter((stay) => count.get(stayLabel(stay)) === 1).slice(0, 3);
  const ambiguous = matches.length < Math.min(all.length, 3);
  // When suggestions appear, bring them into view inside the dialog (a phone keyboard can hide them).
  const shown = matches.length > 0 || ambiguous;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (shown) list.current?.scrollIntoView({ block: "nearest" });
  }, [shown]);
  if (!shown) return null;
  return (
    <div ref={list} className="grid gap-1">
      {matches.length ? (
        <ul aria-label={t("stayingGuests")} className="divide-y divide-border border-b border-border">
          {matches.map((stay) => (
            <li key={stay._id}>
              <Button type="button" variant="ghost" size="sm" className="h-auto min-h-11 w-full justify-start rounded-none px-1 py-2 text-start whitespace-normal" onClick={() => onPick(stay)}>
                <BedDouble aria-hidden className="size-4 text-muted-foreground" />
                <span className="min-w-0">{stayLabel(stay)}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {ambiguous ? <p role="status" className="text-xs text-muted-foreground">{t("severalStays")}</p> : null}
    </div>
  );
}

/** Guest, villa, status, dates and code: enough to tell two stays with the same guest name apart. */
function stayLabel(stay: LinkedStay) {
  return `${stay.guestName ? `${stay.guestName} · ` : ""}${stay.villaName}${stay.status ? ` · ${stay.status.replaceAll("_", " ")}` : ""} · ${staffDate(resortMidnight(stay.checkIn))} → ${staffDate(resortMidnight(stay.checkOut))}${stay.confirmationCode ? ` · ${stay.confirmationCode}` : ""}`;
}

export function StayAttachPicker({ date, value, onChange }: { date: string; value: LinkedStay | null; onChange: (stay: AttachableStay | null) => void }) {
  const [query, setQuery] = useState("");
  const found = useQuery(api.bookings.admin.searchAttachableStays, useForReach(query.trim().length >= 2 && !value ? { query: query.trim(), date } : "skip"));
  const eligible = found?.stays ?? [];
  const label = stayLabel;
  if (value) {
    return (
      <div className="grid gap-1 text-sm">
        <span className="text-xs text-muted-foreground">Attached hotel stay</span>
        {date < value.checkIn || date > value.checkOut ? (
          <p role="alert" className="text-destructive">The appointment date is outside this stay. Change the date or remove the stay.</p>
        ) : null}
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium">{label(value)}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>Remove</Button>
        </span>
        <span className="text-xs text-muted-foreground">The appointment goes on this stay&apos;s checkout order. Nothing is charged until staff take payment. Guest contact below stays as you enter it.</span>
      </div>
    );
  }
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">Attach to a hotel stay (optional)</summary>
      <div className="mt-2 grid gap-2">
        <Label htmlFor="na-stay">Find the stay by guest name, phone, email or code</Label>
        <Input id="na-stay" value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" />
        {found?.limited ? <p role="status" className="text-xs">Some stays could not be shown. Try the exact confirmation code or verify the stay in Hotel.</p> : null}
        {found === undefined || (found.limited && eligible.length === 0) ? null : eligible.length === 0 ? (
          <p className="text-xs text-muted-foreground">No stay that includes {staffDate(resortMidnight(date), { weekday: true })} matches.</p>
        ) : (
          <ul className="divide-y divide-border border-b border-border">
            {eligible.map((stay) => (
              <li key={stay._id}>
                <Button type="button" variant="ghost" size="sm" className="h-auto min-h-11 w-full justify-start rounded-none px-1 py-2 text-start whitespace-normal" onClick={() => onChange(stay)}>
                  {label(stay)}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
