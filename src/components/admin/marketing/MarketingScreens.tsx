import { useConvex, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ComponentProps } from "react";
import { listResultsRange, type ListResults } from "convex/shared/marketingResults";
import { useNow } from "@/lib/staff-bookings";
import { adminCouponPath as couponPath, adminMarketingPath } from "../admin-routes";
import { HistoryDisclosure, RecordHistoryPanel } from "../RecordHistoryPanel";
import { CampaignSpendSection } from "./CampaignSpendSection";
import { CampaignEditor, CampaignsView } from "./CampaignsView";
import { CouponEditor } from "./CouponEditor";
import { CouponRefusalsCard } from "./CouponRefusalsCard";
import { CouponsView, type CouponNet } from "./CouponsView";
import type { CouponQuickApi } from "./CouponQuickActions";
import { readCouponFilters, writeCouponFilters } from "./coupon-quick-actions";
import { closeAddressPanel } from "@/platform/address-panel";
import { useRouter, useSearchParams } from "@/platform/navigation";
import { withSearch } from "@/platform/href";
import { LinksView, readLinkFilters, writeLinkFilters } from "./LinksView";
import type { ListResultsState } from "./ListResults";
import { cachedListResults, sharedListResults } from "./list-results-cache";
import { useMarketingAccess } from "./MarketingAccess";
import { campaignPage } from "./marketing-format";
import { resortTodayIso } from "convex/shared/time";
import type { CampaignRow, CampaignTab, MarketingActions } from "./types";

// The admin pages: Convex queries and mutations wired into the prop-driven views.


/** Closed until opened, so an editor doesn't subscribe to history nobody reads. */
function History({ entityType, entityId, title }: { entityType: string; entityId: string; title: string }) {
  return (
    <HistoryDisclosure>
      <RecordHistoryPanel entityType={entityType} entityId={entityId} title={title} />
    </HistoryDisclosure>
  );
}
const campaignHistory = (id: string) => <History entityType="marketingCampaign" entityId={id} title="Campaign history" />;
const linkHistory = (id: string) => <History entityType="marketingLink" entityId={id} title="Link history" />;
const couponHistory = (id: string) => <History entityType="coupon" entityId={id} title="Coupon history" />;

function CampaignSpend({ campaign }: { campaign: CampaignRow }) {
  const spend = useQuery(api.marketing.report.listSpend, { campaignId: campaign._id });
  const saveSpend = useMutation(api.marketing.report.saveSpend);
  const deleteSpend = useMutation(api.marketing.report.deleteSpend);
  return (
    <CampaignSpendSection
      campaign={campaign}
      spend={spend}
      onSave={async (draft) => {
        await saveSpend(draft);
      }}
      onDelete={async (id) => {
        await deleteSpend({ id });
      }}
    />
  );
}
const campaignSpend = (campaign: CampaignRow) => <CampaignSpend campaign={campaign} />;

const REFUSAL_DAYS = 30;
function CouponRefusals({ couponId }: { couponId: Id<"coupons"> }) {
  const summary = useQuery(api.marketing.report.couponRefusals, { couponId, days: REFUSAL_DAYS });
  return <CouponRefusalsCard summary={summary} days={REFUSAL_DAYS} />;
}
const couponRefusals = (couponId: Id<"coupons">) => <CouponRefusals couponId={couponId} />;

function useMarketingActions(): MarketingActions {
  const convex = useConvex();
  const saveCampaign = useMutation(api.marketing.commands.saveCampaign.saveCampaign);
  const setCampaignStatus = useMutation(api.marketing.commands.setCampaignStatus.setCampaignStatus);
  const saveLink = useMutation(api.marketing.commands.saveLink.saveLink);
  const setLinkStatus = useMutation(api.marketing.commands.setLinkStatus.setLinkStatus);
  const saveCoupon = useMutation(api.marketing.commands.saveCoupon.saveCoupon);
  const setCouponStatus = useMutation(api.marketing.commands.setCouponStatus.setCouponStatus);
  return useMemo(
    () => ({
      saveCampaign,
      setCampaignStatus,
      saveLink,
      setLinkStatus,
      saveCoupon,
      setCouponStatus,
      // One-off reads: the slug field and the quote panel ask on demand instead of subscribing.
      checkSlug: (args) => convex.query(api.marketing.queries.checkSlug, args),
      testQuote: (args) => convex.query(api.marketing.queries.testQuote, args),
    }),
    [convex, saveCampaign, setCampaignStatus, saveLink, setLinkStatus, saveCoupon, setCouponStatus],
  );
}

/** Pause / Resume and the close-date changes from the coupon list and the coupon page. */
function useCouponQuickApi(): Required<CouponQuickApi> {
  const setCouponStatus = useMutation(api.marketing.commands.setCouponStatus.setCouponStatus);
  const changeCouponEnd = useMutation(api.marketing.commands.changeCouponEnd.changeCouponEnd);
  return useMemo(() => ({ setCouponStatus, changeCouponEnd }), [setCouponStatus, changeCouponEnd]);
}

