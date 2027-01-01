import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { staffDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { useConfirm } from "./ConfirmDialog";

type Props = { record: { bookingId: Id<"bookings"> } | { appointmentId: Id<"appointments"> } };
type Said = NonNullable<FunctionReturnType<typeof api.notifications.booking.whatsappSaid>>;

/** A line of a booking's details: the guest's yes to booking updates on WhatsApp, recorded or removed by staff. Renders nothing until WhatsApp updates are ready. */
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

/** A yes is the guest's own: staff only write down what they said, and one press never does or undoes it. */
function question({ is, at }: Said) {
  if (is === "yes") return { title: "Remove the guest's yes?", description: "They get booking messages on the next app instead. To go back, they have to say yes again.", confirmLabel: "Remove yes", cancelLabel: "Keep it", destructive: true };
  return {
    title: "Did the guest say yes?",
    description: is === "stopped" && at !== null ? `They stopped these messages on ${staffDate(at)}. Record a new yes only if they asked for them again.` : "Record it only if they want booking messages on WhatsApp. They can stop them at any time with STOP.",
    confirmLabel: is === "stopped" ? "Record new yes" : "Record yes", cancelLabel: "Not now",
  };
}

function Row({ record }: Props) {
  const setStay = useMutation(api.bookings.commands.setWhatsappUpdates.setWhatsappUpdates);
  const setVisit = useMutation(api.services.commands.setAppointmentWhatsapp.setAppointmentWhatsapp);
  const said = useQuery(api.notifications.booking.whatsappSaid, { record });
  const confirm = useConfirm();
  const button = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!said) return null;
  const on = said.is !== "yes", asks = question(said);
  async function save() {
    // Named, because the sheet around it takes the keyboard when a quick save ends before the question has closed.
    if (saving || !await confirm({ ...asks, returnFocusTo: () => button.current })) return;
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
    <div className="flex min-h-12 flex-wrap items-start gap-x-3 py-3 text-sm">
      <dt className="w-24 shrink-0 pt-px text-[0.8125rem] text-muted-foreground">WhatsApp</dt>
      <dd className="grid min-w-[min(10rem,100%)] flex-1 gap-2">
        <span className="break-words">{words(said)}</span>
        {/* Not disabled while it saves, so the keyboard stays on it. */}
        <Button ref={button} type="button" variant="ghost" size="sm" className="-ms-3 min-h-11 justify-self-start" aria-disabled={saving} onClick={() => void save()}>
          {saving ? <Spinner label="Saving" /> : null}{asks.confirmLabel}
        </Button>
        {error ? <span role="alert" className="text-destructive">{error}</span> : null}
      </dd>
    </div>
  );
}
