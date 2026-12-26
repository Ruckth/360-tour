import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { staffDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";

type Props = { record: { bookingId: Id<"bookings"> } | { appointmentId: Id<"appointments"> } };
type Said = NonNullable<FunctionReturnType<typeof api.notifications.booking.whatsappSaid>>;

/** The guest's yes to booking updates on WhatsApp, recorded or removed by staff. Renders nothing until WhatsApp updates are ready. */
export function WhatsappYesRow(props: Props) {
  return useQuery(api.notifications.booking.whatsappUpdatesReady, {}) === true ? <Row {...props} /> : null;
}

function words({ is, at, byGuest, ofStay }: Said) {
  const day = at === null ? "" : ` ${staffDate(at)}`;
  if (is === "stopped") return `Stopped by the guest${day}`;
  if (is === "no") return `No, yes removed by staff${day}`;
  if (is === "none") return "No yes yet";
  return ofStay ? `Yes, from the stay${day}` : `Yes, ${byGuest ? "from the guest" : "recorded by staff"}${day}`;
}

function Row({ record }: Props) {
  const setStay = useMutation(api.bookings.commands.setWhatsappUpdates.setWhatsappUpdates);
  const setVisit = useMutation(api.services.commands.setAppointmentWhatsapp.setAppointmentWhatsapp);
  const said = useQuery(api.notifications.booking.whatsappSaid, { record });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!said) return null;
  const on = said.is !== "yes";
  async function save() {
    setSaving(true);
    setError("");
    try {
      if ("bookingId" in record) await setStay({ ...record, on });
      else await setVisit({ ...record, on });
    } catch (err) {
      setError(errorText(err, "Could not save."));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="grid gap-1 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>WhatsApp updates: {words(said)}</p>
        <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={saving} onClick={() => void save()}>
          {on ? said.is === "stopped" ? "Record new yes" : "Record yes" : "Remove yes"}
        </Button>
      </div>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </div>
  );
}
