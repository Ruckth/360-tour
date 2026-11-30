"use client";

import { useQueries, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { ChevronLeft, ChevronRight, UserRoundPlus } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EmptyState, pluralize, SearchBox, SkeletonRows, STACKED_TABLE, useDebounced } from "@/components/admin/admin-bulk";
import { SegmentedTabs } from "@/components/admin/SegmentedTabs";
import { useStaffAccess } from "@/components/admin/staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { staffDate } from "@/lib/staff-time";
import { cn } from "@/lib/utils";
import { looksLikePhone } from "convex/shared/phone";
import { Failure } from "./customer-parts";
import { contactLabel, customerPath, directoryPath, initials, readDirectoryState, REVIEW_PATH, saveDirectoryState, TOUCH } from "./customer-ui";
import { clearReviewPage, LinkReview } from "./LinkReview";

const NewCustomerForm = lazy(() => import("./NewCustomerForm"));

type Result = FunctionReturnType<typeof api.pos.customers.listCustomers>;
type Row = Result["page"][number];

const PAGE_SIZE = 20;
/** "Needs review (3)", "(99+)" from 100 on; just the name while the count loads or is zero. */
const REVIEW_COUNT = { count: { query: api.bookings.guestLinks.linkReviewCount, args: {} } };

function reviewLabel(count: FunctionReturnType<typeof api.bookings.guestLinks.linkReviewCount> | Error | undefined) {
  if (!count || count instanceof Error || !count.count) return "Needs review";
  return `Needs review (${count.more ? "99+" : count.count})`;
}