/**
 * Net · 30 d for the listed coupons, adapted from the shared `listResults` cache used by Links and
 * Campaigns (no second report read, and adding/removing a coupon doesn't trigger a re-read).
 */
function useCouponNet(hasCoupons: boolean | undefined, today: string): CouponNet {
  const results = useListResults(hasCoupons === true);
  return useMemo<CouponNet>(() => {
    if (hasCoupons === undefined) return { status: "loading" };
    if (!hasCoupons) return { status: "ready", ...listResultsRange(today), truncated: false, ready: true, behind: 0, rows: [] };
    if (results === undefined) return { status: "loading" };
    if (results === null) return { status: "error" };
    return {
      status: "ready",
      from: results.from,
      to: results.to,
      truncated: results.truncated,
      ready: results.ready,
      behind: results.behind,
      rows: results.coupons.map(({ id, bookings, net }) => ({ couponId: id, paidStays: bookings, net })),
    };
  }, [hasCoupons, results, today]);
}

const linkOnLinksPage = (shortUrlPath: string) => withSearch(adminMarketingPath("links"), new URLSearchParams({ q: shortUrlPath }));
const duplicateCouponHref = (couponId: Id<"coupons">) => withSearch(couponPath("new"), new URLSearchParams({ from: couponId }));

/** Today in Asia/Bangkok, refreshed every minute. */
function useToday() {
  return resortTodayIso(useNow());
}

/**
 * Bookings and net per campaign, link and coupon for the lists: a report read is too large to keep
 * subscribed, so it is read once and shared by Links, Campaigns and Coupons for five minutes.
 * Nothing is read while the list is empty (`enabled` false). `undefined` while loading, `null` when
 * it failed or sales figures aren't open to this person.
 */
function useListResults(enabled: boolean): ListResultsState {
  const convex = useConvex();
  const { email, role, capabilities } = useMarketingAccess();
  const read = enabled && capabilities.sales;
  const { from, to } = listResultsRange(useToday());
  const key = `${email}|${role}|${from}|${to}`;
  const [loaded, setLoaded] = useState<{ key: string; value: ListResults | null } | null>(null);
  useEffect(() => {
    if (!read) return;
    let active = true;
    sharedListResults(key, () => convex.query(api.marketing.listResults.listResults, { from, to })).then(
      (value) => {
        if (active) setLoaded({ key, value });
      },
      () => {
        if (active) setLoaded({ key, value: null });
      },
    );
    return () => {
      active = false;
    };
  }, [convex, read, key, from, to]);
  if (!read) return enabled ? null : undefined;
  return loaded?.key === key ? loaded.value : cachedListResults(key);
}

const noSubscribe = () => () => {};

/** Short links live on the site the admin is served from. Empty during server render. */
function useOrigin() {
  return useSyncExternalStore(
    noSubscribe,
    () => window.location.origin,
    () => "",
  );
}

/** `origin`: a sample screen's own web address, where the real one would be a test server's. */
export function MarketingLinksScreen({ origin }: { origin?: string } = {}) {
  const ownOrigin = useOrigin();
  const router = useRouter();
  const params = useSearchParams();
  const filters = readLinkFilters(params);
  const filterQuery = writeLinkFilters(filters).toString();
  // `?new=1` opens the New link sheet once; the address then drops it, so Back or a reload doesn't reopen it.
  const startedNew = useCallback(() => {
    closeAddressPanel(router, withSearch("/admin/marketing/links", filterQuery));
  }, [router, filterQuery]);
  const links = useQuery(api.marketing.queries.listLinks, {});
  const campaigns = useQuery(api.marketing.queries.listCampaignOptions, { projection: "attribution" });
  const coupons = useQuery(api.marketing.queries.listCoupons, {});
  const properties = useQuery(api.marketing.queries.catalog, {});
  const profile = useQuery(api.settings.settings.publicProfile, {});
  return (
    <LinksView
      filters={filters}
      onFiltersChange={(next) => {
        router.replace(withSearch("/admin/marketing/links", writeLinkFilters(next)), { scroll: false });
      }}
      links={links}
      campaigns={campaigns}
      coupons={coupons}
      properties={properties}
      origin={origin ?? ownOrigin}
      brand={profile?.businessName ?? ""}
      today={useToday()}
      campaignsHref={adminMarketingPath("campaigns")}
      actions={useMarketingActions()}
      history={linkHistory}
      results={useListResults(links !== undefined && links.length > 0)}
      startNew={params.get("new") === "1"}
      onStartedNew={startedNew}
    />
  );
}

function LiveCampaignEditor({ refreshCampaign, ...props }: ComponentProps<typeof CampaignEditor> & { refreshCampaign: boolean }) {
  const campaignId = props.campaign?._id;
  const rows = useQuery(api.marketing.queries.listCampaigns, campaignId && refreshCampaign ? { campaignIds: [campaignId] } : "skip");
  // These previews are only used by a saved campaign's editor.
  const links = useQuery(api.marketing.queries.listLinks, campaignId ? { campaignId } : "skip");
  const coupons = useQuery(api.marketing.queries.listCampaignCoupons, campaignId ? { campaignId } : "skip");
  return <CampaignEditor {...props} campaign={rows?.[0] ?? props.campaign} links={links} coupons={coupons} />;
}

