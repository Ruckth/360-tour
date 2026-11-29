"use client";

import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { BedDouble } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { useToast } from "@/components/ui/toast";
import { useResortBusinessDate } from "@/lib/staff-bookings";
import { bookingPath, linkSourceText, stayDates, stayStatusText, stayTiming, type StayRow } from "./customer-stays";
import { contactLabel, customerPath } from "./customer-ui";
import { LINK_TARGET, RowError, useGuestLinks } from "./GuestCustomer";

const PAGE = 10;
type Suggestion = FunctionReturnType<typeof api.bookings.guestLinks.staySuggestions>[number];
type Write = ReturnType<typeof useGuestLinks>;

/**
 * Moves focus to a stay once it is on screen (after a link or an Undo brings it back), or to the
 * row that took an unlinked stay's place, or to the heading when nothing is left.
 */
function useStayFocus(order: Id<"bookings">[], heading: { current: HTMLHeadingElement | null }) {
  const rows = useRef(new Map<Id<"bookings">, HTMLLIElement>());
  const target = useRef<{ show: Id<"bookings"> } | { leave: Id<"bookings">; index: number } | null>(null);
  useEffect(() => {
    const want = target.current;
    if (!want) return;
    if ("show" in want) {
      const row = rows.current.get(want.show);
      if (!row) return;
      target.current = null;
      row.focus();
      return;
    }
    if (order.includes(want.leave)) return;
    target.current = null;
    const next = order[Math.min(want.index, order.length - 1)];
    const row = next ? rows.current.get(next) : undefined;
    if (row) row.focus();
    else heading.current?.focus();
  });
  return {
    rowRef: (id: Id<"bookings">) => (node: HTMLLIElement | null) => { if (node) rows.current.set(id, node); else rows.current.delete(id); },
    show: (id: Id<"bookings">) => { target.current = { show: id }; },
    leave: (id: Id<"bookings">) => { target.current = { leave: id, index: order.indexOf(id) }; },
    cancel: () => { target.current = null; },
  };
}

/**
 * The stays linked to this customer as the staying guest. Money stays out of this list: POS spend
 * (the Money card) never includes stay payments. Upcoming stays come from their own index range,
 * soonest first; stays in progress and past ones from another, latest first.
 * `canLink`: false for archived and merged profiles.
 */
