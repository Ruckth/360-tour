"use client";

import { useQueries, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { ChevronLeft, ChevronRight, UserRoundPlus } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EmptyState, pluralize, SearchBox, SkeletonRows, STACKED_TABLE, useDebounced } from "@/components/admin/admin-bulk";
import { SegmentedTabs } from "@/components/admin/SegmentedTabs";
import { formatMoney } from "@/components/admin/labels";
import { useStaffAccess } from "@/components/admin/staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { useResortBusinessDate } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import { looksLikePhone } from "convex/shared/phone";
import { Failure } from "./customer-parts";
import { contactLabel, customerPath, directoryPath, initials, readDirectoryState, REVIEW_PATH, saveDirectoryState, TOUCH, viewPath, type DirectorySort, type ValueView } from "./customer-ui";
import { resortDateLabel, stayStatusLabel } from "./customer-value";
import { TierBadge } from "./TierBadge";
import { clearReviewPage, LinkReview } from "./LinkReview";
import { ChaseQueue } from "./ChaseQueue";
import { chasePath, type ChaseFilter } from "./customer-chase";

const NewCustomerForm = lazy(() => import("./NewCustomerForm"));

type SearchResult = FunctionReturnType<typeof api.pos.customers.listCustomers>;
type ValueResult = FunctionReturnType<typeof api.pos.customerValue.listCustomerValues>;
type Result = SearchResult | ValueResult;
type Row = Result["page"][number];
/** Search (or newest first) over all or archived customers, or one value view or sort. */
type Source = { kind: "search"; query: string; archived: boolean } | { kind: "value"; view: ValueResultView };
type ValueResultView = ValueView | "byLastStay" | "bySpend";

const PAGE_SIZE = 20;
/**
 * "Needs review (3)", "(99+)" from 100 on; just the name while the count loads or is zero. And
 * whether this person sees the VIP view (finance). Either failing only drops it from the tabs.
 */
const TAB_READS = {
  count: { query: api.bookings.guestLinks.linkReviewCount, args: {} },
  access: { query: api.pos.customerValue.customerValueAccess, args: {} },
};
const VIEW_TABS: { value: ValueView; label: string }[] = [{ value: "inHouse", label: "In house" }, { value: "arriving", label: "Arriving" }, { value: "lapsed", label: "Lapsed" }];
const SORT_LABELS: Record<DirectorySort | "newest", string> = { newest: "Newest first", lastStay: "Last stay", spend: "Lifetime spend" };
const EMPTY_VIEW: Record<ValueView, string> = {
  inHouse: "No customers are in house.",
  arriving: "No customers arrive today.",
  lapsed: "No lapsed customers: everyone with a stay has visited in the last year or has one booked.",
  vip: "No VIP customers yet. VIP starts at Gold, ฿75,000 lifetime spend.",
};
const SELECT = "h-10 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring";

function reviewLabel(count: FunctionReturnType<typeof api.bookings.guestLinks.linkReviewCount> | Error | undefined) {
  if (!count || count instanceof Error || !count.count) return "Needs review";
  return `Needs review (${count.more ? "99+" : count.count})`;
}

/**
 * The Customers directory: saved views, search, sorts, and one page of customers at a time.
 * In house, Arriving, Lapsed and VIP list customers by their value row; Needs review lists stays to link.
 */
