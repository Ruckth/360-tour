import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { useEffect, useState, type FormEvent } from "react";
import { CONTACT_NOT_SHOWN } from "convex/shared/customerPermissions";
import { appointmentRevision, bookingWindow, serviceMinutes, turnaroundMinutes } from "convex/shared/appointmentWindow";
import { addOnLink, appointmentAddOnsMinutes, appointmentAddOnsTotal } from "convex/shared/serviceAddOns";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { GuestLanguageField } from "@/components/admin/GuestLanguageField";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { serviceSummary } from "@/components/admin/ServicePhoto";
import { DurationChoice } from "@/components/services/DurationChoice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { endTime, timeRange } from "@/lib/schedule-changes";
import { hasDurations, serviceAndAddOnsName, serviceOption, serviceOptions } from "@/lib/service-options";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";

type Appointment = Doc<"appointments"> & { contactHidden?: true };
type Service = Doc<"services">;
type AddOn = NonNullable<Appointment["addOns"]>[number];

/**
 * The booked add-ons that go with `chosen` too, kept as sold (the server's rule): all of them on the same
 * service, none on a range-priced length; on another service, the active ones that go with it.
 * Undefined while the add-ons load.
 */
function keptAddOns(booked: readonly AddOn[], original: Appointment, chosen: Service | undefined, ranged: boolean, catalogue: readonly Doc<"serviceAddOns">[] | undefined): AddOn[] | undefined {
  if (!booked.length || !chosen) return [];
  if (ranged) return [];
  if (chosen._id === original.serviceId) return [...booked];
  if (!catalogue) return undefined;
  return booked.filter((addOn) => {
    const row = catalogue.find((candidate) => candidate._id === addOn.addOnId);
    return row !== undefined && row.currency === chosen.currency && addOnLink(row, chosen) !== null;
  });
}

/**
 * Guest details and notes can always be edited; the service only while booked or arrived and unpaid
 * (`serviceLock` says why not). Everything is checked and saved in one write, so a bad email can't leave
 * a half-saved service change. Booked add-ons that go with the new service stay as sold; the others are
 * named before saving and dropped.
 */
