import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { useMutation } from "convex/react";
import { useState } from "react";
import { useLinkedRow } from "@/components/admin/use-linked-row";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorText } from "@/shared/format/errors";
import { staffDate, staffDateTime } from "@/shared/format/dates";

export type FailedEmail = FunctionReturnType<typeof api.bookings.guestEmailDelivery.failed>[number];

const KIND: Record<FailedEmail["kind"], string> = {
  stay_confirmed: "Guest confirmation",
  owner_confirmed: "Owner notice",
  booking_update: "Booking update",
  stay_cancelled: "Cancellation",
  pre_arrival: "Before arrival",
  post_stay: "After the stay",
  notification: "Message to the guest",
};
const kindOf = (row: FailedEmail) => row.message ? MESSAGE_NAMES[row.message] : KIND[row.kind];

/**
 * Sends one ended email again, only to the address it was meant for; the server records who did. When the
 * email may already have arrived, staff confirm they checked the provider's history first.
 */
export function ResendButton({ row }: { row: FailedEmail }) {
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
      setError(errorText(err, "Could not send this email. Try again."));
    } finally {
      setBusy(false);
    }
  }
  if (!row.canResend) return <p className="text-muted-foreground">This email can no longer be sent again.</p>;
  return (
    <>
      <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void sendAgain()}>Send again</Button>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </>
  );
}

export function FailedEmailRow({ row }: { row: FailedEmail }) {
  const linked = useLinkedRow("message", row.id);
  return (
    <li ref={linked} tabIndex={-1} className="space-y-2 rounded-md border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{kindOf(row)}</Badge>
        <span className="min-w-0 break-words font-medium">{row.guestName ?? (row.kind === "notification" ? "Guest no longer on record" : "Deleted booking")}</span>
        {row.checkIn && <span className="text-muted-foreground">Arrives {staffDate(Date.parse(`${row.checkIn}T00:00:00+07:00`))}</span>}
      </div>
      <p className="break-all text-muted-foreground">To {row.recipient} · {staffDateTime(row.endedAt)}</p>
      <p>{row.issue}</p>
      {row.lastResend && <p className="text-muted-foreground">Last sent again by {row.lastResend.by} · {staffDateTime(row.lastResend.at)}</p>}
      <ResendButton row={row} />
    </li>
  );
}