/** The Customers directory: saved views, search, and one page of customers at a time; Needs review lists stays to link. */
export function CustomersDirectory({ archived, review = false }: { archived: boolean; review?: boolean }) {
  const router = useRouter();
  const listId = useId();
  // A failed count only drops it from the tab; the directory keeps working.
  const { count: reviewCount } = useQueries(REVIEW_COUNT) as { count?: FunctionReturnType<typeof api.bookings.guestLinks.linkReviewCount> | Error };
  const owner = useStaffAccess().email ?? "";
  const searchBox = useRef<HTMLDivElement>(null);
  // Coming back from a profile restores this person's last applied search and page for the same view.
  const [restored] = useState(() => { const state = readDirectoryState(owner); return state?.archived === archived ? state : null; });
  const [query, setQuery] = useState(restored?.search ?? "");
  const [creating, setCreating] = useState<string | null>(null);
  // Under two characters is no search, here as on the server.
  const typed = query.trim().length >= 2 ? query.trim() : "";
  const search = useDebounced(typed);
  const key = `${archived}:${search}`;
  const [paging, setPaging] = useState(() => ({ key: `${archived}:${restored?.search ?? ""}`, cursors: restored?.cursors ?? [null] }));
  // A new search or view starts at page one, so clearing a search never lands back on an old page.
  if (paging.key !== key) setPaging({ key, cursors: [null] });
  const cursors = paging.cursors;
  const hintId = useId();
  useEffect(() => saveDirectoryState({ owner, archived, search, cursors }), [owner, archived, search, cursors]);
  function clearSearch() {
    setQuery("");
    searchBox.current?.querySelector("input")?.focus();
  }

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <SegmentedTabs
            label="Saved views"
            tabs={[{ value: "all", label: "All" }, { value: "archived", label: "Archived" }, { value: "review", label: reviewLabel(reviewCount) }]}
            value={review ? "review" : archived ? "archived" : "all"}
            controls={listId}
            onValueChange={(view) => router.replace(view === "review" ? REVIEW_PATH : directoryPath(view === "archived"))}
          />
        </div>
        <Button onClick={() => setCreating(query.trim())}>
          <UserRoundPlus aria-hidden className="size-4" /> New customer
        </Button>
      </div>
      {review ? (
        <section id={listId} aria-label="Stays that need review" className="overflow-hidden rounded-xl border border-border bg-card">
          <InlineErrorBoundary resetKey="review" message="Couldn't load stays to review." renderFallback={(retry) => <Failure message="Couldn't load stays to review. Check your connection and try again." retry={() => { clearReviewPage(); retry(); }} />}>
            <LinkReview />
          </InlineErrorBoundary>
        </section>
      ) : <>
      <div ref={searchBox} className="grid gap-1">
        <SearchBox value={query} onChange={setQuery} label="Name, phone or email" maxLength={200} className="min-w-0" describedBy={query.trim().length === 1 ? hintId : undefined} />
        {query.trim().length === 1 ? <p id={hintId} className="text-xs text-muted-foreground">Type at least 2 characters to search.</p> : null}
      </div>
      <section id={listId} aria-label={archived ? "Archived customers" : "Customers"} className="overflow-hidden rounded-xl border border-border bg-card">
        <InlineErrorBoundary
          resetKey={key}
          message="Couldn't load customers."
          // A stale saved cursor fails too, so a retry starts again at page one.
          renderFallback={(retry) => <Failure message="Couldn't load customers. Check your connection and try again." retry={() => { setPaging({ key, cursors: [null] }); retry(); }} />}
        >
          <CustomerTable
            // Not keyed by the search: the last results stay on screen, marked busy, while a new search loads.
            key={String(archived)}
            query={search}
            stale={typed !== search}
            archived={archived}
            cursors={cursors}
            onCursors={(next) => setPaging({ key, cursors: next })}
            empty={
              search.length >= 2 ? (
                <EmptyState action={<div className="flex flex-wrap justify-center gap-2">
                  {archived ? null : <Button className="h-auto min-h-10 whitespace-normal [overflow-wrap:anywhere]" onClick={() => setCreating(search)}>Add “{search}” as new customer</Button>}
                  <Button variant="outline" onClick={clearSearch}>Clear search</Button>
                </div>}>
                  {`No ${archived ? "archived " : ""}customers match “${search}”.`}
                  {looksLikePhone(search) ? " Enter the full phone number." : ""}
                </EmptyState>
              ) : archived ? <EmptyState>No archived customers.</EmptyState> : (
                <EmptyState action={<Button onClick={() => setCreating("")}><UserRoundPlus aria-hidden className="size-4" /> New customer</Button>}>
                  No customers yet. Add one here, or at Checkout.
                </EmptyState>
              )
            }
          />
        </InlineErrorBoundary>
      </section>
      </>}
      <Dialog open={creating !== null} onOpenChange={(open) => { if (!open) setCreating(null); }}>
        <DialogContent>
          {creating !== null ? (
            <Suspense fallback={<><DialogTitle className="sr-only">New customer</DialogTitle><Spinner label="Loading form" /></>}>
              <NewCustomerForm query={creating} onCancel={() => setCreating(null)} />
            </Suspense>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Previous and Next move through a stack of cursors. The current page stays on screen, marked
 * busy, while the next one loads; then the list takes focus and scrolls to its top.
 */
function CustomerTable({ query, stale, archived, cursors, onCursors, empty }: {
  /** `stale`: the typed search differs from `query` (still debouncing), so the rows shown are about to change. */
  query: string; stale: boolean; archived: boolean; cursors: (string | null)[]; onCursors: (cursors: (string | null)[]) => void; empty: ReactNode;
}) {
  const result = useQuery(api.pos.customers.listCustomers, { query, archived, paginationOpts: { numItems: PAGE_SIZE, cursor: cursors.at(-1) ?? null } });
  const [shown, setShown] = useState<Result | undefined>(result);
  if (result !== undefined && result !== shown) setShown(result);
  const region = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (result === undefined || !moved.current) return;
    moved.current = false;
    region.current?.focus({ preventScroll: true });
    region.current?.scrollIntoView?.({ block: "start" });
  }, [result]);
  const go = (next: (string | null)[]) => { moved.current = true; onCursors(next); };

  const loading = result === undefined;
  // Nothing worth keeping on screen: show loading rather than an empty state for the old search.
  // One live region, kept in every state (skeleton, empty, list), announcing the result once it is in.
  const status = <p role="status" className="sr-only">{loading || !shown ? "" : pluralize(shown.page.length, "customer") + (shown.isDone ? "" : " on this page")}</p>;
  if (shown === undefined || (loading && shown.page.length === 0)) return <>{status}<SkeletonRows label="Loading customers" rows={6} /></>;
  const first = cursors.length === 1;
  const hasNext = !shown.isDone && Boolean(shown.continueCursor);
  if (shown.page.length === 0 && first && !hasNext) return <>{status}{empty}</>;
  return (<>
    {/* Outside the list: an inert region is hidden from screen readers, and this must be heard. */}
    {status}
    {/* While the next page or search loads, the old rows stay visible but can't be used. */}
    <div ref={region} role="group" tabIndex={-1} aria-busy={loading || stale} aria-label="Customer list" inert={loading || stale} className={cn("outline-none", (loading || stale) && "opacity-60")}>
      {shown.page.length === 0 ? (
        // Archived name pages are filtered after reading, so a page can be empty with more after it.
        <EmptyState>{hasNext ? "No matches on this page. Try the next page." : "No matches on this page. Go back a page."}</EmptyState>
      ) : (
        <table className={STACKED_TABLE.table}>
          <thead className={STACKED_TABLE.head}>
            <tr>
              <th scope="col" className={STACKED_TABLE.th}>Customer</th>
              <th scope="col" className={STACKED_TABLE.th}>Last order</th>
              <th scope="col" className={STACKED_TABLE.th}><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody className={STACKED_TABLE.body}>
            {shown.page.map((row) => <CustomerRow key={row._id} row={row} />)}
          </tbody>
        </table>
      )}
      {!first || hasNext ? (
        <nav aria-label="Customer pages" className="flex justify-end gap-2 border-t border-border p-3">
          <Button variant="outline" disabled={first || loading} onClick={() => go(cursors.slice(0, -1))}>
            <ChevronLeft aria-hidden className="size-4" /> Previous
          </Button>
          <Button variant="outline" disabled={!hasNext || loading} onClick={() => go([...cursors, shown.continueCursor])}>
            Next <ChevronRight aria-hidden className="size-4" />
          </Button>
        </nav>
      ) : null}
    </div>
  </>);
}

/**
 * A customer row. Below lg the row is a grid card, so the name link stretches over the whole card;
 * at lg it is a real table row, which Safari won't position (WebKit 240961), so the name and a
 * chevron cell are the links and the overlay never applies.
 */
function CustomerRow({ row }: { row: Row }) {
  return (
    <tr className={cn(STACKED_TABLE.row, "hover:bg-muted/50 max-lg:relative")}>
      <td className={STACKED_TABLE.cell}>
        <div className="flex items-center gap-3">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold">{initials(row.name)}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Link href={customerPath(row._id)} className={cn("inline-flex items-center font-semibold [overflow-wrap:anywhere] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring max-lg:after:absolute max-lg:after:inset-0 max-lg:after:content-['']", TOUCH)}>{row.name}</Link>
              {row.mergedInto ? <Badge variant="muted">Merged</Badge> : null}
            </div>
            <p className="text-sm text-muted-foreground">{contactLabel(row.contact)}</p>
            {row.mergedInto ? <Link href={customerPath(row.mergedInto)} className={cn("inline-flex items-center text-sm font-medium underline underline-offset-4 max-lg:relative max-lg:z-10", TOUCH)}>Open kept customer</Link> : null}
          </div>
        </div>
      </td>
      <td data-label="Last order" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, row.mergedInto && "max-lg:hidden")}>
        {row.mergedInto ? "—" : row.lastOrderAt === null ? <span className="text-muted-foreground">No orders</span> : staffDate(row.lastOrderAt)}
      </td>
      <td className="hidden w-12 px-2 align-middle lg:table-cell">
        {/* Not a tab stop: the name link before it goes to the same place. */}
        <Link href={customerPath(row._id)} aria-label={`Open ${row.name}`} tabIndex={-1} className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          <ChevronRight aria-hidden className="size-4" />
        </Link>
      </td>
    </tr>
  );
}
