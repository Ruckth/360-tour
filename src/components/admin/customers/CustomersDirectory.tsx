import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { ChevronLeft, ChevronRight, Tags, UserRoundPlus } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { BulkActionBar, EmptyState, pluralize, SelectCheckbox, SkeletonRows, STACKED_TABLE, useDebounced, useSelection } from "@/components/admin/admin-bulk";
import { MoreMenu } from "@/components/ui/more-menu";
import { Toast, useToast } from "@/components/ui/toast";
import { useMutation } from "convex/react";
import type { Id } from "convex/_generated/dataModel";
import { DirectoryFilters } from "./DirectoryFilters";
import { formatMoney } from "@/shared/format";
import { useStaffAccess } from "@/components/admin/staff-access";
import { lazySheet } from "@/components/admin/lazy-sheet";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { TagList } from "@/components/ui/tag-chip";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import Link from "@/platform/link";
import { closeAddressPanel } from "@/platform/address-panel";
import { useRouter } from "@/platform/navigation";
import type { AppHref } from "@/platform/href";
import { errorText, refusalData } from "@/shared/format/errors";
import { useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { looksLikePhone } from "convex/shared/phoneText";
import { Failure } from "./customer-parts";
import { useOpenNewFromLink } from "@/components/admin/use-open-from-link";
import { contactLabel, customerPath, directoryPath, DIRECTORY_SORTS, initials, readDirectoryState, REVIEW_PATH, saveDirectoryState, saveOrigin, TOUCH, viewPath, NOT_BACK, notBackPath, type ChaseFilter, type DirectorySort, type ValueView } from "./customer-ui";
import { CUSTOMERS_PAGE, allowedFilters, filtersKey, hasUrlFilters, serverFilters, withFilters, type UrlFilters } from "./customer-filters";
import { CustomerSearch } from "./CustomerSearch";
import { DirectoryFilterBar, SortMenu } from "./DirectoryFilterBar";
import { FILTER_SCAN, filterSource, SEARCH_CHECKED } from "convex/shared/customerFilters";
import type { DirectoryFilters as ServerFilters } from "convex/shared/customerFilters";
import { resortDateLabel, stayStatusLabel } from "./customer-value";
import { TierBadge } from "./TierBadge";
import { clearReviewPage, LinkReview } from "./LinkReview";
import { ChaseQueue, clearChasePage } from "./ChaseQueue";
import { chasePath, FILTER_LABELS } from "./customer-chase";
import { spendQualifiers } from "./customer-value";
import { useListReturn } from "./useListReturn";
import { useKeptQuery, useKeptQueryStatus } from "@/shared/convex/kept-queries";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useCustomerLens } from "./use-customer-lens";
import { useForToday } from "./use-for-today";
import { MANAGE_TAGS_PATH, TagPicker, type PickedTag } from "./TagPicker";
import { withSearch } from "@/platform/href";
import { around } from "@/components/admin/RecordSteps";
import { useSearchShortcut } from "@/components/admin/use-search-shortcut";

const NewCustomerForm = lazy(() => import("./NewCustomerForm"));
const CustomerQuickView = lazySheet(() => import("./CustomerQuickView").then((m) => m.CustomerQuickView));

/** As the server: how many ticked customers one tap may tag. */
const BULK_TAG = 100;

type SearchResult = FunctionReturnType<typeof api.pos.customers.listCustomers>;
type ValueResult = FunctionReturnType<typeof api.pos.customerValue.listCustomerValues>;
type Result = SearchResult | ValueResult;
type Row = Result["page"][number];
/** Search (or newest first) over all or archived customers, or one value view or sort. */
type Source = { kind: "search"; query: string; archived: boolean } | { kind: "value"; view: ValueResultView; quietMonths?: 3 | 6 };
type ValueResultView = ValueView | "byLastStay" | "bySpend";

/**
 * "Needs review (3)", "(99+)" from 100 on; just the name while the count loads or is zero. And
 * whether this person sees the VIP view (finance). Either failing only drops it from the view options.
 */