export function MarketingCampaignsScreen() {
  const saveSpend = useMutation(api.marketing.report.saveSpend);
  const [tab, setTab] = useState<CampaignTab>("all");
  const [query, setQuery] = useState("");
  const [requestedPage, setPage] = useState(0);
  const options = useQuery(api.marketing.queries.listCampaignOptions, { projection: "search" });
  const { page, pageCount, campaignIds } = campaignPage(options ?? [], tab, query, requestedPage);
  const campaigns = useQuery(api.marketing.queries.listCampaigns, campaignIds.length ? { campaignIds } : "skip");
  return (
    <CampaignsView
      campaigns={campaignIds.length ? campaigns : []}
      listing={{
        options,
        tab,
        query,
        setTab: (next) => { setTab(next); setPage(0); },
        setQuery: (next) => { setQuery(next); setPage(0); },
        page,
        pageCount,
        setPage,
      }}
      editor={LiveCampaignEditor}
      today={useToday()}
      linksHref={adminMarketingPath("links")}
      couponHref={couponPath}
      actions={useMarketingActions()}
      history={campaignHistory}
      spend={campaignSpend}
      results={useListResults(options !== undefined && options.length > 0)}
      onSaveSpend={async (draft) => {
        await saveSpend(draft);
      }}
    />
  );
}

export function MarketingCouponsScreen() {
  const router = useRouter();
  const filters = readCouponFilters(useSearchParams());
  const coupons = useQuery(api.marketing.queries.listCoupons, {});
  const links = useQuery(api.marketing.queries.listLinks, { withCoupon: true });
  const campaigns = useQuery(api.marketing.queries.listCampaignOptions, {});
  const properties = useQuery(api.marketing.queries.catalog, {});
  const profile = useQuery(api.settings.settings.publicProfile, {});
  const marketing = useMarketingActions();
  const quick = useCouponQuickApi();
  const actions = useMemo(() => ({ ...marketing, ...quick }), [marketing, quick]);
  const today = useToday();
  const net = useCouponNet(coupons === undefined ? undefined : coupons.length > 0, today);
  return (
    <CouponsView
      coupons={coupons}
      links={links}
      campaigns={campaigns}
      properties={properties}
      today={today}
      origin={useOrigin()}
      brand={profile?.businessName ?? ""}
      couponHref={couponPath}
      newCouponHref={couponPath("new")}
      duplicateHref={duplicateCouponHref}
      filters={filters}
      onFiltersChange={(next) => {
        router.replace(withSearch(adminMarketingPath("coupons"), writeCouponFilters(next)), { scroll: false });
      }}
      net={net}
      actions={actions}
    />
  );
}

/** `couponId` is "new" for the builder. */
export function MarketingCouponScreen({ couponId }: { couponId: string }) {
  const router = useRouter();
  const isNew = couponId === "new";
  const fromCouponId = useSearchParams().get("from") ?? undefined;
  const [quoteOpened, setQuoteOpened] = useState(false);
  // Read when the quote test opens (the Test tab, or "Test a quote" on a new coupon).
  const services = usePaginatedQuery(api.marketing.queries.listQuoteServices, quoteOpened ? {} : "skip", { initialNumItems: 20 });
  // getCoupon takes the raw route param and returns null for ids that don't resolve, so typos show "Coupon not found".
  const detail = useQuery(api.marketing.queries.getCoupon, isNew ? "skip" : { couponId });
  const coupons = useQuery(api.marketing.queries.listCoupons, {});
  const campaigns = useQuery(api.marketing.queries.listCampaignOptions, {});
  const properties = useQuery(api.marketing.queries.catalog, {});
  const profile = useQuery(api.settings.settings.publicProfile, {});
  const scopeOptions = useQuery(api.marketing.queries.couponScopeOptions, {});
  const marketing = useMarketingActions();
  const quick = useCouponQuickApi();
  const actions = useMemo(() => ({ ...marketing, ...quick }), [marketing, quick]);
  return (
    <CouponEditor
      fromCouponId={isNew ? fromCouponId : undefined}
      duplicateHref={duplicateCouponHref}
      linkHref={linkOnLinksPage}
      detail={detail}
      scopeOptions={scopeOptions}
      onQuoteOpen={() => setQuoteOpened(true)}
      serviceCatalog={{
        choices: services.results,
        loading: services.isLoading,
        loadMore: services.status === "CanLoadMore" ? () => services.loadMore(20) : undefined,
      }}
      isNew={isNew}
      coupons={coupons}
      campaigns={campaigns}
      properties={properties}
      today={useToday()}
      listHref={adminMarketingPath("coupons")}
      origin={useOrigin()}
      brand={profile?.businessName ?? ""}
      actions={actions}
      // Saved: the new coupon's own page shows the same form. The builder is this page's only editor,
      // and a save that finishes after staff left doesn't move them.
      onCreated={(id) => router.replace(couponPath(id), { ignoreBlocker: true, onlyWhileOn: couponPath("new") })}
      history={couponHistory}
      refusals={couponRefusals}
    />
  );
}
