import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { useState } from "react";
import { appointmentRevision, bookingWindow, serviceMinutes, turnaroundMinutes } from "convex/shared/appointmentWindow";
import { appointmentAddOnsMinutes, appointmentAddOnsTotal, sameAddOnIds } from "convex/shared/serviceAddOns";
import { AddOnChecklist, type AddOnChoice } from "@/components/admin/AddOnChecklist";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { timeRange } from "@/lib/schedule-changes";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";

/**
 * Tick the add-ons for a booked appointment. Booked ones keep their price as sold, archived ones too;
 * adding minutes first checks the therapist is free for them (the server re-checks on save, and refuses
 * when the minutes or money changed since staff saw them here).
 */
export function ChangeAddOnsDialog({ appointment, offered, staffName, onClose }: {
  appointment: Doc<"appointments">;
  /** The add-ons this service offers now; undefined while they load. */
  offered: readonly AddOnChoice[] | undefined;
  staffName: string;
  onClose: () => void;
}) {
  const updateDetails = useMutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails);
  const [original] = useState(appointment);
  const booked = original.addOns ?? [];
  const bookedIds = booked.map((addOn) => addOn.addOnId);
  // Booked add-ons as sold first, then the others this service offers.
  const choices: AddOnChoice[] = [
    ...booked.map((addOn) => ({ id: addOn.addOnId, name: addOn.name, minutes: addOn.minutes, price: addOn.price,
      note: !offered || offered.some((choice) => choice.id === addOn.addOnId) ? undefined : "No longer offered · kept as sold" })),
    ...(offered ?? []).filter((choice) => !bookedIds.includes(choice.id)),
  ];
  const [ticked, setTicked] = useState(bookedIds);
  // A newly ticked add-on that stops being offered drops out, so the save never names it.
  const ids = ticked.filter((id) => choices.some((choice) => choice.id === id));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const picked = choices.filter((choice) => ids.includes(choice.id)).map((choice) => ({ minutes: choice.minutes, price: choice.price }));
  const serviceMin = serviceMinutes(original);
  const minutes = serviceMin + appointmentAddOnsMinutes({ addOns: picked });
  const end = bookingWindow(original.start, minutes, turnaroundMinutes(original)).end;
  const changed = !sameAddOnIds(ids, bookedIds);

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
        expectedAddOns: { minutes: appointmentAddOnsMinutes({ addOns: picked }), price: appointmentAddOnsTotal({ addOns: picked }) },
      });
      onClose();
    } catch (err) {
      setError(errorText(err, "Could not change the add-ons."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open || saving ? undefined : onClose())}>
      <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-md" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle className="pe-8">Change add-ons</DialogTitle>
          <DialogDescription>Adding one first checks that {staffName} is free for the extra minutes.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto">
          {offered === undefined ? (
            <div role="status" aria-label="Loading add-ons" className="grid gap-1">
              {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-11" />)}
            </div>
          ) : choices.length ? (
            <AddOnChecklist choices={choices} value={ids} currency={original.currency} onChange={setTicked} disabled={saving} />
          ) : <p className="text-sm text-muted-foreground">This service has no add-ons.</p>}
        </div>
        <div className="grid shrink-0 gap-4">
          <p aria-live="polite" className="text-sm">
            {timeRange(original.start, end)} ({minutes} min), then {turnaroundMinutes(original)} min turnaround
            <span className="block font-medium">Total {formatMoney(original.price + appointmentAddOnsTotal({ addOns: picked }), original.currency)}</span>
          </p>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Keep as is</Button>
            <Button type="button" disabled={saving || !changed || offered === undefined} onClick={() => void save()}>
              {saving ? <Spinner className="text-current" /> : null}
              Save add-ons
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