export function CustomerStays({ customerId, canLink, readOnly, toast }: {
  customerId: Id<"customers">; canLink: boolean; readOnly: boolean; toast: ReturnType<typeof useToast>;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [linking, setLinking] = useState(false);
  const write = useGuestLinks(toast);
  const today = useResortBusinessDate();
  const upcoming = usePaginatedQuery(api.bookings.guestLinks.customerStays, { customerId, range: "upcoming", today }, { initialNumItems: PAGE });
  const earlier = usePaginatedQuery(api.bookings.guestLinks.customerStays, { customerId, range: "earlier", today }, { initialNumItems: PAGE });
  const now = earlier.results.filter((stay) => stayTiming(stay, today) === "current");
  const past = earlier.results.filter((stay) => stayTiming(stay, today) !== "current");
  const order = [...now, ...upcoming.results, ...past].map((stay) => stay._id);
  const focus = useStayFocus(order, heading);
  const loading = upcoming.status === "LoadingFirstPage" || earlier.status === "LoadingFirstPage";

  async function remove(stay: StayRow) {
    focus.leave(stay._id);
    const failed = await write.unlink(stay._id, stay.state, `Stay at ${stay.propertyName} (${stayDates(stay)}) unlinked.`, { onUndone: () => focus.show(stay._id) });
    if (failed) focus.cancel();
  }
  const groups = [
    { label: "Staying now", rows: now, more: null },
    { label: "Upcoming", rows: upcoming.results, more: upcoming },
    { label: "Past", rows: past, more: earlier },
  ];
  return (
    <section aria-labelledby={headingId} className="grid content-start gap-3 rounded-xl border border-border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 ref={heading} id={headingId} tabIndex={-1} className="text-lg font-semibold outline-none">Stays</h3>
        {canLink ? <Button variant="outline" onClick={() => setLinking(true)}>Link a stay…</Button> : null}
      </div>
      {loading ? <SkeletonRows label="Loading stays" rows={2} />
        : order.length === 0 && upcoming.status === "Exhausted" && earlier.status === "Exhausted" ? (
          <EmptyState compact>{readOnly ? "No stays left on this profile. They moved to the kept customer." : "No stays linked to this customer yet."}</EmptyState>
        ) : (
          <div className="grid gap-3">
            {groups.map(({ label, rows, more }) => rows.length || more?.status === "CanLoadMore" ? (
              <div key={label} className="grid gap-1">
                <h4 className="admin-eyebrow">{label}</h4>
                <ul className="grid gap-2">
                  {rows.map((stay) => {
                    const name = `${stay.propertyName}, ${stayDates(stay)}`;
                    return (
                      <li key={stay._id} ref={focus.rowRef(stay._id)} tabIndex={-1} aria-label={name}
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
                {more && (more.status === "CanLoadMore" || more.status === "LoadingMore") ? (
                  <Button variant="outline" className="justify-self-start" disabled={more.status === "LoadingMore"} onClick={() => more.loadMore(PAGE)}>Load more {label.toLowerCase()} stays</Button>
                ) : null}
              </div>
            ) : null)}
          </div>
        )}
      <Dialog open={linking} onOpenChange={setLinking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Link a stay</DialogTitle>
            <DialogDescription>Stays whose guest phone or email matches this customer. Link one when this customer is the staying guest.</DialogDescription>
          </DialogHeader>
          {linking ? (
            <InlineErrorBoundary resetKey={customerId} message="Couldn't load matching stays. Try again.">
              <StaySuggestions customerId={customerId} write={write}
                onLinked={(id) => { focus.show(id); setLinking(false); }} onUndone={(id) => focus.show(id)} />
            </InlineErrorBoundary>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/**
 * Matching stays not yet linked to this customer. Taking one from another customer asks first,
 * naming them with their masked contact and who linked it. A successful link closes the dialog,
 * so the page's toast (with Undo) shows, and focus goes to the stay in the list.
 */
function StaySuggestions({ customerId, write, onLinked, onUndone }: {
  customerId: Id<"customers">; write: Write; onLinked: (id: Id<"bookings">) => void; onUndone: (id: Id<"bookings">) => void;
}) {
  const suggestions = useQuery(api.bookings.guestLinks.staySuggestions, { customerId });
  const [confirming, setConfirming] = useState<Id<"bookings"> | null>(null);
  const [error, setError] = useState<{ id: Id<"bookings">; text: string } | null>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const moveButtons = useRef(new Map<Id<"bookings">, HTMLButtonElement>());
  useEffect(() => { if (confirming) confirmButton.current?.focus(); }, [confirming]);
  async function choose(stay: Suggestion) {
    setError(null);
    const failed = await write.link(stay._id, customerId, stay.state,
      () => `Stay at ${stay.propertyName} (${stayDates(stay)}) linked${stay.currentCustomer ? `, moved from ${stay.currentCustomer.name}` : ""}.`,
      { inline: false, onUndone: () => onUndone(stay._id) });
    if (failed) setError({ id: stay._id, text: failed });
    else { setConfirming(null); onLinked(stay._id); }
  }
  function cancel(id: Id<"bookings">) {
    setConfirming(null);
    requestAnimationFrame(() => moveButtons.current.get(id)?.focus());
  }
  if (suggestions === undefined) return <SkeletonRows label="Loading matching stays" rows={2} />;
  if (suggestions.length === 0) {
    return <p className="text-sm text-muted-foreground">No other stays match this customer&apos;s phone or email. To link any other stay, open it in Hotel and choose this customer.</p>;
  }
  return (
    <ul className="grid max-h-96 gap-2 overflow-y-auto">
      {suggestions.map((stay) => {
        const name = `${stay.guestName}, ${stay.propertyName}, ${stayDates(stay)}`;
        const other = stay.currentCustomer;
        return (
          <li key={stay._id} className="grid gap-2 rounded-lg border border-border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="font-medium [overflow-wrap:anywhere]">{stay.guestName} · {stay.propertyName}</span>
                <span className="text-xs text-muted-foreground">{stayDates(stay)} · {stayStatusText(stay)}</span>
                {other ? (
                  <span className="flex flex-wrap items-center gap-x-1 text-xs text-amber-800 dark:text-amber-200">
                    Linked to {other.name} ·
                    <a href={customerPath(other._id)} target="_blank" rel="noreferrer" className={LINK_TARGET} aria-label={`View ${other.name} (opens in a new tab)`}>View</a>
                  </span>
                ) : null}
              </div>
              {confirming === stay._id ? null : (
                <Button ref={(node) => { if (node) moveButtons.current.set(stay._id, node); else moveButtons.current.delete(stay._id); }} size="sm" disabled={write.busy}
                  aria-label={`${other ? "Move here" : "Link"}: ${name}`} onClick={() => (other ? setConfirming(stay._id) : void choose(stay))}>
                  {write.pending === stay._id ? "Linking…" : other ? "Move here…" : "Link"}
                </Button>
              )}
            </div>
            {confirming === stay._id && other ? (
              <div role="group" aria-label="Confirm move" className="grid gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 dark:border-amber-400/40 dark:bg-amber-400/10">
                <p>This stay is linked to {other.name} ({contactLabel(other.contact)}), {linkSourceText(stay.link).toLowerCase()}. Move it to this customer?</p>
                <div className="flex flex-wrap gap-2">
                  <Button ref={confirmButton} size="sm" disabled={write.busy} onClick={() => void choose(stay)}>Move stay</Button>
                  <Button size="sm" variant="outline" onClick={() => cancel(stay._id)}>Cancel</Button>
                </div>
              </div>
            ) : null}
            {error?.id === stay._id ? <p role="alert" className="text-sm text-destructive">{error.text}</p> : null}
          </li>
        );
      })}
    </ul>
  );
}
