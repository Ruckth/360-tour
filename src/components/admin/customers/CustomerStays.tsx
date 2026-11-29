"use client";

import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { BedDouble } from "lucide-react";
import { useId, useRef, useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { displayDate } from "@/components/admin/admin-bookings-shared";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { errorText, useResortBusinessDate } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { bookingPath, linkSourceText, stayStatusText, stayTiming, type StayRow } from "./customer-stays";
import { customerPath, TOUCH } from "./customer-ui";

const PAGE = 10;
const GROUPS = [
  { key: "current", label: "Staying now" },
  { key: "upcoming", label: "Upcoming" },
  { key: "past", label: "Past" },
] as const;

/**
 * The stays linked to this customer as the staying guest, latest check-in first. Money stays out
 * of this list: POS spend (the Money card) never includes stay payments.
 */
export function CustomerStays({ customerId, merged }: { customerId: Id<"customers">; merged: boolean }) {
  const headingId = useId();
  const [linking, setLinking] = useState(false);
  return (
    <section aria-labelledby={headingId} className="grid content-start gap-3 rounded-xl border border-border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-lg font-semibold">Stays</h3>
        {merged ? null : <Button variant="outline" onClick={() => setLinking(true)}>Link a stay…</Button>}
      </div>
      <InlineErrorBoundary resetKey={customerId} message="Couldn't load this customer's stays. Try again.">
        <StayList customerId={customerId} merged={merged} />
      </InlineErrorBoundary>
      <Dialog open={linking} onOpenChange={setLinking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Link a stay</DialogTitle>
            <DialogDescription>Stays whose guest phone or email matches this customer. Link one when this customer is the staying guest.</DialogDescription>
          </DialogHeader>
          {linking ? (
            <InlineErrorBoundary resetKey={customerId} message="Couldn't load matching stays. Try again.">
              <StaySuggestions customerId={customerId} />
            </InlineErrorBoundary>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function StayList({ customerId, merged }: { customerId: Id<"customers">; merged: boolean }) {
  const today = useResortBusinessDate();
  const { results, status, loadMore } = usePaginatedQuery(api.bookings.guestLinks.customerStays, { customerId }, { initialNumItems: PAGE });
  const unlink = useMutation(api.bookings.guestLinks.unlinkGuestCustomer);
  const [pending, setPending] = useState<Id<"bookings"> | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const busy = useRef(false);
  async function remove(stay: StayRow) {
    if (busy.current) return;
    busy.current = true;
    setPending(stay._id);
    setMessage(null);
    try {
      await unlink({ bookingId: stay._id, expectedCustomerId: customerId });
      setMessage({ error: false, text: `Stay at ${stay.propertyName} unlinked. Its history keeps the link.` });
    } catch (error) {
      setMessage({ error: true, text: errorText(error, "Couldn't unlink this stay. Try again.") });
    } finally {
      busy.current = false;
      setPending(null);
    }
  }
  if (status === "LoadingFirstPage") return <SkeletonRows label="Loading stays" rows={2} />;
  const note = message ? <p role={message.error ? "alert" : "status"} className={cn("text-sm", message.error ? "text-destructive" : "text-muted-foreground")}>{message.text}</p> : <p role="status" className="sr-only" />;
  if (results.length === 0 && status === "Exhausted") {
    return <>{note}<EmptyState compact>{merged ? "No stays left on this profile. They moved to the kept customer." : "No stays linked to this customer yet."}</EmptyState></>;
  }
  return (
    <div className="grid gap-3">
      {note}
      {GROUPS.map(({ key, label }) => {
        const rows = results.filter((stay) => stayTiming(stay, today) === key);
        if (!rows.length) return null;
        return (
          <div key={key} className="grid gap-1">
            <h4 className="admin-eyebrow">{label}</h4>
            <ul className="grid gap-2">
              {rows.map((stay) => (
                <li key={stay._id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border p-3 text-sm">
                  <BedDouble aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <span className="font-medium [overflow-wrap:anywhere]">{stay.propertyName} · {displayDate(stay.checkIn)} → {displayDate(stay.checkOut)}</span>
                    <span className="text-xs text-muted-foreground">{stay.nights} {stay.nights === 1 ? "night" : "nights"} · {stayStatusText(stay)} · {linkSourceText(stay.link)}</span>
                  </div>
                  {stay.status === "cancelled" ? <Badge variant="muted">Cancelled</Badge> : null}
                  <div className="flex flex-wrap gap-2">
                    <ButtonLink href={bookingPath(stay._id)} variant="outline" size="sm">Open booking</ButtonLink>
                    {merged ? null : <Button variant="ghost" size="sm" disabled={pending !== null} onClick={() => void remove(stay)}>{pending === stay._id ? "Unlinking…" : "Unlink"}</Button>}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {status === "CanLoadMore" || status === "LoadingMore" ? <Button variant="outline" className="justify-self-start" disabled={status === "LoadingMore"} onClick={() => loadMore(PAGE)}>Load more stays</Button> : null}
    </div>
  );
}

/** Matching stays not yet linked to this customer. A stay linked to someone else says so; linking moves it here. */
function StaySuggestions({ customerId }: { customerId: Id<"customers"> }) {
  const suggestions = useQuery(api.bookings.guestLinks.staySuggestions, { customerId });
  const link = useMutation(api.bookings.guestLinks.linkGuestCustomer);
  const [pending, setPending] = useState<Id<"bookings"> | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const busy = useRef(false);
  async function choose(stay: NonNullable<typeof suggestions>[number]) {
    if (busy.current) return;
    busy.current = true;
    setPending(stay._id);
    setMessage(null);
    try {
      await link({ bookingId: stay._id, customerId, expectedCustomerId: stay.customerId });
      setMessage({ error: false, text: `Stay at ${stay.propertyName} linked.` });
    } catch (error) {
      setMessage({ error: true, text: errorText(error, "Couldn't link this stay. Try again.") });
    } finally {
      busy.current = false;
      setPending(null);
    }
  }
  if (suggestions === undefined) return <SkeletonRows label="Loading matching stays" rows={2} />;
  return (
    <div className="grid gap-2">
      {message ? <p role={message.error ? "alert" : "status"} className={cn("text-sm", message.error ? "text-destructive" : "text-muted-foreground")}>{message.text}</p> : null}
      {suggestions.length === 0 ? (
        <p className="text-sm text-muted-foreground">No other stays match this customer&apos;s phone or email. To link any other stay, open it in Hotel and choose this customer.</p>
      ) : (
        <ul className="grid max-h-96 gap-2 overflow-y-auto">
          {suggestions.map((stay) => (
            <li key={stay._id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3 text-sm">
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="font-medium [overflow-wrap:anywhere]">{stay.guestName} · {stay.propertyName}</span>
                <span className="text-xs text-muted-foreground">{displayDate(stay.checkIn)} → {displayDate(stay.checkOut)} · {stayStatusText(stay)}</span>
                {stay.customerId ? <span className="text-xs text-amber-800 dark:text-amber-200">Linked to another customer · <Link href={customerPath(stay.customerId)} className={cn("underline underline-offset-4", TOUCH)}>View</Link></span> : null}
              </div>
              <Button size="sm" disabled={pending !== null} onClick={() => void choose(stay)}>{pending === stay._id ? "Linking…" : stay.customerId ? "Move here" : "Link"}</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
