import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { ChevronLeft, ChevronRight, Tags, UserRoundPlus } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { EmptyState, pluralize, SearchBox, SkeletonRows, STACKED_TABLE, useDebounced } from "@/components/admin/admin-bulk";
import { DirectoryFilters } from "./DirectoryFilters";
import { formatMoney } from "@/shared/format";
import { useStaffAccess } from "@/components/admin/staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { TagList } from "@/components/ui/tag-chip";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import type { AppHref } from "@/platform/href";
import { useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { looksLikePhone } from "convex/shared/phone";
import { Failure } from "./customer-parts";
import { contactLabel, customerPath, directoryPath, initials, readDirectoryState, REVIEW_PATH, saveDirectoryState, TOUCH, viewPath, type DirectorySort, type ValueView } from "./customer-ui";
import { resortDateLabel, stayStatusLabel } from "./customer-value";
import { TierBadge } from "./TierBadge";
import { clearReviewPage, LinkReview } from "./LinkReview";
import { ChaseQueue, clearChasePage } from "./ChaseQueue";
import { chasePath, FILTER_LABELS, type ChaseFilter } from "./customer-chase";
import { spendQualifiers } from "./customer-value";
import { useListReturn } from "./useListReturn";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useCustomerLens } from "./use-customer-lens";
import { MANAGE_TAGS_PATH } from "./TagPicker";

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
 * whether this person sees the VIP view (finance). Either failing only drops it from the view options.
 */
const SORT_TEXT: Record<DirectorySort | "newest", string> = {
  newest: "Newest first",
  lastStay: "Sorted by last stay",
  spend: "Sorted by lifetime spend in THB. Amounts marked Incomplete or THB only may be higher.",
};
const VALUE_OPTIONS: { value: ValueView; label: string }[] = [{ value: "inHouse", label: "In house" }, { value: "arriving", label: "Arriving" }, { value: "lapsed", label: "Lapsed" }];
const EMPTY_VIEW: Record<ValueView, string> = {
  inHouse: "No customers are in house.",
  arriving: "No customers arrive today.",
  lapsed: "No lapsed customers: everyone with a stay has visited in the last year or has one booked.",
  vip: "No VIP customers yet. VIP starts at Gold, ฿75,000 lifetime spend.",
};

function reviewLabel(count: FunctionReturnType<typeof api.bookings.guestLinks.linkReviewCount> | undefined) {
  if (!count?.count) return "Needs review";
  return `Needs review (${count.more ? "99+" : count.count})`;
}

/**
 * The Customers directory: saved views, search, sorts, and one page of customers at a time.
 * In house, Arriving, Lapsed and VIP list customers by their value row; Needs review lists stays to link.
 */
type DirectoryProps = { archived: boolean; review?: boolean; chase?: ChaseFilter; view?: ValueView; sort?: DirectorySort };

export function CustomersDirectory({ view: requested, ...props }: DirectoryProps) {
  const router = useRouter();
  // A failed count or access read only drops it from the view options; the directory keeps working.
  const { data: reviewCount } = useQueryStatus(api.bookings.guestLinks.linkReviewCount, {});
  const access = useCustomerLens();
  const finance = Boolean(access.lens?.finance);
  // VIP shows only once finance access is confirmed; until then the page is All, so All is selected and no
  // query is sent that the server would refuse. Without access, a shared VIP link goes to All.
  const view = requested === "vip" && !finance ? undefined : requested;
  const noVip = requested === "vip" && access.status !== "pending" && !finance;
  useEffect(() => { if (noVip) router.replace(viewPath("all"), { onlyWhileOn: "/admin/customers" }); }, [noVip, router]);
  const owner = useStaffAccess().email ?? "";
  const checkingVip = requested === "vip" && access.status === "pending";
  return <Directory key={`${owner}:${checkingVip ? "checking-vip" : "ready"}`} {...props} view={view} owner={owner} reviewCount={reviewCount} finance={finance} tagsView={Boolean(access.lens?.tagsView)} checkingVip={checkingVip} />;
}

