import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { errorText } from "@/shared/format/errors";
import { staffDate, staffDateTime } from "@/shared/format/dates";

type Failed = FunctionReturnType<typeof api.bookings.guestEmailDelivery.failed>[number];

const KIND: Record<Failed["kind"], string> = {
  stay_confirmed: "Guest confirmation",
  owner_confirmed: "Owner notice",
  booking_update: "Booking update",
  stay_cancelled: "Cancellation",
  pre_arrival: "Before arrival",
  post_stay: "After the stay",
  notification: "Message to the guest",
};
const kindOf = (row: Failed) => row.message ? MESSAGE_NAMES[row.message] : KIND[row.kind];

/**
 * W5a-1 guest emails that did not go out, for the bookings desk. Staff can send one again, only to the
 * address it was meant for; the server records who did. When the email may already have arrived, staff
 * confirm they checked the provider's history first. Shows nothing until there is something to show.
 */
export function GuestEmailDeliveryView() {
  const failed = useQuery(api.bookings.guestEmailDelivery.failed, useForReach({}));
  if (failed === undefined || failed.length === 0) return null;
  return (
    <Card className="space-y-3 p-4">
      <h2 className="text-base font-semibold">Emails that did not go out</h2>
      <ul className="space-y-2">{failed.map(row => <FailedRow key={row.id} row={row} />)}</ul>
    </Card>
  );
}

function FailedRow({ row }: { row: Failed }) {
  const resend = useMutation(api.bookings.guestEmailDelivery.resend);
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function sendAgain() {
    if (row.needsProviderCheck) {
      const ok = await confirm({
        title: "Send a new copy?",
        description: "This email may already have arrived. Check the email provider's history first.",
        confirmLabel: "I checked, send it",
        cancelLabel: "Not now",
      });
      if (!ok) return;
    }
    setBusy(true);
    setError(null);
    try {
      await resend({ id: row.id, providerChecked: row.needsProviderCheck });
    } catch (err) {
      setError(errorText(err, "Could not send this email again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="space-y-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{kindOf(row)}</Badge>
        <span className="min-w-0 break-words font-medium">{row.guestName ?? "Deleted booking"}</span>
        {row.checkIn && <span className="text-muted-foreground">Arrives {staffDate(Date.parse(`${row.checkIn}T00:00:00+07:00`))}</span>}
      </div>
      <p className="break-all text-muted-foreground">To {row.recipient} · {staffDateTime(row.endedAt)}</p>
      <p>{row.issue}</p>
      {row.lastResend && <p className="text-muted-foreground">Last sent again by {row.lastResend.by} · {staffDateTime(row.lastResend.at)}</p>}
      {row.canResend
        ? <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void sendAgain()}>Send again</Button>
        : <p className="text-muted-foreground">This email can no longer be sent again.</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </li>
  );
}
