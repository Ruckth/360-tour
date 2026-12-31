import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { useStaffAccess } from "./staff-access";

/** Runs one action at a time and keeps what went wrong on screen. */
export function useWork(fallback: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await work(); }
    catch (err) { setError(errorText(err, fallback)); }
    finally { setBusy(false); }
  };
  return { busy, error, run };
}

/** Whether this person may change stays, as the server asks: only people with their own list need the switch for it. */
export function useMayBook() {
  const { ownList, customerPermissions } = useStaffAccess();
  return !ownList || !customerPermissions || customerPermissions.includes("book");
}

/** Who may look a guest up by name while booking. The server keeps that to those who book massages: front desk with only the stays types the name. */
export function useFindsGuests() {
  const { capabilities } = useStaffAccess(), mayBook = useMayBook();
  return mayBook && capabilities.operations;
}

/** The guest's name, which the other site doesn't tell: typed once, shown on the calendar and on Today. */
export function SiteStayName({ stayId, name = "", onDone }: { stayId: Id<"icalStays">; name?: string; onDone?: () => void }) {
  const save = useMutation(api.bookings.calendar.siteStays.setName);
  const { busy, error, run } = useWork("Could not save the name.");
  const [value, setValue] = useState(name);
  const id = `site-stay-name-${stayId}`;
  return (
    <form className="grid gap-1.5" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => { await save({ stayId, name: value }); onDone?.(); });
    }}>
      <Label htmlFor={id}>Guest name</Label>
      <div className="flex gap-2">
        <Input id={id} value={value} maxLength={80} autoComplete="off" autoFocus={Boolean(onDone)} onChange={(event) => setValue(event.target.value)} className="min-w-0 flex-1" />
        <Button type="submit" variant="outline" disabled={busy || value.trim() === name}>{busy ? <Spinner className="text-current" /> : null}Save</Button>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </form>
  );
}
