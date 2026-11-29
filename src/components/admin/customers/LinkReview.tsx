"use client";

import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { displayDate } from "@/components/admin/admin-bookings-shared";
import { Button, ButtonLink } from "@/components/ui/button";
import { bookingPath, stayStatusText } from "./customer-stays";
import { CandidateList, FindCustomerDialog, useGuestLinkWrite, WriteMessage } from "./GuestCustomer";

const PAGE = 10;
type Row = FunctionReturnType<typeof api.bookings.guestLinks.linkReviewQueue>["page"][number];

/**
 * Needs review: stays whose guest phone or email matched more than one customer, or a phone and
 * an email that name different customers. Confirm one, add the guest as a new customer, or leave it
 * unlinked. Each choice is final for the contact rule and kept in the stay's link history.
 */
export function LinkReview() {
  const { results, status, loadMore } = usePaginatedQuery(api.bookings.guestLinks.linkReviewQueue, {}, { initialNumItems: PAGE });
  if (status === "LoadingFirstPage") return <SkeletonRows label="Loading stays to review" rows={3} />;
  if (results.length === 0 && status === "Exhausted") return <EmptyState>No stays need review. A stay appears here when its guest&apos;s contact matches more than one customer.</EmptyState>;
  return (
    <div className="grid gap-3 p-3">
      <ul className="grid gap-3">
        {results.map((row) => <ReviewRow key={row._id} row={row} />)}
      </ul>
      {status === "CanLoadMore" || status === "LoadingMore" ? <Button variant="outline" className="justify-self-start" disabled={status === "LoadingMore"} onClick={() => loadMore(PAGE)}>Load more</Button> : null}
    </div>
  );
}

function ReviewRow({ row }: { row: Row }) {
  const write = useGuestLinkWrite();
  const [finding, setFinding] = useState(false);
  return (
    <li className="grid gap-2 rounded-lg border border-border p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <span className="font-semibold [overflow-wrap:anywhere]">{row.guest.name}</span>
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{[row.guest.phone, row.guest.email].filter(Boolean).join(" · ")}</span>
          <span className="text-xs text-muted-foreground">{row.propertyName} · {displayDate(row.checkIn)} → {displayDate(row.checkOut)} · {stayStatusText(row)}</span>
        </div>
        <ButtonLink href={bookingPath(row._id)} size="sm" variant="outline">Open booking</ButtonLink>
      </div>
      {row.candidates.length ? null : <p className="text-xs text-muted-foreground">The customers it matched were archived or changed. Choose one, add a new customer, or leave it unlinked.</p>}
      <CandidateList candidates={row.candidates} disabled={write.pending} onLink={(customerId) => void write.link(row._id, customerId, null)} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={write.pending} onClick={() => setFinding(true)}>Other or new customer…</Button>
        <Button size="sm" variant="ghost" disabled={write.pending} onClick={() => void write.unlink(row._id, null)}>Leave unlinked</Button>
      </div>
      <WriteMessage message={write.message} />
      <FindCustomerDialog open={finding} guest={row.guest} onClose={() => setFinding(false)} onLink={(customerId) => write.link(row._id, customerId, null)} />
    </li>
  );
}
