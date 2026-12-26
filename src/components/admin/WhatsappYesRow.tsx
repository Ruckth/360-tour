import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import type { WhatsappUpdates } from "convex/shared/notifications/types";
import { Button } from "@/components/ui/button";
import { staffDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";

type Props = { record: { bookingId: Id<"bookings"> } | { appointmentId: Id<"appointments"> }; yes?: WhatsappUpdates };

/** The guest's yes to booking updates on WhatsApp, recorded or removed by staff. Renders nothing until WhatsApp updates are ready. */
export function WhatsappYesRow(props: Props) {
  return useQuery(api.notifications.booking.whatsappUpdatesReady, {}) === true ? <Row {...props} /> : null;
}

function Row({ record, yes }: Props) {
  const setStay = useMutation(api.bookings.commands.setWhatsappUpdates.setWhatsappUpdates);
  const setVisit = useMutation(api.services.commands.setAppointmentWhatsapp.setAppointmentWhatsapp);
  const stoppedAt = useQuery(api.notifications.booking.whatsappStoppedAt, yes ? { record } : "skip") ?? null;
  const counts = Boolean(yes) && stoppedAt === null;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setSaving(true);
    setError("");
    try {
      if ("bookingId" in record) await setStay({ ...record, on: !counts });
      else await setVisit({ ...record, on: !counts });
    } catch (err) {
      setError(errorText(err, "Could not save."));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="grid gap-1 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>WhatsApp updates: {stoppedAt !== null ? `Stopped by the guest ${staffDate(stoppedAt)}` : yes ? `Yes, ${yes.by === "guest" ? "from the guest" : "recorded by staff"} ${staffDate(yes.at)}` : "No yes yet"}</p>
        <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={saving} onClick={() => void save()}>
          {counts ? "Remove yes" : stoppedAt !== null ? "Record new yes" : "Record yes"}
        </Button>
      </div>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </div>
  );
}