export function AppointmentEditForm({
  appointment,
  service,
  services,
  serviceLock,
  onDone,
  onCancel,
  onDirtyChange,
  onBusyChange,
}: {
  appointment: Appointment;
  service?: Service;
  services: Service[];
  /** Why the service can't change now, or null. */
  serviceLock: string | null;
  onDone: () => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const updateDetails = useMutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails);
  const intake = useQuery(api.services.intake.appointmentDetails, useForReach(appointment.intakeRevision ? { appointmentId: appointment._id } : "skip"));
  const [original] = useState(appointment);
  const booked = original.addOns ?? [];
  const catalogue = useQuery(api.services.addOns.listAddOns, booked.length ? {} : "skip");
  // Someone whose list doesn't open this guest's contact leaves it out, and what is stored stays.
  const contactHidden = original.contactHidden === true;
  const contactRequired = original.source !== "admin" || Boolean(original.chatSessionId);
  const revision = appointmentRevision(original);
  const confirm = useConfirm();
  const [serviceId, setServiceId] = useState<Id<"services">>(appointment.serviceId);
  const originalDuration = serviceMinutes(original);
  const [durationMin, setDurationMin] = useState(originalDuration);
  const [detailsDirty, setDetailsDirty] = useState(false);
  // What the guest is written to today; only a change is saved.
  const [language, setLanguage] = useState<MessageLanguage | undefined>(original.guestLocale);
  const languageChanged = language !== original.guestLocale;
  const serviceChanged = serviceId !== original.serviceId || durationMin !== originalDuration;
  const dirty = detailsDirty || serviceChanged || languageChanged;
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);
  const [saving, setSaving] = useState(false);
  useEffect(() => { onBusyChange(saving); return () => onBusyChange(false); }, [saving, onBusyChange]);
  const [error, setError] = useState("");
  const canChangeService = serviceLock === null;
  // Services this staff member performs, plus the current one so the select shows it.
  const options = intake ? [] : services.filter((s) => s.staffIds.includes(appointment.staffId) && s._id !== appointment.serviceId);
  if (service) options.unshift(service);
  const selected = options.find((s) => s._id === serviceId);
  const option = selected && serviceOption(selected, durationMin);
  const kept = keptAddOns(booked, original, selected, Boolean(option?.rangedPrice), catalogue);
  const dropped = kept ? booked.filter((addOn) => !kept.includes(addOn)) : [];
  const addOnsNote = !serviceChanged || !booked.length ? ""
    : kept === undefined ? "Checking which add-ons go with this service…"
    : dropped.length ? `${dropped.map((addOn) => addOn.name).join(", ")} ${dropped.length === 1 ? "doesn't" : "don't"} go with ${selected?.name ?? "this service"}${option?.rangedPrice ? "'s price range" : ""} and will be removed.${kept.length ? ` ${kept.map((addOn) => addOn.name).join(", ")} ${kept.length === 1 ? "stays" : "stay"} as sold.` : ""}`
    : `${kept.map((addOn) => addOn.name).join(", ")} ${kept.length === 1 ? "stays" : "stay"} as sold.`;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      if (serviceChanged) {
        if (!selected || !option) throw new Error("This service is no longer available. Choose another service.");
        if (!kept) throw new Error("Still checking the add-ons. Try again in a moment.");
        const { end, blockedUntil } = bookingWindow(original.start, option.durationMin + appointmentAddOnsMinutes({ addOns: kept }), selected.bufferMin);
        const from = serviceAndAddOnsName(service?.name ?? "Service", originalDuration, booked);
        const to = serviceAndAddOnsName(selected.name, option.durationMin, kept);
        if (!(await confirm({
          title: "Confirm service change?",
          description: <>From: {booked.length ? from : `${from}${service && hasDurations(service) ? ` · ${originalDuration} min` : ""}`} · {timeRange(original.start, original.end)} · {turnaroundMinutes(original)} min turnaround · available again {endTime(original.start, original.blockedUntil)} · {formatMoney(original.price + appointmentAddOnsTotal(original), original.currency)}.<br />To: {kept.length ? to : `${to}${hasDurations(selected) ? ` · ${option.durationMin} min` : ""}`} · {timeRange(original.start, end)} · {selected.bufferMin} min turnaround · available again {endTime(original.start, blockedUntil)} · {formatMoney(option.price + appointmentAddOnsTotal({ addOns: kept }), selected.currency)}.{dropped.length ? <><br />Removes {dropped.map((addOn) => addOn.name).join(", ")}.</> : null} Staff and start time stay the same. No message goes to the guest about this.</>,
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
        ...(languageChanged ? { guestLocale: language } : {}),
        ...(serviceChanged && selected && option ? {
          serviceId,
          durationMin: option.durationMin,
          expectedService: {
            durationMin: option.durationMin,
            bufferMin: selected.bufferMin,
            price: option.price,
            currency: selected.currency,
            ...(option.rangedPrice ? { rangedPrice: option.rangedPrice } : {}),
          },
          // The add-ons named in the confirmation, exactly: the ones that stay, as reviewed.
          ...(booked.length && kept ? {
            addOnIds: kept.map((addOn) => addOn.addOnId),
            expectedAddOns: { minutes: appointmentAddOnsMinutes({ addOns: kept }), price: appointmentAddOnsTotal({ addOns: kept }) },
          } : {}),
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
          {addOnsNote ? <p role="status" className="text-xs text-foreground">{addOnsNote}</p> : null}
          <p className="text-xs text-muted-foreground">
            {intake && canChangeService
              ? "To choose a different service, cancel this appointment and book again with its own service details."
              : canChangeService
              ? "Same staff member and start time. The length, turnaround and price follow the new service."
              : serviceLock}
          </p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="ap-name">Guest name{contactRequired ? "" : " (optional)"}</Label>
          <Input id="ap-name" name="guestName" required={contactRequired} aria-describedby={contactRequired ? undefined : "ap-guest-hint"} defaultValue={appointment.guestName} />
        </div>
        {contactHidden ? <p className="text-sm text-muted-foreground">{CONTACT_NOT_SHOWN} Saving keeps them.</p> : <>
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
        </>}
        <GuestLanguageField id="ap-language" value={language} onChange={setLanguage} noticed={original.noticedLocale} />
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