const SORT_TEXT: Record<DirectorySort | "newest", string> = {
  newest: "Newest first",
  lastStay: "Sorted by last stay",
  spend: "Sorted by lifetime spend in THB. Amounts marked Incomplete or THB only may be higher.",
};
const VALUE_OPTIONS: { value: ValueView; label: string }[] = [{ value: "inHouse", label: "In house" }, { value: "arriving", label: "Arriving" }, { value: "lapsed", label: "Not back in" }];
const EMPTY_VIEW: Record<ValueView, string> = {
  inHouse: "No customers are in house.",
  arriving: "No customers arrive today.",
  lapsed: "Nobody has been away that long with nothing booked.",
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
type DirectoryProps = { archived: boolean; review?: boolean; chase?: ChaseFilter; view?: ValueView; months?: 3 | 6; sort?: DirectorySort; filters?: UrlFilters; qv?: string };

const sameFilters = (a: UrlFilters | undefined, b: UrlFilters | undefined) => filtersKey(a) === filtersKey(b);

export function CustomersDirectory({ view: requested, filters: requestedFilters, ...props }: DirectoryProps) {
  const router = useRouter();
  const staff = useStaffAccess();
  // Only someone with their own list gets here without company scope: they find today's customers, or
  // everyone with `openAll`, and none of the company-wide queues (To chase, Archived, Needs review).
  const companyWide = staff.companyScope;
  const reach: Reach = companyWide ? "company" : staff.customerPermissions?.includes("openAll") ? "everyone" : "today";
  // A failed count or access read only drops it from the view options; the directory keeps working.
  const { data: reviewCount } = useKeptQueryStatus(api.bookings.guestLinks.linkReviewCount, companyWide ? {} : "skip");
  const access = useCustomerLens();
  const finance = Boolean(access.lens?.finance);
  // VIP shows only once finance access is confirmed; until then the page is All, so All is selected and no
  // query is sent that the server would refuse. Without access, a shared VIP link goes to All.
  const view = requested === "vip" && !finance ? undefined : requested;
  const noVip = requested === "vip" && access.status !== "pending" && !finance;
  useEffect(() => { if (noVip) router.replace(viewPath("all"), { onlyWhileOn: "/admin/customers" }); }, [noVip, router]);
  // Filters the lens forbids never apply: until the lens loads, a filtered list waits; then a URL that
  // carries one (an old or shared link) is cleaned, not refused. A failed lens read drops every gated one.
  const tagsView = Boolean(access.lens?.tagsView);
  const tagList = useKeptQueryStatus(api.pos.customerTags.listTags, tagsView && requestedFilters?.tags?.length ? {} : "skip");
  const activeTags = tagList.status === "success" ? new Set(tagList.data.map((tag) => tag._id)) : undefined;
  const filters = requestedFilters && access.status !== "pending" ? allowedFilters(access.lens, requestedFilters, activeTags) : requestedFilters;
  // URL tags wait for the tag list too, so a removed or archived tag is cleaned before any query is sent.
  const checkingTags = tagsView && Boolean(requestedFilters?.tags?.length) && tagList.status === "pending";
  const checkingFilters = hasUrlFilters(requestedFilters) && (access.status === "pending" || checkingTags);
  const cleanHref = !checkingFilters && requestedFilters && !sameFilters(filters, requestedFilters)
    ? withFilters(props.archived ? directoryPath(true) : view === "lapsed" ? notBackPath(props.months ?? 12) : viewPath(view ?? "all", view ? undefined : props.sort), filters) : null;
  useEffect(() => { if (cleanHref) router.replace(cleanHref, { onlyWhileOn: "/admin/customers" }); }, [cleanHref, router]);
  const owner = staff.email ?? "";
  const checkingVip = requested === "vip" && access.status === "pending";
  // A shared link to a list this person doesn't have opens the one they do have.
  if (!companyWide && (props.archived || props.review || props.chase || (reach === "today" && (view || props.sort || hasUrlFilters(filters))))) return <LeaveList />;
  return <Directory key={`${owner}:${checkingVip ? "checking-vip" : "ready"}`} {...props} view={view} filters={hasUrlFilters(filters) ? filters : undefined} owner={owner} reviewCount={reviewCount} finance={finance} tagsView={tagsView}
    money={Boolean(access.lens?.money)} tagsEdit={Boolean(access.lens?.tagsEdit)} consent={Boolean(access.lens?.consent)} quickView={Boolean(access.lens?.quickView)} checkingVip={checkingVip} paused={checkingFilters}
    reach={reach} manageTags={Boolean(access.lens?.tagsManage)} addCustomer={companyWide || Boolean(access.lens?.edit || access.lens?.money)} />;
}

/**
 * How long without a visit, kept in the address, each with how many that is. With filters on, the counts are left
 * out: they are of everyone. A failed count only drops the numbers.
 */
function NotBack({ months, today, filters }: { months: number; today: string; filters: UrlFilters | undefined }) {
  const { data } = useKeptQueryStatus(api.pos.customerValue.notBackCounts, hasUrlFilters(filters) ? "skip" : { today });
  return (
    <nav aria-label="Not back in" className="-mt-2 flex flex-wrap gap-x-4">
      {NOT_BACK.map((choice) => (
        <Link key={choice} href={withFilters(notBackPath(choice), filters)} aria-current={choice === months ? "page" : undefined}
          className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground tabular-nums focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:font-semibold aria-[current=page]:text-foreground aria-[current=page]:underline aria-[current=page]:underline-offset-4">
          {choice} months{data ? <span>({data[choice].count}{data[choice].more ? "+" : ""})</span> : null}
        </Link>
      ))}
    </nav>
  );
}

/** Company-wide staff, or how far someone's own list lets them look: everyone, or today's customers. */
type Reach = "company" | "everyone" | "today";

function LeaveList() {
  const router = useRouter();
  useEffect(() => { router.replace(viewPath("all"), { onlyWhileOn: "/admin/customers" }); }, [router]);
  return <SkeletonRows label="Loading customers" rows={6} />;
}

function Directory({ archived, review = false, chase, view, months, sort, filters, qv, owner, reviewCount, finance, tagsView, tagsEdit, money, consent, quickView, checkingVip, paused, reach, manageTags, addCustomer }: DirectoryProps & {
  owner: string;
  reviewCount: FunctionReturnType<typeof api.bookings.guestLinks.linkReviewCount> | undefined;
  finance: boolean;
  tagsView: boolean;
  /** May add and remove tags: customers can be ticked and tagged together. */
  tagsEdit: boolean;
  money: boolean;
  consent: boolean;
  /** The lens allows the quick view: a row click opens the panel instead of the page. */
  quickView: boolean;
  checkingVip: boolean;
  /** Filters wait for the lens: no list is asked for yet. */
  paused: boolean;
  reach: Reach;
  manageTags: boolean;
  addCustomer: boolean;
}) {
  const router = useRouter();
  const createButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const listSection = useRef<HTMLElement>(null);
  // Coming back from a profile restores this person's last applied search and page for the same view and sort.
  const today = useResortBusinessDate();
  const [restored] = useState(() => {
    const state = readDirectoryState(owner, today);
    return state?.archived === archived && state.view === view && state.months === months && state.sort === sort && (state.filters ?? "") === filtersKey(filters) ? state : null;
  });
  const canSearch = !chase && !review && (!view || archived);
  const [query, setQuery] = useState(restored?.search ?? "");
  const [creating, setCreating] = useState<string | null>(null);
  useOpenNewFromLink(addCustomer, () => setCreating(""));
  // Under two characters is no search, here as on the server.
  const typed = canSearch && query.trim().length >= 2 ? query.trim() : "";
  const debouncedSearch = useDebounced(typed);
  const search = canSearch ? debouncedSearch : "";
  const scope = `${archived}:${view ?? ""}:${months ?? ""}:${sort ?? ""}:${today}:${filtersKey(filters)}`;
  const key = `${scope}:${search}`;
  const [paging, setPaging] = useState(() => ({ key: `${scope}:${restored?.search ?? ""}`, cursors: restored?.cursors ?? [null] }));
  // A new search or view starts at page one, so clearing a search never lands back on an old page.
  if (paging.key !== key) setPaging({ key, cursors: [null] });
  const cursors = paging.cursors;
  const savedFilters = filtersKey(filters);
  useEffect(() => {
    if (!chase && !review && !checkingVip && !paused) saveDirectoryState({ owner, archived, search, cursors, view, months, sort, today, ...(savedFilters ? { filters: savedFilters } : {}) });
  }, [owner, archived, search, cursors, view, months, sort, today, chase, review, checkingVip, paused, savedFilters]);
  // Grouped suggestions for what is typed (they wait for the same pause as the list).
  const [suggesting, setSuggesting] = useState(false);
  const suggestions = useQueryStatus(api.pos.customerSearch.customerSuggest, useForToday(suggesting && search ? { query: search } : "skip"));
  const suggestionsPending = suggesting && Boolean(search) && suggestions.status === "pending";
  const todayOnly = reach === "today";
  const filterable = !chase && !review && !todayOnly;
  const tagList = useKeptQueryStatus(api.pos.customerTags.listTags, tagsView && filterable ? {} : "skip");
  const serverFilter = serverFilters(filters, today);
  // A value view lists its own index; a search uses search order, so a sort applies to the unsearched All view only.
  const source: Source = view ? { kind: "value", view, ...(months ? { quietMonths: months } : {}) }
    : !archived && sort && !search ? { kind: "value", view: sort === "spend" ? "bySpend" : "byLastStay" }
    : { kind: "search", query: search, archived };
  // Switching between the customer lists keeps the filters; To chase and Needs review are their own queues.
  const views = [
    { value: "all", label: todayOnly ? "Today’s customers" : "All customers", href: withFilters(directoryPath(false), filters) },
    ...(todayOnly ? [] : VALUE_OPTIONS.map((item) => ({ ...item, href: withFilters(viewPath(item.value), filters) }))),
    ...(reach === "company" ? [{ value: "chase", label: "To chase", href: chasePath() }] : []),
    ...(finance ? [{ value: "vip", label: "VIP", href: withFilters(viewPath("vip"), filters) }] : []),
    ...(reach === "company" ? [
      { value: "archived", label: "Archived", href: withFilters(directoryPath(true), filters) },
      { value: "review", label: reviewLabel(reviewCount), href: REVIEW_PATH },
    ] : []),
  ];
  const currentView = review ? "review" : chase ? "chase" : archived ? "archived" : view ?? "all";
  const viewLabel = currentView === "lapsed" ? `Not back in ${months ?? 12} months` : views.find((item) => item.value === currentView)?.label;
  // Where staff are, in words, for the context line and the profile's way back.
  const baseHref = archived ? directoryPath(true) : view === "lapsed" ? notBackPath(months ?? 12) : viewPath(view ?? "all", view ? undefined : sort);
  const listHref = chase ? chasePath(chase) : review ? REVIEW_PATH : withFilters(baseHref, filters);
  // A tag filter on a newest-first list reads the tags' links, so it lists the most recently tagged first.
  const listScope = archived ? "archived" : view ?? (sort === "spend" ? "bySpend" : sort === "lastStay" ? "byLastStay" : "all");
  const tagOrder = !search && filterSource(listScope, serverFilter) === "tags";
  const sorted = todayOnly ? null : tagOrder ? "Most recently tagged first" : currentView === "all" && !search ? SORT_TEXT[sort ?? "newest"] : null;
  // Never the search text itself: it can be a phone number or email, and the label shows on the profile.
  const baseLabel = canSearch && search ? `${archived ? "Archived" : "Customers"} · search results`
    : currentView === "all" ? (sort ? `All customers · ${sort === "spend" ? "by spend" : "by last stay"}` : "Customers")
    : viewLabel ?? "Customers";
  const listLabel = filters && filterable ? `${baseLabel} · filtered` : baseLabel;
  const setFilters = (next: UrlFilters) => router.replace(withFilters(baseHref, next));
  const sortOptions = [{ value: "newest", label: "Newest first" }, ...DIRECTORY_SORTS.filter((value) => value !== "spend" || money).map((value) => ({ value, label: value === "spend" ? "Lifetime spend" : "Last stay" }))];
  function clearSearch() {
    setQuery("");
    searchInput.current?.focus();
  }
  // A suggestion opens its customer, remembered as opened from this list (the breadcrumb comes back here).
  function openCustomer(customerId: string) {
    saveOrigin({ owner, today, href: listHref, label: listLabel, row: customerId, index: 0, target: customerPath(customerId) });
    router.push(customerPath(customerId));
  }
  useSearchShortcut(searchInput, canSearch);
  // With nothing to suggest, ↓ in the box walks the list's rows and Enter opens the one in focus, which is read out (367).
  const rowLinks = () => [...(listSection.current?.querySelectorAll<HTMLElement>("[data-return-focus]") ?? [])];
  function walkRows(event: ReactKeyboardEvent<HTMLElement>) {
    if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || event.altKey || event.metaKey || event.ctrlKey) return;
    const links = rowLinks(), at = links.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    const next = links[at + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) next.focus();
    else if (event.key === "ArrowUp") searchInput.current?.focus();
  }
  // The quick view: ?qv=<id> keeps it open on refresh; a plain row click opens it, a ⌘/Ctrl or middle click
  // opens the profile (the row stays a real link). Closing returns to the same list URL.
  const openQuick = (customerId: string) => router.push(withSearch(listHref, `qv=${customerId}`), { scroll: false });
  const closeQuick = () => closeAddressPanel(router, listHref);
  // The arrows of the panel: the same entry, the next customer of the page shown. Typed work was asked about.
  const stepQuick = (customerId: string) => router.replace(withSearch(listHref, `qv=${customerId}`), { scroll: false, ignoreBlocker: true });
  const [pageIds, setPageIds] = useState<readonly string[]>([]);
  const remember = useRef<(id: string) => void>(() => undefined);
  const onSuggestOpen = useCallback((open: boolean) => setSuggesting(open), []);
  // Ticked customers stay ticked while the list is searched, filtered or paged: every row seen can hold a tick.
  const selectable = tagsView && tagsEdit && !archived && !review && !chase;
  const [seen, setSeen] = useState<readonly string[]>([]);
  const onRows = useCallback((ids: readonly string[]) => {
    setPageIds(ids);
    setSeen((before) => { const fresh = ids.filter((id) => !before.includes(id)); return fresh.length ? [...before, ...fresh] : before; });
  }, []);
  const selection = useSelection(selectable ? [...seen] : []);
  // Below a computer's width the boxes show only after Select in the ⋯ menu.
  const [picking, setPicking] = useState(false);
  const toast = useToast();
  const addTagTo = useMutation(api.pos.customerTags.addTagToCustomers);
  const removeTagFrom = useMutation(api.pos.customerTags.removeTagFromCustomers);
  const [tagging, setTagging] = useState(false);
  const stopPicking = () => { setPicking(false); selection.clear(); };
  const ticked = selection.selectedKeys, elsewhere = ticked.filter((id) => !pageIds.includes(id)).length;
  // Somebody among them can't be tagged now: who and why, with one press for the others. Gone once the ticks change.
  const [refused, setRefused] = useState<{ tag: PickedTag; message: string; without: readonly string[]; ticked: string } | null>(null);
  const stuck = refused?.ticked === ticked.join() ? refused : null, others = stuck ? ticked.length - stuck.without.length : 0;
  async function tagSelected(tag: PickedTag, without: readonly string[] = []) {
    const customerIds = ticked.filter((id) => !without.includes(id)) as Id<"customers">[];
    setTagging(true);
    try {
      const added = await addTagTo({ customerIds, tagId: tag.id });
      const had = customerIds.length - added.length;
      toast.show(added.length
        ? `Added tag ${tag.name} to ${pluralize(added.length, "customer")}.${had ? ` ${had} already had it.` : ""}`
        : `Already on all ${customerIds.length}: nothing changed.`,
      added.length ? { label: "Undo", run: async () => {
        const kept = await removeTagFrom({ customerIds: added, tagId: tag.id });
        if (kept) toast.show(kept);
      } } : undefined);
      stopPicking();
      // The bar is gone with the button that was pressed.
      requestAnimationFrame(() => listSection.current?.focus({ preventScroll: true }));
    } catch (error) {
      const data = refusalData(error);
      if (data?.code !== "tag_bulk_closed" || !Array.isArray(data.customers)) throw error;
      setRefused({ tag, message: errorText(error, "Couldn’t tag them. Try again."), without: [...without, ...data.customers as string[]], ticked: ticked.join() });
    } finally {
      setTagging(false);
    }
  }

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-start justify-end gap-2">
        {canSearch ? (
          <div className="min-w-32 flex-1">
            <CustomerSearch onList={() => rowLinks()[0]?.focus()} value={query} onChange={setQuery} open={suggesting} onOpenChange={onSuggestOpen} search={search} suggestions={suggestions.data} inputRef={searchInput}
              hint={query.trim().length === 1 ? "Type at least 2 characters to search." : suggestions.data && "moreToday" in suggestions.data ? "More people match today. Type more of the name." : null} onCustomer={openCustomer}
              onTag={(tagId) => { setQuery(""); setFilters({ ...filters, tags: [...new Set([...(filters?.tags ?? []), tagId])] }); }} />
          </div>
        ) : <h2 className="flex min-h-11 min-w-max flex-1 items-center font-semibold">{viewLabel}</h2>}
        {views.length > 1 ? <DirectoryFilters views={views} currentView={currentView} chase={chase} /> : null}
        {manageTags ? (
          <ButtonLink href={MANAGE_TAGS_PATH} variant="ghost" className="h-11 w-11 px-0 max-lg:hidden" title="Manage tags" aria-label="Manage tags">
            <Tags aria-hidden className="size-5" />
          </ButtonLink>
        ) : null}
        <MoreMenu className="lg:hidden" items={[
          { label: picking ? "Done selecting" : "Select", hidden: !selectable, onSelect: () => (picking ? stopPicking() : setPicking(true)) },
          { label: "Manage tags", hidden: !manageTags, onSelect: () => router.push(MANAGE_TAGS_PATH) },
        ]} />
        {addCustomer ? <Button ref={createButton} className="h-11 max-sm:w-11 max-sm:px-0" title="New customer" onClick={() => setCreating(canSearch ? query.trim() : "")}>
          <UserRoundPlus aria-hidden className="size-5" /><span className="max-sm:sr-only">New customer</span>
        </Button> : null}
      </div>
      {/* The working views in plain sight (the filter dialog keeps sort and the To chase reason too). */}
      {views.length > 1 ? <nav aria-label="Customer views" className="-mx-3 flex gap-1 overflow-x-auto px-0.5 py-0.5">
        {views.map((item) => (
          <Link key={item.value} href={item.href} aria-current={item.value === currentView ? "page" : undefined}
            className="inline-flex min-h-9 shrink-0 items-center rounded-full px-3 text-sm whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-muted aria-[current=page]:ring-1 aria-[current=page]:ring-foreground/60 aria-[current=page]:font-semibold aria-[current=page]:text-foreground pointer-coarse:min-h-11">
            {item.label}
          </Link>
        ))}
      </nav> : null}
      {view === "lapsed" && !archived ? <NotBack months={months ?? 12} today={today} filters={filters} /> : null}
      {filterable ? <DirectoryFilterBar filters={filters ?? {}} onChange={setFilters} today={today} tags={tagList.data} tagsView={tagsView} money={money} consent={consent} /> : null}
      {/* The list's scope in words: the view's own heading already names the other views. */}
      {canSearch || chase || (filters && filterable) ? (
        <div className="-mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-0 flex-1 basis-32 text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{chase ? `Reason: ${FILTER_LABELS[chase]}` : search ? `${viewLabel} matching “${search}”` : viewLabel}</span>
            {chase ? " · earliest due first" : sorted ? ` · ${sorted}` : ""}
          </p>
          {currentView === "all" && !search && !todayOnly ? (
            <SortMenu value={sort ?? "newest"} options={sortOptions} disabled={tagOrder} note={tagOrder ? "A tag filter lists the most recently tagged first." : undefined}
              onChange={(chosen) => router.replace(withFilters(viewPath("all", DIRECTORY_SORTS.find((value) => value === chosen)), filters))} />
          ) : null}
        </div>
      ) : null}
      {chase ? (
        <InlineErrorBoundary resetKey={chase} message="Couldn't load To chase." renderFallback={(retry) => <Failure message="Couldn't load To chase. Check your connection and try again." retry={() => { clearChasePage(); retry(); }} />}>
          <ChaseQueue key={chase} filter={chase} />
        </InlineErrorBoundary>
      ) : review ? (
        <section aria-label="Stays that need review" className="overflow-hidden max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-sm:bg-transparent rounded-xl border border-border bg-card">
          <InlineErrorBoundary resetKey="review" message="Couldn't load stays to review." renderFallback={(retry) => <Failure message="Couldn't load stays to review. Check your connection and try again." retry={() => { clearReviewPage(); retry(); }} />}>
            <LinkReview />
          </InlineErrorBoundary>
        </section>
      ) : (
        <section ref={listSection} onKeyDown={walkRows} tabIndex={-1} aria-label={archived ? "Archived customers" : view ? `${viewLabel} customers` : "Customers"} className="overflow-hidden max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-sm:bg-transparent rounded-xl border border-border bg-card">
          {selectable && picking ? (
            <div className="flex items-center gap-2 border-b border-border px-2 lg:hidden">
              <p className="min-w-0 flex-1 pl-2 text-sm text-muted-foreground">Tick customers to tag.</p>
              <Button variant="ghost" className="h-11" onClick={stopPicking}>Done</Button>
            </div>
          ) : null}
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
              stale={typed !== search || suggestionsPending}
              filters={serverFilter}
              paused={paused}
              restore={!checkingVip}
              fallback={listSection}
              today={today}
              origin={{ href: listHref, label: listLabel }}
              quickView={quickView}
              money={reach === "company" || money}
              selected={qv}
              onQuickView={openQuick}
              onRows={onRows}
              selection={selectable ? selection : undefined}
              picking={picking}
              rememberRef={remember}
              cursors={cursors}
              onCursors={(next) => setPaging({ key, cursors: next })}
              empty={
                filters ? (
                  <EmptyState action={<Button variant="ghost" onClick={() => setFilters({})}>Clear filters</Button>}>
                    {search.length >= 2 ? `No ${archived ? "archived " : ""}customers match “${search}” and these filters.` : "No customers match these filters."}
                  </EmptyState>
                ) : view ? <EmptyState>{EMPTY_VIEW[view]}</EmptyState> : search.length >= 2 ? (
                  <EmptyState action={<Button variant="ghost" onClick={clearSearch}>Clear search</Button>}>
                    {`No ${archived ? "archived " : ""}customers match “${search}”.`}
                    {looksLikePhone(search) ? " Try the full phone number, or its last 4 to 6 digits." : ""}
                  </EmptyState>
                ) : archived ? <EmptyState>No archived customers.</EmptyState> : todayOnly ? <EmptyState>No customers today. This list shows everyone with a visit or stay today.</EmptyState> : (
                  <EmptyState>
                    No customers yet. Use New customer to add one.
                  </EmptyState>
                )
              }
            />
          </InlineErrorBoundary>
        </section>
      )}
      {selectable ? (
        <BulkActionBar count={ticked.length} noun={ticked.length === 1 ? "customer" : "customers"} onClear={selection.clear}
          className="top-auto bottom-(--admin-tab-bar,0px) border-t bg-card">
          {elsewhere ? <p className="text-sm text-muted-foreground">{elsewhere} not in this list</p> : null}
          {ticked.length > BULK_TAG ? <p className="text-sm text-muted-foreground">Tick {BULK_TAG} or fewer to add a tag.</p> : null}
          <TagPicker canCreate={manageTags} onPick={(tag) => tagSelected(tag)} label="Add tag" disabled={tagging || ticked.length > BULK_TAG} className="min-h-11 border-solid text-sm text-foreground" />
          {stuck ? <div role="alert" className="order-last flex basis-full flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <p className="min-w-0 [overflow-wrap:anywhere] text-destructive">{stuck.message}</p>
            {others ? <Button variant="ghost" className="h-11" disabled={tagging} onClick={() => void tagSelected(stuck.tag, stuck.without).catch((error: unknown) => toast.fail(errorText(error, "Couldn’t tag them. Try again.")))}>Tag the other {others}</Button> : null}
          </div> : null}
        </BulkActionBar>
      ) : null}
      <Toast {...toast} />
      {quickView && qv && !chase && !review ? (
        <CustomerQuickView customerId={qv} onClose={closeQuick} onOpenFull={() => remember.current(qv)}
          previousId={around(pageIds, qv).previous} nextId={around(pageIds, qv).next} onStep={stepQuick}
          // The row; when it is gone (archived or merged from the panel), the list itself.
          returnFocus={() => [...document.querySelectorAll<HTMLElement>("[data-return-id]")].find((row) => row.dataset.returnId === qv)?.querySelector<HTMLElement>("[data-return-focus]") ?? listSection.current} />
      ) : null}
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
function CustomerTable({ source, stale, filters, paused, restore, fallback, today, origin, quickView, money, selected, onQuickView, onRows, selection, picking, rememberRef, cursors, onCursors, empty }: {
  /** `stale`: the typed search differs from the one shown (still debouncing), so the rows shown are about to change. */
  source: Source; stale: boolean; filters: ServerFilters | undefined; paused: boolean; restore: boolean; fallback: RefObject<HTMLElement | null>; today: string; origin: { href: AppHref; label: string }; quickView: boolean; /** The spend column. */ money: boolean; selected: string | undefined; onQuickView: (customerId: string) => void; /** The rows now shown, in order: what the panel's arrows step through. */ onRows: (ids: readonly string[]) => void; /** Ticking rows, when this person may tag them. */ selection: Selection | undefined; picking: boolean; rememberRef: RefObject<(id: string) => void>; cursors: (string | null)[]; onCursors: (cursors: (string | null)[]) => void; empty: ReactNode;
}) {
  const paginationOpts = { numItems: CUSTOMERS_PAGE, cursor: cursors.at(-1) ?? null };
  // Filters only when set, so an unfiltered list asks exactly what it always did.
  const filterArgs = filters ? { filters } : {};
  const searched = useKeptQuery(api.pos.customers.listCustomers, !paused && source.kind === "search" ? { query: source.query, archived: source.archived, today, ...filterArgs, paginationOpts } : "skip");
  const valued = useKeptQuery(api.pos.customerValue.listCustomerValues, !paused && source.kind === "value" ? { view: source.view, today, ...(source.quietMonths ? { quietMonths: source.quietMonths } : {}), ...filterArgs, paginationOpts } : "skip");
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
  useEffect(() => { rememberRef.current = back.remember; });
  const rowIds = shown?.page.map((row) => row._id).join() ?? "";
  useEffect(() => { onRows(rowIds ? rowIds.split(",") : []); }, [rowIds, onRows]);
  // Nothing worth keeping on screen: show loading rather than an empty state for the old search.
  // One live region, kept in every state (skeleton, empty, list), announcing the result once it is in.
  const status = <p role="status" className="sr-only">{loading || !shown ? "" : pluralize(shown.page.length, "customer") + (shown.isDone ? "" : " on this page")}</p>;
  if (shown === undefined || (loading && shown.page.length === 0)) return <>{status}<SkeletonRows label="Loading customers" rows={6} /></>;
  const tickable = shown.page.filter((row) => !row.archived && !row.mergedInto).map((row) => row._id);
  const first = cursors.length === 1;
  const hasNext = !shown.isDone && Boolean(shown.continueCursor);
  // Said, never hidden: a filtered page stopped at its read ceiling, or a search checked only its first hits.
  const capped = "capped" in shown && shown.capped;
  const searchLimited = "searchLimited" in shown && shown.searchLimited;
  // A capped page with no rows says so in the list itself (below), not twice.
  // The day holds more people than one read goes through: a search by name still finds them (customerFind findToday).
  const moreToday = "moreToday" in shown && shown.moreToday;
  const notes = searchLimited || moreToday || (capped && shown.page.length > 0) ? (
    <p className="border-b border-border bg-muted/40 px-4 py-2 text-sm text-muted-foreground">
      {moreToday ? "More people today. Search by name." : searchLimited ? `Checked the first ${SEARCH_CHECKED} matches for this search against the filters. Narrow the search to check the rest.` : "Showing the first matches. Narrow the filters to see the rest, or go to the next page."}
    </p>
  ) : null;
  if (shown.page.length === 0 && first && !hasNext) return <>{status}{notes}{empty}</>;
  return (<>
    {/* Outside the list: an inert region is hidden from screen readers, and this must be heard. */}
    {status}
    {notes}
    {/* While the next page or search loads, the old rows stay visible but can't be used. */}
    <div ref={region} role="group" tabIndex={-1} aria-busy={loading || stale} aria-label="Customer list" inert={loading || stale} className={cn("outline-none", (loading || stale) && "opacity-60")} onClickCapture={restore ? back.onClickCapture : undefined}>
      {shown.page.length === 0 ? (
        // Archived name pages are filtered after reading, so a page can be empty with more after it.
        <EmptyState>{capped ? `Checked the first ${FILTER_SCAN} customers — none matched yet. Next page continues.` : hasNext ? "No matches on this page. Try the next page." : "No matches on this page. Go back a page."}</EmptyState>
      ) : (
        <>
        {selection && picking ? <PageTick ids={tickable} selection={selection} className="lg:hidden" words /> : null}
        <table className={STACKED_TABLE.table}>
          <thead className={STACKED_TABLE.head}>
            <tr>
              <th scope="col" className={STACKED_TABLE.th}>
                {selection ? <PageTick ids={tickable} selection={selection} /> : null}
                Customer
              </th>
              <th scope="col" className={STACKED_TABLE.th}>Stay status</th>
              <th scope="col" className={STACKED_TABLE.th}>Last stay</th>
              {money ? <th scope="col" className={STACKED_TABLE.th}>Lifetime spend</th> : null}
              <th scope="col" className={STACKED_TABLE.th}><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody className={STACKED_TABLE.body}>
            {shown.page.map((row) => <CustomerRow key={row._id} row={row} today={today} money={money} selected={row._id === selected} onQuickView={quickView ? onQuickView : undefined}
              tick={selection && !row.archived && !row.mergedInto ? { checked: selection.isSelected(row._id), toggle: () => selection.toggle(row._id) } : selection ? null : undefined} picking={picking} />)}
          </tbody>
        </table>
        </>
      )}
      {!first || hasNext ? (
        <nav aria-label="Customer pages" className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-3">
          <span className="mr-auto text-xs text-muted-foreground">{loading ? "Loading…" : `Page ${cursors.length}`}</span>
          <Button variant="ghost" disabled={first || loading} onClick={() => go(cursors.slice(0, -1))}>
            <ChevronLeft aria-hidden className="size-4" /> Previous
          </Button>
          <Button variant="ghost" disabled={!hasNext || loading} onClick={() => go([...cursors, shown.continueCursor])}>
            Next <ChevronRight aria-hidden className="size-4" />
          </Button>
        </nav>
      ) : null}
    </div>
  </>);
}

type Selection = ReturnType<typeof useSelection>;

/** Ticks (or unticks) every customer on the page shown. */
function PageTick({ ids, selection, words = false, className }: { ids: string[]; selection: Selection; words?: boolean; className?: string }) {
  if (!ids.length) return null;
  const ticked = ids.filter(selection.isSelected).length;
  const all = ticked === ids.length;
  const toggle = () => ids.filter((id) => selection.isSelected(id) === all).forEach(selection.toggle);
  return (
    <span className={cn("inline-flex items-center gap-1 align-middle", words && "flex px-1", className)}>
      <SelectCheckbox checked={all} indeterminate={ticked > 0 && !all} onChange={toggle} label="Select all on this page" className={words ? "" : "-my-3 mr-1"} />
      {words ? <span className="text-sm text-muted-foreground">All on this page</span> : null}
    </span>
  );
}

/** The contact line. On a phone there are no label words, and nothing for a customer without contact details. */
function RowContact({ contact }: { contact: Row["contact"] }) {
  return (
    <p className={cn("w-full text-sm text-muted-foreground [overflow-wrap:anywhere] max-sm:w-auto", contact.kind === "none" && "max-sm:hidden")}>
      {contact.kind === "phone" ? <><span className="max-sm:sr-only">Phone ending </span><span className="tabular-nums max-sm:before:content-['…']">{contact.last4}</span></>
        : contact.kind === "email" ? <><span className="max-sm:sr-only">Email </span>{contact.masked}</>
        : contactLabel(contact)}
    </p>
  );
}

/** A stacked phone cell keeps its label for screen readers only, so the row's second line is just the figures. */
const PHONE_CELL = "max-sm:text-sm max-sm:text-muted-foreground max-sm:before:sr-only";

/**
 * A customer row. Below lg the row is a grid card, so the name link stretches over the whole card;
 * at lg it is a real table row, which Safari won't position (WebKit 240961), so the name and a
 * chevron cell are the links and the overlay never applies. On a phone it is two lines: who (name,
 * tier, phone ending), then spend and the last or next stay; a value there is nothing to say about is left out.
 */
function CustomerRow({ row, today, money, selected, onQuickView, tick, picking }: {
  row: Row; today: string; money: boolean; selected: boolean; onQuickView?: (customerId: string) => void;
  /** `null`: this list ticks rows, but not this one (merged or archived). */
  tick: { checked: boolean; toggle: () => void } | null | undefined;
  /** Below lg, Select is on: the boxes show and a tap on the row ticks. */
  picking: boolean;
}) {
  // Before the first calculation lands (or before the customer has a value row at all) there is nothing to
  // show yet, not ฿0 and no stay. Merged profiles have no value of their own.
  const value = row.value?.counted ? row.value : null;
  const counting = !row.mergedInto && !value;
  const status = stayStatusLabel(value, today);
  const qualifiers = value ? spendQualifiers(value) : [];
  const spent = money && value?.spend !== undefined && (value.spend !== 0 || qualifiers.length > 0);
  const stayed = Boolean(status || value?.lastStay);
  // A plain click opens the quick view; ⌘/Ctrl/Shift/middle click and "open in new tab" keep the real link.
  const quick = onQuickView || (picking && tick) ? {
    ...(onQuickView ? { "data-quick-view": "" } : {}),
    onClick: (event: React.MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      // Picking below a computer's width: the row is the box's own big target.
      if (picking && tick && !window.matchMedia?.("(min-width: 1024px)").matches) { event.preventDefault(); tick.toggle(); return; }
      if (!onQuickView) return;
      event.preventDefault();
      onQuickView(row._id);
    },
  } : {};
  return (
    <tr data-return-id={row._id} data-selected={selected || undefined} {...(onQuickView ? { onPointerEnter: CustomerQuickView.preload, onFocus: CustomerQuickView.preload, onTouchStart: CustomerQuickView.preload } : {})} className={cn(STACKED_TABLE.row, (selected || tick?.checked) && "bg-muted/60", "hover:bg-muted/50 max-lg:relative max-sm:flex max-sm:flex-wrap max-sm:gap-x-1.5 max-sm:gap-y-0 max-sm:px-3 max-sm:py-3", picking && tick !== undefined && "max-sm:relative max-sm:pl-14")}>
      <td className={cn(STACKED_TABLE.cell, "max-sm:w-full")}>
        <div className="flex items-center gap-3">
          {tick ? <SelectCheckbox checked={tick.checked} onChange={tick.toggle} label={`Select ${row.name}`} className={cn("relative z-10 -my-2 -mr-1 shrink-0", !picking && "max-lg:hidden", "max-sm:absolute max-sm:top-1/2 max-sm:left-1.5 max-sm:my-0 max-sm:-translate-y-1/2")} />
            : tick === null ? <span aria-hidden className={cn("w-10 shrink-0 max-sm:hidden", !picking && "max-lg:hidden")} /> : null}
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold max-sm:hidden">{initials(row.name)}</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2">
              <Link data-return-focus {...quick} href={customerPath(row._id)} className="inline-flex items-center font-semibold [overflow-wrap:anywhere] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring max-lg:after:absolute max-lg:after:inset-0 max-lg:after:content-[''] sm:pointer-coarse:min-h-11">{row.name}</Link>
              <TierBadge tier={value?.tier} />
              {row.mergedInto ? <Badge variant="muted">Merged</Badge> : null}
              <RowContact contact={row.contact} />
            </div>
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
      <td data-label="Stay status" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, PHONE_CELL, "max-sm:order-2", !status && "max-lg:hidden")}>
        {status ?? <span className="text-muted-foreground">—</span>}
      </td>
      <td data-label="Last stay" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, PHONE_CELL, "max-sm:order-2", !value?.lastStay && "max-lg:hidden", status && "max-sm:hidden")}>
        {value?.lastStay ? resortDateLabel(value.lastStay) : <span className="text-muted-foreground">{value ? "No stay yet" : "—"}</span>}
      </td>
      {money ? <td data-label="Lifetime spend" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, PHONE_CELL, "tabular-nums [overflow-wrap:anywhere] max-sm:order-1", !spent && "max-lg:hidden", spent && stayed && "max-sm:after:ml-1.5 max-sm:after:content-['·']")}>
        {value?.spend !== undefined ? formatMoney(value.spend) : "—"}
        {/* Beside the figure (and so in the stacked phone row): a partial or THB-only total isn't the whole story. */}
        {qualifiers.map((qualifier) => (
          <Badge key={qualifier.label} variant="muted" title={qualifier.why} className="ml-1.5 align-middle font-normal max-lg:relative max-lg:z-10">
            {qualifier.label}<span className="sr-only">: {qualifier.why}</span>
          </Badge>
        ))}
      </td> : null}
      <td className="hidden w-12 px-2 align-middle lg:table-cell">
        {/* Not a tab stop: the name link before it goes to the same place. */}
        <Link data-return-link {...quick} href={customerPath(row._id)} aria-label={`Open ${row.name}`} tabIndex={-1} className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          <ChevronRight aria-hidden className="size-4" />
        </Link>
      </td>
    </tr>
  );
}
