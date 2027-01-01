import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { AppHref } from "@/platform/href";
import Link from "@/platform/link";
import { stayRange } from "../admin-bookings-shared";
import { useConfirm } from "../ConfirmDialog";
import { useMayBook } from "../may-book";
import { useWork } from "../SiteStayDetails";
import { AddGuest } from "./AddGuest";
import type { GuestAdded } from "./use-guest-added";

/**
 * What is known of a stay booked on another site: its reservation there, the guests staff added to it, and a way to open
 * its nights by hand. "Add guest" makes a booking of it (`onAdded`). Only the hotel calendar opens it: Today and the villa
 * page, which share the rest (SiteStayDetails), don't carry its form.
 */
export function ImportedStay({ stayId, site, onAdded }: { stayId: Id<"icalStays">; site: string; onAdded: (added: GuestAdded) => void }) {
  const stay = useQuery(api.bookings.calendar.siteStays.get, { stayId });
  const openStays = useMutation(api.bookings.calendar.siteStays.openStays);
  const mayBook = useMayBook();
  const confirm = useConfirm();
  const { busy, error, run } = useWork("Could not open the nights.");
  const [adding, setAdding] = useState(false);
  if (!stay) return null;
  if (adding && stay.free) return <AddGuest stayId={stayId} site={site} name={stay.guests.length ? "" : stay.guestName} free={stay.free} joins={stay.joins} maxGuests={stay.maxGuests} onAdded={onAdded} />;
  return (
    <div className="grid gap-4 text-sm">
      {stay.title || stay.link ? (
        <p className="flex flex-wrap items-center gap-x-4 [overflow-wrap:anywhere]">
          {stay.title ? <span>“{stay.title}”</span> : null}
          {stay.link ? <a href={stay.link} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Open on {site}</a> : null}
        </p>
      ) : null}
      {stay.guests.map((guest) => (
        <p key={guest.bookingId} className="[overflow-wrap:anywhere]">
          Guest: <Link href={`/admin/hotel?booking=${encodeURIComponent(guest.bookingId)}` as AppHref} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">{guest.name}</Link>, {stayRange(guest)}{guest.villa ? `, in ${guest.villa}` : ""}
        </p>
      ))}
      {stay.guestName && !stay.guests.length ? <p>Guest: {stay.guestName}</p> : null}
      {mayBook && stay.free ? <Button className="justify-self-start" onClick={() => setAdding(true)}>{stay.guests.length ? "Add the next guest" : "Add guest"}</Button> : null}
      {stay.left ? <p>{site} dropped this stay.</p> : null}
      {stay.opened ? <p role="status" className="font-medium">Opened by hand. To close these nights again, block the dates.</p> : mayBook && (stay.left || !stay.guests.length) ? (
        <div className="grid gap-2">
          <Button variant="ghost" size="sm" className="-ms-2 min-h-11 justify-self-start px-2" disabled={busy} onClick={async () => {
            if (await confirm({
              title: "Open these nights here?",
              description: `${stay.left ? "" : `${site} still lists them. `}Check there first that nobody booked them. To close them again, block the dates.${stay.joins ? ` ${site} may also close them again when a night next to them is booked.` : ""}`,
              confirmLabel: "Open the nights", destructive: !stay.left,
            })) await run(() => openStays({ stayIds: [stayId], onlyLeft: stay.left }));
          }}>Open the nights</Button>
          {error ? <p role="alert" className="text-destructive">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
