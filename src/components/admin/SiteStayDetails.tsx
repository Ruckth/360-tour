import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { useConfirm } from "./ConfirmDialog";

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

/** What is known of a stay booked on another site: its reservation there, a name, and its nights once that site dropped it. */
export function SiteStayDetails({ stayId, site }: { stayId: Id<"icalStays">; site: string }) {
  const stay = useQuery(api.bookings.calendar.siteStays.get, { stayId });
  const openLeft = useMutation(api.bookings.calendar.siteStays.openLeft);
  const confirm = useConfirm();
  const { busy, error, run } = useWork("Could not open the nights.");
  if (!stay) return null;
  return (
    <div className="grid gap-4 text-sm">
      {stay.title || stay.link ? (
        <p className="flex flex-wrap items-center gap-x-4 [overflow-wrap:anywhere]">
          {stay.title ? <span>“{stay.title}”</span> : null}
          {stay.link ? <a href={stay.link} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Open on {site}</a> : null}
        </p>
      ) : null}
      <SiteStayName key={stay.guestName} stayId={stayId} name={stay.guestName} />
      {stay.left ? (
        <div className="grid gap-2 rounded-lg border border-amber-500/40 bg-amber-50/70 p-3 dark:bg-amber-400/5">
          <p>{site} no longer lists this stay. The nights are still closed.</p>
          <Button variant="outline" size="sm" className="justify-self-start" disabled={busy} onClick={async () => {
            if (await confirm({ title: "Open these nights?", description: `Check on ${site} first that nobody is staying.`, confirmLabel: "Open the nights" })) await run(() => openLeft({ stayIds: [stayId] }));
          }}>Open the nights</Button>
          {error ? <p role="alert" className="text-destructive">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
