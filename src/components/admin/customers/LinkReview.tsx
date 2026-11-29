"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { Button, ButtonLink } from "@/components/ui/button";
import { Toast } from "@/components/ui/toast";
import { bookingPath, stayDates, stayStatusText } from "./customer-stays";
import { CandidateList, customerLabel, FindCustomerDialog, RowError, useGuestLinks } from "./GuestCustomer";

/** The server serves fixed pages of 10 (its per-row contact reads stay bounded). */
const PAGE = 10;
type Result = FunctionReturnType<typeof api.bookings.guestLinks.linkReviewQueue>;
type Row = Result["page"][number];
type Focus = { leave: Id<"bookings">; index: number } | { show: Id<"bookings"> };

/**
 * Needs review: stays whose guest contact matched more than one customer, a phone and an email
 * that name different customers, or a match that doesn't confirm. Soonest check-in first. Link
 * one, add the guest as a new customer, or leave it unlinked; each choice shows a toast with Undo,
 * which puts the stay back here. Manual Previous/Next pages, as the directory.
 */
export function LinkReview() {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const result = useQuery(api.bookings.guestLinks.linkReviewQueue, { paginationOpts: { numItems: PAGE, cursor: cursors.at(-1) ?? null } });
  const [shown, setShown] = useState<Result | undefined>(result);
  if (result !== undefined && result !== shown) setShown(result);
  const write = useGuestLinks();
  const rows = useRef(new Map<Id<"bookings">, HTMLLIElement>());
  const focusAt = useRef<Focus | null>(null);
  const ids = shown?.page.map((row) => row._id) ?? [];
  // A resolved row leaves the list: focus the row that took its place, or the heading once it's
  // empty. After Undo, the stay comes back: focus it if it is on this page, else the heading.
  useEffect(() => {
    const target = focusAt.current;
    if (!target) return;
    if ("leave" in target) {
      if (ids.includes(target.leave)) return;
      focusAt.current = null;
      const next = ids[Math.min(target.index, ids.length - 1)];
      const row = next ? rows.current.get(next) : undefined;
      if (row) row.focus();
      else heading.current?.focus();
      return;
    }
    focusAt.current = null;
    const row = rows.current.get(target.show);
    if (row) row.focus();
    else heading.current?.focus();
  });
  async function resolve(row: Row, task: (onUndone: () => void) => Promise<string | null>) {
    focusAt.current = { leave: row._id, index: ids.indexOf(row._id) };
    const failed = await task(() => { focusAt.current = { show: row._id }; });
    if (failed) focusAt.current = null;
    return failed;
  }

  const first = cursors.length === 1;
  const hasNext = Boolean(shown && !shown.isDone && shown.continueCursor);
  return (
    <div className="grid gap-3 p-3">
      <h2 ref={heading} id={headingId} tabIndex={-1} className="text-sm font-semibold outline-none">Stays to review</h2>
      {shown === undefined ? <SkeletonRows label="Loading stays to review" rows={3} />
        : shown.page.length === 0 && first && !hasNext ? <EmptyState>No stays need review. A stay appears here when its guest&apos;s contact matches more than one customer or doesn&apos;t confirm a match.</EmptyState>
        : shown.page.length === 0 && !hasNext ? (
          <EmptyState action={<Button variant="outline" onClick={() => setCursors([null])}>Back to the first page</Button>}>No more stays to review on this page.</EmptyState>
        ) : (
          <ul aria-labelledby={headingId} aria-busy={result === undefined} className="grid gap-3">
            {shown.page.map((row) => (
              <ReviewRow key={row._id} row={row} write={write} resolve={resolve}
                rowRef={(node) => { if (node) rows.current.set(row._id, node); else rows.current.delete(row._id); }} />
            ))}
          </ul>
        )}
      {!first || hasNext ? (
        <nav aria-label="Review pages" className="flex justify-end gap-2">
          <Button variant="outline" disabled={first || result === undefined} onClick={() => setCursors(cursors.slice(0, -1))}><ChevronLeft aria-hidden className="size-4" /> Previous</Button>
          <Button variant="outline" disabled={!hasNext || result === undefined} onClick={() => setCursors([...cursors, shown!.continueCursor])}>Next <ChevronRight aria-hidden className="size-4" /></Button>
        </nav>
      ) : null}
      <Toast {...write.toast} />
    </div>
  );
}

function ReviewRow({ row, write, resolve, rowRef }: {
  row: Row; write: ReturnType<typeof useGuestLinks>; resolve: (row: Row, task: (onUndone: () => void) => Promise<string | null>) => Promise<string | null>; rowRef: (node: HTMLLIElement | null) => void;
}) {
  const [finding, setFinding] = useState(false);
  const guest = row.guest.name;
  const dates = stayDates(row);
  const label = `${guest}, ${row.propertyName}, ${dates}`;
  const linkTo = (customerId: Id<"customers">, inline = true) => resolve(row, (onUndone) =>
    write.link(row._id, customerId, row.state, (customer) => `${guest} (${dates}) linked to ${customerLabel(customer)}.`, { inline, onUndone }));
  return (
    <li ref={rowRef} tabIndex={-1} aria-label={label} className="grid gap-2 rounded-lg border border-border p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <span className="font-semibold [overflow-wrap:anywhere]">{guest} · {dates}</span>
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{[row.guest.phone, row.guest.email].filter(Boolean).join(" · ")}</span>
          <span className="text-xs text-muted-foreground">{row.propertyName} · {stayStatusText(row)}</span>
        </div>
        <ButtonLink href={bookingPath(row._id)} size="sm" variant="outline" aria-label={`Open booking: ${label}`}>Open booking</ButtonLink>
      </div>
      {row.candidates.length ? null : <p className="text-xs text-muted-foreground">The customers it matched were archived or changed. Choose one, add a new customer, or leave it unlinked.</p>}
      <CandidateList candidates={row.candidates} guestName={guest} disabled={write.busy} onLink={(candidate) => void linkTo(candidate._id)} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={write.busy} aria-label={`Other or new customer for ${label}`} onClick={() => setFinding(true)}>Other or new customer…</Button>
        <Button size="sm" variant="ghost" disabled={write.busy} aria-label={`Leave unlinked: ${label}`}
          onClick={() => void resolve(row, (onUndone) => write.unlink(row._id, row.state, `${guest} (${dates}) left unlinked.`, { onUndone }))}>Leave unlinked</Button>
      </div>
      <RowError text={write.errorFor(row._id)} />
      <FindCustomerDialog open={finding} guest={row.guest} onClose={() => setFinding(false)} onLink={(customerId) => linkTo(customerId, false)} />
    </li>
  );
}
