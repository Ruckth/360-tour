import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { errorText } from "@/shared/format/errors";
import { staffDate } from "@/shared/format/dates";

export function GuestAccountLink({ customerId }: { customerId: Id<"customers"> }) {
  const link = useQuery(api.pos.guestAccount.linkStatus, { customerId });
  const remove = useMutation(api.pos.guestAccount.removeLink);
  const [review, setReview] = useState<Id<"guestAccounts"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const confirming = !!link && review === link.id;

  async function disconnect() {
    if (!review || !confirming || busy) return;
    setBusy(true);
    try {
      await remove({ customerId, expectedBinding: review });
      setReview(null);
      setMessage("Guest sign-in disconnected.");
    } catch (error) {
      setMessage(errorText(error, "Could not disconnect this sign-in."));
    } finally {
      setBusy(false);
    }
  }

  return <div className="grid gap-2 border-b border-border pb-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm">{link === undefined ? "Checking guest sign-in…" : link ? `Guest account connected · ${staffDate(link.linkedAt)}` : "Guest account not connected"}</span>
      {link && !confirming ? <Button size="sm" variant="outline" onClick={() => { setMessage(""); setReview(link.id); }}>Disconnect sign-in</Button> : null}
    </div>
    {confirming ? <div className="grid justify-items-start gap-2">
      <p className="text-sm">Disconnect this guest’s shop sign-in? They can reconnect after verifying a matching email.</p>
      <div className="flex gap-2"><Button disabled={busy} onClick={() => void disconnect()}>Disconnect</Button>
        <Button disabled={busy} variant="outline" onClick={() => setReview(null)}>Keep connected</Button></div>
    </div> : null}
    {message ? <p role="status" className="text-sm">{message}</p> : null}
  </div>;
}
