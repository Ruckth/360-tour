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
import { useStaffAccess } from "@/components/admin/staff-access";
import { useResortBusinessDate } from "@/lib/staff-bookings";
import { CandidateList, customerLabel, FindCustomerDialog, reviewReason, RowError, useGuestLinks } from "./GuestCustomer";
import { useRowFocus } from "./useRowFocus";
import { cn } from "@/lib/utils";

/** The server serves fixed pages of 10 (its per-row contact reads stay bounded). */
const PAGE = 10;
type Result = FunctionReturnType<typeof api.bookings.guestLinks.linkReviewQueue>;
type Row = Result["page"][number];
/** This tab's review page, kept while staff open a booking and come back; another account starts at page one. */
const PAGE_KEY = "admin:customers:review";
/**
 * The saved page, for this account on this Bangkok business date only: cursors belong to the date's
 * two ranges (today or later, earlier), so a new day, or another account, starts at page one.
 */
function readPage(owner: string, today: string): (string | null)[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(PAGE_KEY) ?? "null") as { owner: string; today: string; cursors: (string | null)[] } | null;
    return saved?.owner === owner && saved.today === today && Array.isArray(saved.cursors) && saved.cursors.length ? saved.cursors : [null];
  } catch {
    return [null];
  }
}
/** Forgets the saved page, so a page that can't load (a stale cursor) reopens at page one. */
export function clearReviewPage() {
  try { sessionStorage.removeItem(PAGE_KEY); } catch { /* Nothing kept. */ }
}
function savePage(owner: string, today: string, cursors: (string | null)[]) {
  try { sessionStorage.setItem(PAGE_KEY, JSON.stringify({ owner, today, cursors })); } catch { /* Blocked storage: page one next time. */ }
}

/**
 * Needs review: stays whose guest contact matched more than one customer, a phone and an email
 * that name different customers, or a match that doesn't confirm. Check-in today or later first
 * (soonest first), then earlier stays (newest first). Link
 * one, add the guest as a new customer, or leave it unlinked; each choice shows a toast with Undo,
 * which puts the stay back here. Manual Previous/Next pages, as the directory.
 */
export function LinkReview() {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const owner = useStaffAccess().email ?? "";
  const today = useResortBusinessDate();
  const [paging, setPaging] = useState(() => ({ today, cursors: readPage(owner, today) }));
  // A new business date changes both ranges: start again at page one.
  if (paging.today !== today) setPaging({ today, cursors: [null] });
  const cursors = paging.cursors;
  const setCursors = (next: (string | null)[]) => setPaging({ today, cursors: next });
  useEffect(() => savePage(owner, paging.today, paging.cursors), [owner, paging]);
  const result = useQuery(api.bookings.guestLinks.linkReviewQueue, { today, paginationOpts: { numItems: PAGE, cursor: cursors.at(-1) ?? null } });
  const [shown, setShown] = useState<Result | undefined>(result);
  if (result !== undefined && result !== shown) setShown(result);
  const write = useGuestLinks();
  const focus = useRowFocus(shown?.page.map((row) => row._id) ?? [], heading);
  const loading = result === undefined;
  // Set in the Previous/Next handler, before React re-renders: a click or key press that lands on the
  // old page in between (or while it is still on screen, inert) must not link or unlink its stays.
  const moving = useRef(false);
  useEffect(() => {
    if (loading || !moving.current) return;
    moving.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "nearest" });
  }, [loading, result]);
  const go = (next: (string | null)[]) => { moving.current = true; setCursors(next); };
  // A resolved row leaves the list; Undo puts it back (here, if it is on this page).
  async function resolve(row: Row, task: (onUndone: () => void) => Promise<string | null>) {
    if (moving.current) return null;
    focus.leave(row._id);
    const failed = await task(() => focus.show(row._id));
    if (failed) focus.cancel();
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
          <EmptyState action={<Button variant="outline" onClick={() => go([null])}>Back to the first page</Button>}>No more stays to review on this page.</EmptyState>
        ) : (
          // While another page loads, the old rows stay visible but can't be used (as the directory).
          <ul aria-labelledby={headingId} aria-busy={loading} inert={loading} className={cn("grid gap-3", loading && "opacity-60")}>
            {shown.page.map((row) => (
              <ReviewRow key={row._id} row={row} write={write} resolve={resolve} rowRef={focus.rowRef(row._id)} />
            ))}
          </ul>
        )}
      {!first || hasNext ? (
        <nav aria-label="Review pages" className="flex flex-wrap items-center justify-end gap-2">
          <p role="status" className="mr-auto text-xs text-muted-foreground">{loading ? "Loading stays…" : `Page ${cursors.length}`}</p>
          <Button variant="outline" disabled={first || loading} onClick={() => go(cursors.slice(0, -1))}><ChevronLeft aria-hidden className="size-4" /> Previous</Button>
          <Button variant="outline" disabled={!hasNext || loading} onClick={() => go([...cursors, shown!.continueCursor])}>Next <ChevronRight aria-hidden className="size-4" /></Button>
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
  const opener = useRef<HTMLButtonElement>(null);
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
      <p className="text-xs font-medium">{reviewReason(row.candidates, row.guest.phoneHint)}</p>
      <CandidateList candidates={row.candidates} guestName={guest} disabled={write.busy} onLink={(candidate) => void linkTo(candidate._id)} />
      <div className="flex flex-wrap gap-2">
        <Button ref={opener} size="sm" variant="outline" disabled={write.busy} aria-label={`Other or new customer for ${label}`} onClick={() => setFinding(true)}>Other or new customer…</Button>
        <Button size="sm" variant="ghost" disabled={write.busy} aria-label={`Leave unlinked: ${label}`}
          onClick={() => void resolve(row, (onUndone) => write.unlink(row._id, row.state, `${guest} (${dates}) left unlinked.`, { onUndone }))}>Leave unlinked</Button>
      </div>
      <RowError text={write.errorFor(row._id)} />
      <FindCustomerDialog open={finding} guest={row.guest} opener={opener} onClose={() => setFinding(false)} onLink={(customerId) => linkTo(customerId, false)} />
    </li>
  );
}
