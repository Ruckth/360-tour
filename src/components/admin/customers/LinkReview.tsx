"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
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

/**
 * Needs review: stays whose guest phone or email matched more than one customer, or a phone and
 * an email that name different customers. Link one, add the guest as a new customer, or leave it
 * unlinked; each choice shows a toast with Undo, which puts the stay back here. Manual
 * Previous/Next pages, as the directory.
 */
export function LinkReview() {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const result = useQuery(api.bookings.guestLinks.linkReviewQueue, { paginationOpts: { numItems: PAGE, cursor: cursors.at(-1) ?? null } });
  const [shown, setShown] = useState<Result | undefined>(result);
  if (result !== undefined && result !== shown) setShown(result);
  const write = useGuestLinks();
  const rows = useRef(new Map<string, HTMLLIElement>());
  const focusAt = useRef<{ index: number; id: Row["_id"] } | null>(null);
  const ids = shown?.page.map((row) => row._id) ?? [];
  // A resolved row leaves the list: focus the row that took its place, or the heading once it's empty.
  useEffect(() => {
    const target = focusAt.current;
    if (!target || ids.includes(target.id)) return;
    focusAt.current = null;
    const next = ids[Math.min(target.index, ids.length - 1)];
    const row = next ? rows.current.get(next) : undefined;
    if (row) row.focus();
    else heading.current?.focus();
  });
  async function resolve(row: Row, task: () => Promise<string | null>) {
    focusAt.current = { index: ids.indexOf(row._id), id: row._id };
    const failed = await task();
    if (failed) focusAt.current = null;
    return failed;
  }

  const first = cursors.length === 1;
  const hasNext = Boolean(shown && !shown.isDone && shown.continueCursor);
  return (
    <div className="grid gap-3 p-3">
      <h2 ref={heading} id={headingId} tabIndex={-1} className="text-sm font-semibold outline-none">Stays to review</h2>
      {shown === undefined ? <SkeletonRows label="Loading stays to review" rows={3} />
        : shown.page.length === 0 && first && !hasNext ? <EmptyState>No stays need review. A stay appears here when its guest&apos;s contact matches more than one customer.</EmptyState>
        : (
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
  row: Row; write: ReturnType<typeof useGuestLinks>; resolve: (row: Row, task: () => Promise<string | null>) => Promise<string | null>; rowRef: (node: HTMLLIElement | null) => void;
}) {
  const [finding, setFinding] = useState(false);
  const guest = row.guest.name;
  const label = `${guest}, ${row.propertyName}, ${stayDates(row)}`;
  const linkTo = (customer: { _id: Row["candidates"][number]["_id"]; name: string; contact?: Row["candidates"][number]["contact"] }) =>
    resolve(row, () => write.link(row._id, row._id, customer._id, row.state, `${guest} linked to ${customer.contact ? customerLabel({ name: customer.name, contact: customer.contact }) : customer.name}.`));
  return (
    <li ref={rowRef} tabIndex={-1} aria-label={label} className="grid gap-2 rounded-lg border border-border p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <span className="font-semibold [overflow-wrap:anywhere]">{guest}</span>
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{[row.guest.phone, row.guest.email].filter(Boolean).join(" · ")}</span>
          <span className="text-xs text-muted-foreground">{row.propertyName} · {stayDates(row)} · {stayStatusText(row)}</span>
        </div>
        <ButtonLink href={bookingPath(row._id)} size="sm" variant="outline" aria-label={`Open booking: ${label}`}>Open booking</ButtonLink>
      </div>
      {row.candidates.length ? null : <p className="text-xs text-muted-foreground">The customers it matched were archived or changed. Choose one, add a new customer, or leave it unlinked.</p>}
      <CandidateList candidates={row.candidates} guestName={guest} disabled={write.busy} onLink={(candidate) => void linkTo(candidate)} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={write.busy} aria-label={`Other or new customer for ${guest}`} onClick={() => setFinding(true)}>Other or new customer…</Button>
        <Button size="sm" variant="ghost" disabled={write.busy} aria-label={`Leave ${guest} unlinked`}
          onClick={() => void resolve(row, () => write.unlink(row._id, row._id, row.state, `${guest} left unlinked.`))}>Leave unlinked</Button>
      </div>
      <RowError text={write.errorFor(row._id)} />
      <FindCustomerDialog open={finding} guest={row.guest} onClose={() => setFinding(false)} onLink={linkTo} />
    </li>
  );
}