export function CustomersDirectory({ archived, review = false, chase, view: requested, sort }: { archived: boolean; review?: boolean; chase?: ChaseFilter; view?: ValueView; sort?: DirectorySort }) {
  const router = useRouter();
  const listId = useId();
  const sortId = useId();
  // A failed count or access read only drops it from the tabs; the directory keeps working.
  const { count: reviewCount, access } = useQueries(TAB_READS) as {
    count?: FunctionReturnType<typeof api.bookings.guestLinks.linkReviewCount> | Error;
    access?: FunctionReturnType<typeof api.pos.customerValue.customerValueAccess> | Error;
  };
  const finance = Boolean(access && !(access instanceof Error) && access.finance);
  // VIP shows only once finance access is confirmed; until then the page is All, so a tab is selected and no
  // query is sent that the server would refuse. Without access, a shared VIP link goes to All.
  const view = requested === "vip" && !finance ? undefined : requested;
  const noVip = requested === "vip" && access !== undefined && !finance;
  useEffect(() => { if (noVip) router.replace(viewPath("all")); }, [noVip, router]);
  const owner = useStaffAccess().email ?? "";
  const searchBox = useRef<HTMLDivElement>(null);
  // Coming back from a profile restores this person's last applied search and page for the same view and sort.
  const today = useResortBusinessDate();
  // A value view's or sort's cursors belong to that business date's ranges, so they reset at midnight.
  const dated = view || sort ? today : undefined;
  const [restored] = useState(() => {
    const state = readDirectoryState(owner);
    return state?.archived === archived && state.view === view && state.sort === sort && state.today === dated ? state : null;
  });
  const [query, setQuery] = useState(restored?.search ?? "");
  const [creating, setCreating] = useState<string | null>(null);
  // Under two characters is no search, here as on the server.
  const typed = query.trim().length >= 2 ? query.trim() : "";
  const search = useDebounced(typed);
  const scope = `${archived}:${view ?? ""}:${sort ?? ""}:${dated ?? ""}`;
  const key = `${scope}:${search}`;
  const [paging, setPaging] = useState(() => ({ key: `${scope}:${restored?.search ?? ""}`, cursors: restored?.cursors ?? [null] }));
  // A new search or view starts at page one, so clearing a search never lands back on an old page.
  if (paging.key !== key) setPaging({ key, cursors: [null] });
  const cursors = paging.cursors;
  const hintId = useId();
  useEffect(() => saveDirectoryState({ owner, archived, search, cursors, view, sort, today: dated }), [owner, archived, search, cursors, view, sort, dated]);
  // A value view lists its own index; a search uses search order, so a sort applies to the unsearched All view only.
  const source: Source = view ? { kind: "value", view }
    : !archived && sort && !search ? { kind: "value", view: sort === "spend" ? "bySpend" : "byLastStay" }
    : { kind: "search", query: search, archived };
  const tabs = [
    { value: "all", label: "All" }, ...VIEW_TABS, { value: "chase", label: "To chase" }, ...(finance ? [{ value: "vip", label: "VIP" }] : []),
    { value: "archived", label: "Archived" }, { value: "review", label: reviewLabel(reviewCount) },
  ];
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
            tabs={tabs}
            value={review ? "review" : chase ? "chase" : archived ? "archived" : view ?? "all"}
            controls={listId}
            onValueChange={(next) => router.replace(next === "review" ? REVIEW_PATH : next === "chase" ? chasePath() : next === "archived" ? directoryPath(true) : viewPath(next as ValueView | "all"))}
          />
        </div>
        <Button onClick={() => setCreating(query.trim())}>
          <UserRoundPlus aria-hidden className="size-4" /> New customer
        </Button>
      </div>
      {chase ? (
        <div id={listId}>
          <InlineErrorBoundary resetKey={chase} message="Couldn't load To chase." renderFallback={(retry) => <Failure message="Couldn't load To chase. Check your connection and try again." retry={retry} />}>
            <ChaseQueue filter={chase} />
          </InlineErrorBoundary>
        </div>
      ) : review ? (
        <section id={listId} aria-label="Stays that need review" className="overflow-hidden rounded-xl border border-border bg-card">
          <InlineErrorBoundary resetKey="review" message="Couldn't load stays to review." renderFallback={(retry) => <Failure message="Couldn't load stays to review. Check your connection and try again." retry={() => { clearReviewPage(); retry(); }} />}>
            <LinkReview />
          </InlineErrorBoundary>
        </section>
      ) : <>
      {view ? null : (
        <div className="flex flex-wrap items-start gap-3">
          <div ref={searchBox} className="grid min-w-0 flex-1 basis-64 gap-1">
            <SearchBox value={query} onChange={setQuery} label="Name, phone or email" maxLength={200} className="min-w-0" describedBy={query.trim().length === 1 ? hintId : undefined} />
            {query.trim().length === 1 ? <p id={hintId} className="text-xs text-muted-foreground">Type at least 2 characters to search.</p> : null}
          </div>
          {archived || search ? null : (
            <div className="flex items-center gap-2">
              <label htmlFor={sortId} className="text-sm text-muted-foreground">Sort</label>
              <select id={sortId} className={SELECT} value={sort ?? "newest"} onChange={(event) => router.replace(viewPath("all", event.target.value === "newest" ? undefined : event.target.value as DirectorySort))}>
                {Object.entries(SORT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
          )}
        </div>
      )}
      <section id={listId} aria-label={archived ? "Archived customers" : view ? `${tabs.find((tab) => tab.value === view)?.label ?? ""} customers` : "Customers"} className="overflow-hidden rounded-xl border border-border bg-card">
        <InlineErrorBoundary
          resetKey={key}
          message="Couldn't load customers."
          // A stale saved cursor fails too, so a retry starts again at page one.
          renderFallback={(retry) => <Failure message="Couldn't load customers. Check your connection and try again." retry={() => { setPaging({ key, cursors: [null] }); retry(); }} />}
        >
          <CustomerTable
            // Not keyed by the search: the last results stay on screen, marked busy, while a new search loads.
            key={scope}
            source={source}
            stale={typed !== search}
            today={today}
            cursors={cursors}
            onCursors={(next) => setPaging({ key, cursors: next })}
            empty={
              view ? <EmptyState>{EMPTY_VIEW[view]}</EmptyState> : search.length >= 2 ? (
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
function CustomerTable({ source, stale, today, cursors, onCursors, empty }: {
  /** `stale`: the typed search differs from the one shown (still debouncing), so the rows shown are about to change. */
  source: Source; stale: boolean; today: string; cursors: (string | null)[]; onCursors: (cursors: (string | null)[]) => void; empty: ReactNode;
}) {
  const paginationOpts = { numItems: PAGE_SIZE, cursor: cursors.at(-1) ?? null };
  const searched = useQuery(api.pos.customers.listCustomers, source.kind === "search" ? { query: source.query, archived: source.archived, today, paginationOpts } : "skip");
  const valued = useQuery(api.pos.customerValue.listCustomerValues, source.kind === "value" ? { view: source.view, today, paginationOpts } : "skip");
  const result: Result | undefined = source.kind === "search" ? searched : valued;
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
              <th scope="col" className={STACKED_TABLE.th}>Stay status</th>
              <th scope="col" className={STACKED_TABLE.th}>Last stay</th>
              <th scope="col" className={STACKED_TABLE.th}>Lifetime spend</th>
              <th scope="col" className={STACKED_TABLE.th}><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody className={STACKED_TABLE.body}>
            {shown.page.map((row) => <CustomerRow key={row._id} row={row} today={today} />)}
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
function CustomerRow({ row, today }: { row: Row; today: string }) {
  // Before the first calculation lands (or before the customer has a value row at all) there is nothing to
  // show yet, not ฿0 and no stay. Merged profiles have no value of their own.
  const value = row.value?.counted ? row.value : null;
  const counting = !row.mergedInto && !value;
  const status = stayStatusLabel(value, today);
  return (
    <tr className={cn(STACKED_TABLE.row, "hover:bg-muted/50 max-lg:relative")}>
      <td className={STACKED_TABLE.cell}>
        <div className="flex items-center gap-3">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold">{initials(row.name)}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Link href={customerPath(row._id)} className={cn("inline-flex items-center font-semibold [overflow-wrap:anywhere] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring max-lg:after:absolute max-lg:after:inset-0 max-lg:after:content-['']", TOUCH)}>{row.name}</Link>
              <TierBadge tier={value?.tier} />
              {row.mergedInto ? <Badge variant="muted">Merged</Badge> : null}
            </div>
            <p className="text-sm text-muted-foreground">{contactLabel(row.contact)}</p>
            {/* In the Customer cell, so it stays visible when the row stacks on a phone. */}
            {counting || value?.updating ? <p className="text-xs text-muted-foreground">Updating…</p> : null}
            {row.mergedInto ? <Link href={customerPath(row.mergedInto)} className={cn("inline-flex items-center text-sm font-medium underline underline-offset-4 max-lg:relative max-lg:z-10", TOUCH)}>Open kept customer</Link> : null}
          </div>
        </div>
      </td>
      {/* Merged profiles have no value of their own: it moved to the kept customer. */}
      <td data-label="Stay status" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, !value && "max-lg:hidden")}>
        {status ?? <span className="text-muted-foreground">—</span>}
      </td>
      <td data-label="Last stay" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, !value && "max-lg:hidden")}>
        {value?.lastStay ? resortDateLabel(value.lastStay) : <span className="text-muted-foreground">{value ? "No stay yet" : "—"}</span>}
      </td>
      <td data-label="Lifetime spend" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, "tabular-nums", !value && "max-lg:hidden")}>
        {value ? formatMoney(value.spend) : "—"}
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
