"use client";

import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { BedDouble } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { useToast } from "@/components/ui/toast";
import { useResortBusinessDate } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { bookingPath, linkSourceText, stayDates, stayStatusText, stayTiming, type StayRow } from "./customer-stays";
import { customerPath, TOUCH } from "./customer-ui";
import { RowError, useGuestLinks } from "./GuestCustomer";

const PAGE = 10;
const GROUPS = [
  { key: "current", label: "Staying now" },
  { key: "upcoming", label: "Upcoming" },
  { key: "past", label: "Past" },
] as const;
type Suggestion = FunctionReturnType<typeof api.bookings.guestLinks.staySuggestions>[number];

/**
 * The stays linked to this customer as the staying guest. Money stays out of this list: POS spend
 * (the Money card) never includes stay payments. `canLink`: false for archived and merged profiles.
 */
export function CustomerStays({ customerId, canLink, readOnly, toast }: {
  customerId: Id<"customers">; canLink: boolean; readOnly: boolean; toast: ReturnType<typeof useToast>;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [linking, setLinking] = useState(false);
  const write = useGuestLinks(toast);
  return (
    <section aria-labelledby={headingId} className="grid content-start gap-3 rounded-xl border border-border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 ref={heading} id={headingId} tabIndex={-1} className="text-lg font-semibold outline-none">Stays</h3>
        {canLink ? <Button variant="outline" onClick={() => setLinking(true)}>Link a stay…</Button> : null}
      </div>
      <InlineErrorBoundary resetKey={customerId} message="Couldn't load this customer's stays. Try again.">
        <StayList customerId={customerId} readOnly={readOnly} write={write} heading={heading} />
      </InlineErrorBoundary>
      <Dialog open={linking} onOpenChange={setLinking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Link a stay</DialogTitle>
            <DialogDescription>Stays whose guest phone or email matches this customer. Link one when this customer is the staying guest.</DialogDescription>
          </DialogHeader>
          {linking ? (
            <InlineErrorBoundary resetKey={customerId} message="Couldn't load matching stays. Try again.">
              <StaySuggestions customerId={customerId} write={write} />
            </InlineErrorBoundary>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** Groups in board order; upcoming soonest first, the others latest first (the page order). */
function grouped(results: StayRow[], today: string) {
  return GROUPS.map(({ key, label }) => {
    const rows = results.filter((stay) => stayTiming(stay, today) === key);
    return { key, label, rows: key === "upcoming" ? [...rows].sort((a, b) => a.checkIn.localeCompare(b.checkIn)) : rows };
  }).filter((group) => group.rows.length);
}

function StayList({ customerId, readOnly, write, heading }: {
  customerId: Id<"customers">; readOnly: boolean; write: ReturnType<typeof useGuestLinks>; heading: RefObject<HTMLHeadingElement | null>;
}) {
  const today = useResortBusinessDate();
  const { results, status, loadMore } = usePaginatedQuery(api.bookings.guestLinks.customerStays, { customerId }, { initialNumItems: PAGE });
  const groups = grouped(results, today);
  const order = groups.flatMap((group) => group.rows.map((row) => row._id));
  const rows = useRef(new Map<string, HTMLLIElement>());
  // After an unlink the row leaves the list: focus the row that took its place, or the heading.
  const focusAt = useRef<number | null>(null);
  const removed = useRef<Id<"bookings"> | null>(null);
  useEffect(() => {
    if (focusAt.current === null || (removed.current !== null && order.includes(removed.current))) return;
    const id = order[Math.min(focusAt.current, order.length - 1)];
    focusAt.current = null;
    removed.current = null;
    const row = id ? rows.current.get(id) : undefined;
    if (row) row.focus();
    else heading.current?.focus();
  });
  async function remove(stay: StayRow) {
    // Set first: the row can leave the list before the write's promise settles.
    focusAt.current = order.indexOf(stay._id);
    removed.current = stay._id;
    if (await write.unlink(stay._id, stay._id, stay.state, `Stay at ${stay.propertyName} (${stayDates(stay)}) unlinked.`)) focusAt.current = removed.current = null;
  }
  if (status === "LoadingFirstPage") return <SkeletonRows label="Loading stays" rows={2} />;
  if (results.length === 0 && status === "Exhausted") {
    return <EmptyState compact>{readOnly ? "No stays left on this profile. They moved to the kept customer." : "No stays linked to this customer yet."}</EmptyState>;
  }
  return (
    <div className="grid gap-3">
      {groups.map(({ key: group, label, rows: stays }) => (
        <div key={group} className="grid gap-1">
          <h4 className="admin-eyebrow">{label}</h4>
          <ul className="grid gap-2">
            {stays.map((stay) => {
              const name = `${stay.propertyName}, ${stayDates(stay)}`;
              return (
                <li key={stay._id} ref={(node) => { if (node) rows.current.set(stay._id, node); else rows.current.delete(stay._id); }} tabIndex={-1} aria-label={name}
                  className="grid gap-2 rounded-lg border border-border p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <BedDouble aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="font-medium [overflow-wrap:anywhere]">{stay.propertyName} · {stayDates(stay)}</span>
                      <span className="text-xs text-muted-foreground">{stay.nights} {stay.nights === 1 ? "night" : "nights"} · {stayStatusText(stay)} · {linkSourceText(stay.link)}</span>
                    </div>
                    {stay.status === "cancelled" ? <Badge variant="muted">Cancelled</Badge> : null}
                    <div className="flex flex-wrap gap-2">
                      <ButtonLink href={bookingPath(stay._id)} variant="outline" size="sm" aria-label={`Open booking: ${name}`}>Open booking</ButtonLink>
                      {readOnly ? null : <Button variant="ghost" size="sm" disabled={write.busy} aria-label={`Unlink stay: ${name}`} onClick={() => void remove(stay)}>{write.pending === stay._id ? "Unlinking…" : "Unlink"}</Button>}
                    </div>
                  </div>
                  <RowError text={write.errorFor(stay._id)} />
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {status === "CanLoadMore" || status === "LoadingMore" ? <Button variant="outline" className="justify-self-start" disabled={status === "LoadingMore"} onClick={() => loadMore(PAGE)}>Load more stays</Button> : null}
    </div>
  );
}

/** Matching stays not yet linked to this customer. Taking one from another customer asks first, naming them. */
function StaySuggestions({ customerId, write }: { customerId: Id<"customers">; write: ReturnType<typeof useGuestLinks> }) {
  const suggestions = useQuery(api.bookings.guestLinks.staySuggestions, { customerId });
  const [confirming, setConfirming] = useState<Id<"bookings"> | null>(null);
  const choose = (stay: Suggestion) => {
    setConfirming(null);
    void write.link(stay._id, stay._id, customerId, stay.state, `Stay at ${stay.propertyName} (${stayDates(stay)}) linked${stay.currentCustomer ? `, moved from ${stay.currentCustomer.name}` : ""}.`);
  };
  if (suggestions === undefined) return <SkeletonRows label="Loading matching stays" rows={2} />;
  if (suggestions.length === 0) {
    return <p className="text-sm text-muted-foreground">No other stays match this customer&apos;s phone or email. To link any other stay, open it in Hotel and choose this customer.</p>;
  }
  return (
    <ul className="grid max-h-96 gap-2 overflow-y-auto">
      {suggestions.map((stay) => {
        const name = `${stay.guestName}, ${stay.propertyName}, ${stayDates(stay)}`;
        return (
          <li key={stay._id} className="grid gap-2 rounded-lg border border-border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="font-medium [overflow-wrap:anywhere]">{stay.guestName} · {stay.propertyName}</span>
                <span className="text-xs text-muted-foreground">{stayDates(stay)} · {stayStatusText(stay)}</span>
                {stay.currentCustomer ? (
                  <span className="text-xs text-amber-800 dark:text-amber-200">
                    Linked to {stay.currentCustomer.name} · <Link href={customerPath(stay.currentCustomer._id)} className={cn("underline underline-offset-4", TOUCH)} aria-label={`View ${stay.currentCustomer.name}`}>View</Link>
                  </span>
                ) : null}
              </div>
              {confirming === stay._id ? null : (
                <Button size="sm" disabled={write.busy} aria-label={`${stay.currentCustomer ? "Move here" : "Link"}: ${name}`}
                  onClick={() => (stay.currentCustomer ? setConfirming(stay._id) : choose(stay))}>
                  {write.pending === stay._id ? "Linking…" : stay.currentCustomer ? "Move here…" : "Link"}
                </Button>
              )}
            </div>
            {confirming === stay._id && stay.currentCustomer ? (
              <div role="group" aria-label="Confirm move" className="grid gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 dark:border-amber-400/40 dark:bg-amber-400/10">
                <p>This stay is linked to {stay.currentCustomer.name}. Move it to this customer?</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={write.busy} onClick={() => choose(stay)}>Move stay</Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>Cancel</Button>
                </div>
              </div>
            ) : null}
            <RowError text={write.errorFor(stay._id)} />
          </li>
        );
      })}
    </ul>
  );
}