function Directory({ archived, review = false, chase, view, sort, owner, reviewCount, finance, tagsView, checkingVip }: DirectoryProps & {
  owner: string;
  reviewCount: FunctionReturnType<typeof api.bookings.guestLinks.linkReviewCount> | undefined;
  finance: boolean;
  tagsView: boolean;
  checkingVip: boolean;
}) {
  const createButton = useRef<HTMLButtonElement>(null);
  const searchBox = useRef<HTMLDivElement>(null);
  const listSection = useRef<HTMLElement>(null);
  // Coming back from a profile restores this person's last applied search and page for the same view and sort.
  const today = useResortBusinessDate();
  const [restored] = useState(() => {
    const state = readDirectoryState(owner, today);
    return state?.archived === archived && state.view === view && state.sort === sort ? state : null;
  });
  const canSearch = !chase && !review && (!view || archived);
  const [query, setQuery] = useState(restored?.search ?? "");
  const [creating, setCreating] = useState<string | null>(null);
  // Under two characters is no search, here as on the server.
  const typed = canSearch && query.trim().length >= 2 ? query.trim() : "";
  const debouncedSearch = useDebounced(typed);
  const search = canSearch ? debouncedSearch : "";
  const scope = `${archived}:${view ?? ""}:${sort ?? ""}:${today}`;
  const key = `${scope}:${search}`;
  const [paging, setPaging] = useState(() => ({ key: `${scope}:${restored?.search ?? ""}`, cursors: restored?.cursors ?? [null] }));
  // A new search or view starts at page one, so clearing a search never lands back on an old page.
  if (paging.key !== key) setPaging({ key, cursors: [null] });
  const cursors = paging.cursors;
  const hintId = useId();
  useEffect(() => {
    if (!chase && !review && !checkingVip) saveDirectoryState({ owner, archived, search, cursors, view, sort, today });
  }, [owner, archived, search, cursors, view, sort, today, chase, review, checkingVip]);
  // A value view lists its own index; a search uses search order, so a sort applies to the unsearched All view only.
  const source: Source = view ? { kind: "value", view }
    : !archived && sort && !search ? { kind: "value", view: sort === "spend" ? "bySpend" : "byLastStay" }
    : { kind: "search", query: search, archived };
  const views = [
    { value: "all", label: "All customers", href: directoryPath(false) },
    ...VALUE_OPTIONS.map((item) => ({ ...item, href: viewPath(item.value) })),
    { value: "chase", label: "To chase", href: chasePath() },
    ...(finance ? [{ value: "vip", label: "VIP", href: viewPath("vip") }] : []),
    { value: "archived", label: "Archived", href: directoryPath(true) },
    { value: "review", label: reviewLabel(reviewCount), href: REVIEW_PATH },
  ];
  const currentView = review ? "review" : chase ? "chase" : archived ? "archived" : view ?? "all";
  const viewLabel = views.find((item) => item.value === currentView)?.label;
  // Where staff are, in words, for the context line and the profile's way back.
  const listHref = chase ? chasePath(chase) : review ? REVIEW_PATH : archived ? directoryPath(true) : viewPath(view ?? "all", view ? undefined : sort);
  const sorted = currentView === "all" && !search ? SORT_TEXT[sort ?? "newest"] : null;
  // Never the search text itself: it can be a phone number or email, and the label shows on the profile.
  const listLabel = canSearch && search ? `${archived ? "Archived" : "Customers"} · search results`
    : currentView === "all" ? (sort ? `All customers · ${sort === "spend" ? "by spend" : "by last stay"}` : "Customers")
    : viewLabel ?? "Customers";
  function clearSearch() {
    setQuery("");
    searchBox.current?.querySelector("input")?.focus();
  }

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-4 sm:px-6">
      <div className="flex items-start gap-2">
        {canSearch ? (
          <div ref={searchBox} className="grid min-w-0 flex-1 gap-1 [&>div]:min-w-0 [&_input]:h-11">
            <SearchBox value={query} onChange={setQuery} label="Search customers by name, phone or email" placeholder="Search customers" maxLength={200} describedBy={query.trim().length === 1 ? hintId : undefined} />
            {query.trim().length === 1 ? <p id={hintId} className="text-xs text-muted-foreground">Type at least 2 characters to search.</p> : null}
          </div>
        ) : <h2 className="flex min-h-11 min-w-0 flex-1 items-center font-semibold">{viewLabel}</h2>}
        <DirectoryFilters views={views} currentView={currentView} canSort={currentView === "all" && !search} sort={sort} chase={chase} />
        {tagsView ? (
          <ButtonLink href={MANAGE_TAGS_PATH} variant="outline" className="h-11 w-11 px-0" title="Manage tags" aria-label="Manage tags">
            <Tags aria-hidden className="size-5" />
          </ButtonLink>
        ) : null}
        <Button ref={createButton} className="h-11 max-sm:w-11 max-sm:px-0" title="New customer" onClick={() => setCreating(canSearch ? query.trim() : "")}>
          <UserRoundPlus aria-hidden className="size-5" /><span className="max-sm:sr-only">New customer</span>
        </Button>
      </div>
      {/* The working views in plain sight (the filter dialog keeps sort and the To chase reason too). */}
      <nav aria-label="Customer views" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {views.map((item) => (
          <Link key={item.value} href={item.href} aria-current={item.value === currentView ? "page" : undefined}
            className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-border bg-card px-3 text-sm whitespace-nowrap hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:border-primary aria-[current=page]:bg-primary aria-[current=page]:font-semibold aria-[current=page]:text-primary-foreground pointer-coarse:min-h-11">
            {item.label}
          </Link>
        ))}
      </nav>
      {/* The list's scope in words: the view's own heading already names the other views. */}
      {canSearch || chase ? (
        <p className="-mt-2 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{chase ? `Reason: ${FILTER_LABELS[chase]}` : search ? `${viewLabel} matching “${search}”` : viewLabel}</span>
          {chase ? " · earliest due first" : sorted ? ` · ${sorted}` : ""}
        </p>
      ) : null}
      {chase ? (
        <InlineErrorBoundary resetKey={chase} message="Couldn't load To chase." renderFallback={(retry) => <Failure message="Couldn't load To chase. Check your connection and try again." retry={() => { clearChasePage(); retry(); }} />}>
          <ChaseQueue key={chase} filter={chase} />
        </InlineErrorBoundary>
      ) : review ? (
        <section aria-label="Stays that need review" className="overflow-hidden rounded-xl border border-border bg-card">
          <InlineErrorBoundary resetKey="review" message="Couldn't load stays to review." renderFallback={(retry) => <Failure message="Couldn't load stays to review. Check your connection and try again." retry={() => { clearReviewPage(); retry(); }} />}>
            <LinkReview />
          </InlineErrorBoundary>
        </section>
      ) : (
        <section ref={listSection} tabIndex={-1} aria-label={archived ? "Archived customers" : view ? `${viewLabel} customers` : "Customers"} className="overflow-hidden rounded-xl border border-border bg-card">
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
              restore={!checkingVip}
              fallback={listSection}
              today={today}
              origin={{ href: listHref, label: listLabel }}
              cursors={cursors}
              onCursors={(next) => setPaging({ key, cursors: next })}
              empty={
                view ? <EmptyState>{EMPTY_VIEW[view]}</EmptyState> : search.length >= 2 ? (
                  <EmptyState action={<Button variant="outline" onClick={clearSearch}>Clear search</Button>}>
                    {`No ${archived ? "archived " : ""}customers match “${search}”.`}
                    {looksLikePhone(search) ? " Enter the full phone number." : ""}
                  </EmptyState>
                ) : archived ? <EmptyState>No archived customers.</EmptyState> : (
                  <EmptyState>
                    No customers yet. Use New customer to add one.
                  </EmptyState>
                )
              }
            />
          </InlineErrorBoundary>
        </section>
      )}
      <Dialog open={creating !== null} onOpenChange={(open) => { if (!open) setCreating(null); }}>
        <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); createButton.current?.focus(); }}>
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
function CustomerTable({ source, stale, restore, fallback, today, origin, cursors, onCursors, empty }: {
  /** `stale`: the typed search differs from the one shown (still debouncing), so the rows shown are about to change. */
  source: Source; stale: boolean; restore: boolean; fallback: RefObject<HTMLElement | null>; today: string; origin: { href: AppHref; label: string }; cursors: (string | null)[]; onCursors: (cursors: (string | null)[]) => void; empty: ReactNode;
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
  const back = useListReturn({ ...origin, ids: !restore || loading || stale ? undefined : shown?.page.map((row) => row._id), container: region, fallback });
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
    <div ref={region} role="group" tabIndex={-1} aria-busy={loading || stale} aria-label="Customer list" inert={loading || stale} className={cn("outline-none", (loading || stale) && "opacity-60")} onClickCapture={restore ? back.onClickCapture : undefined}>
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
        <nav aria-label="Customer pages" className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-3">
          <span className="mr-auto text-xs text-muted-foreground">{loading ? "Loading…" : `Page ${cursors.length}`}</span>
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
  const qualifiers = value ? spendQualifiers(value) : [];
  return (
    <tr data-return-id={row._id} className={cn(STACKED_TABLE.row, "hover:bg-muted/50 max-lg:relative max-sm:grid-cols-3 max-sm:gap-2 max-sm:px-3 max-sm:py-3")}>
      <td className={cn(STACKED_TABLE.cell, "max-sm:col-span-3")}>
        <div className="flex items-center gap-3">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold">{initials(row.name)}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Link data-return-focus href={customerPath(row._id)} className="inline-flex items-center font-semibold [overflow-wrap:anywhere] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring max-lg:after:absolute max-lg:after:inset-0 max-lg:after:content-[''] sm:pointer-coarse:min-h-11">{row.name}</Link>
              <TierBadge tier={value?.tier} />
              {row.mergedInto ? <Badge variant="muted">Merged</Badge> : null}
            </div>
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{contactLabel(row.contact)}</p>
            {/* Two tags and "+N" (Customers redesign PR 2). */}
            <TagList tags={row.tags ?? []} max={2} className="mt-1" />
            {/* In the Customer cell, so it stays visible when the row stacks on a phone. */}
            {counting || value?.updating ? <p className="text-xs text-muted-foreground">Updating…</p> : null}
            {row.mergedInto ? <Link data-return-link href={customerPath(row.mergedInto)} className={cn("inline-flex items-center text-sm font-medium underline underline-offset-4 max-lg:relative max-lg:z-10", TOUCH)}>Open kept customer</Link> : null}
          </div>
          <ChevronRight aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground sm:hidden" />
        </div>
      </td>
      {/* Merged profiles have no value of their own: it moved to the kept customer. */}
      <td data-label="Stay status" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, "max-sm:text-xs", !value && "max-lg:hidden")}>
        {status ?? <span className="text-muted-foreground">—</span>}
      </td>
      <td data-label="Last stay" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, "max-sm:text-xs", !value && "max-lg:hidden")}>
        {value?.lastStay ? resortDateLabel(value.lastStay) : <span className="text-muted-foreground">{value ? "No stay yet" : "—"}</span>}
      </td>
      <td data-label="Lifetime spend" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, "tabular-nums [overflow-wrap:anywhere] max-sm:text-xs", !value && "max-lg:hidden")}>
        {value ? formatMoney(value.spend) : "—"}
        {/* Beside the figure (and so in the stacked phone row): a partial or THB-only total isn't the whole story. */}
        {qualifiers.map((qualifier) => (
          <Badge key={qualifier.label} variant="muted" title={qualifier.why} className="ml-1.5 align-middle font-normal max-lg:relative max-lg:z-10">
            {qualifier.label}<span className="sr-only">: {qualifier.why}</span>
          </Badge>
        ))}
      </td>
      <td className="hidden w-12 px-2 align-middle lg:table-cell">
        {/* Not a tab stop: the name link before it goes to the same place. */}
        <Link data-return-link href={customerPath(row._id)} aria-label={`Open ${row.name}`} tabIndex={-1} className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          <ChevronRight aria-hidden className="size-4" />
        </Link>
      </td>
    </tr>
  );
}
