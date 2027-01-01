import type { Href } from "@/platform/href";
import type { Id } from "convex/_generated/dataModel";
import { ChevronRight, Plus, TicketPercent } from "lucide-react";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Toast } from "@/components/ui/toast";
import { StatusBadge } from "../StatusBadge";
import { EmptyState, SearchBox, SkeletonRows } from "../admin-bulk";
import { useMarketingAccess } from "./MarketingAccess";
import { FirstRunEmpty, UsageBar, countTabs } from "./MarketingBits";
import { CouponQrDialog, type CouponQrActions } from "./CouponQrDialog";
import { PartialResults, readRow } from "./ListResults";
import { MenuButton, SwapIn, couponMenu, useCouponQuickActions, type CouponQuickApi } from "./CouponQuickActions";
import { ALL_CAMPAIGNS, DEFAULT_COUPON_FILTERS, NO_CAMPAIGN, couponQuick, type CouponFilters, type CouponTab } from "./coupon-quick-actions";
import { formatDateRange, formatMoney } from "@/shared/format";
import { COUPON_STATE, benefitLabel, couponState, scopeLabel, shortUrl, usageLabel, type CouponState } from "./marketing-format";
import type { CampaignOption, CouponRow, LinkRow, MarketingProperty } from "./types";

const TAB_ORDER: CouponState[] = ["active", "scheduled", "sold_out", "budget_used", "expired", "paused", "draft", "archived"];

/** Net · 30 d for the listed coupons (from the shared marketing.listResults cache), read once per 5 minutes. */
export type CouponNet =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; from: string; to: string; truncated: boolean; ready: boolean; behind: number; rows: readonly { couponId: Id<"coupons">; paidStays: number; net: number }[] };

type CouponsViewProps = {
  coupons?: CouponRow[];
  /** The links that suggest each coupon, for Copy link and the QR card. */
  links?: LinkRow[];
  campaigns?: CampaignOption[];
  properties?: MarketingProperty[];
  today: string;
  /** Site origin the short links live on, and the name printed on the QR card. Empty: no Copy link. */
  origin?: string;
  brand?: string;
  couponHref: (couponId: Id<"coupons">) => Href;
  newCouponHref: Href;
  /** The builder prefilled from a coupon (Duplicate). */
  duplicateHref?: (couponId: Id<"coupons">) => Href;
  /** Status tab, search and campaign, kept in the page URL by MarketingCouponsScreen. */
  filters?: CouponFilters;
  onFiltersChange?: (filters: CouponFilters) => void;
  net?: CouponNet;
  /** Absent: rows only open the coupon. */
  actions?: CouponQuickApi & CouponQrActions;
};

export function CouponsView({ coupons, links, campaigns, properties, today, origin = "", brand = "", couponHref, newCouponHref, duplicateHref, filters, onFiltersChange, net, actions }: CouponsViewProps) {
  const { capabilities } = useMarketingAccess();
  const router = useRouter();
  const [localFilters, setLocalFilters] = useState(DEFAULT_COUPON_FILTERS);
  const current = filters ?? localFilters;
  const changeFilters = onFiltersChange ?? setLocalFilters;
  const { tab, query } = current;
  const campaign = current.campaign === ALL_CAMPAIGNS || current.campaign === NO_CAMPAIGN || !campaigns || campaigns.some((item) => item._id === current.campaign) ? current.campaign : ALL_CAMPAIGNS;
  const setTab = (next: CouponTab) => changeFilters({ ...current, campaign, tab: next });
  const setQuery = (next: string) => changeFilters({ ...current, campaign, query: next });
  const setCampaign = (next: string) => changeFilters({ ...current, campaign: next });
  const quick = useCouponQuickActions(actions ?? { setCouponStatus: async () => null });
  const [qrId, setQrId] = useState<Id<"coupons"> | null>(null);

  const all = coupons ?? [];
  const allLinks = links ?? [];
  const stateOf = (coupon: CouponRow) => couponState(coupon, today);
  const villaName = (slug: string) => properties?.find((property) => property.slug === slug)?.name ?? slug;
  const q = query.trim().toLowerCase().replace(/\s+/g, "");
  const matching = all
    .filter((coupon) => campaign === ALL_CAMPAIGNS || (campaign === NO_CAMPAIGN ? !coupon.campaignId : coupon.campaignId === campaign))
    .filter((coupon) => !q || [coupon.code, coupon.campaignName ?? "", benefitLabel(coupon.rules.benefit)].join("").toLowerCase().replace(/\s+/g, "").includes(q));
  const shown = matching.filter((coupon) => tab === "all" ? coupon.status !== "archived" : stateOf(coupon) === tab);
  const tabs: { value: CouponTab; label: string; n: number }[] = [
    { value: "all", label: "All", n: matching.filter((coupon) => coupon.status !== "archived").length },
    ...TAB_ORDER.map((state) => ({ value: state, label: COUPON_STATE[state].label, n: matching.filter((coupon) => stateOf(coupon) === state).length })).filter(
      (item) => item.n > 0 || item.value === "active" || item.value === tab,
    ),
  ];

  const qrCoupon = qrId ? all.find((coupon) => coupon._id === qrId) : undefined;
  const menu = (coupon: CouponRow) => {
    if (!actions) return [];
    const can = couponQuick(coupon, allLinks, today, capabilities);
    const url = can.liveLink && origin ? shortUrl(origin, can.liveLink.shortUrlPath) : undefined;
    return couponMenu(coupon, can, quick, {
      shareUrl: url?.full,
      shareLabel: url?.display,
      onQr: origin ? () => setQrId(coupon._id) : undefined,
      onDuplicate: duplicateHref ? () => router.push(duplicateHref(coupon._id)) : undefined,
      extendable: Boolean(actions.changeCouponEnd),
    }, ["copyLink", "qr", "copyCode", "status", "extend", "endToday", "duplicate"]);
  };
  // A read that stopped early shows as on Links and Campaigns (ListResults): "Partial", ≥ on the rows
  // it counted, — on the rows it never reached.
  const ready = net?.status === "ready" ? net : null;
  const netRows = ready ? new Map(ready.rows.map((row) => [row.couponId as string, row])) : null;
  const netTip = (
    <InfoTip label="About Net · 30 d">
      Collected less refunds on stays and checkout orders that used the code, made in the 30 days before today{ready ? ` (${formatDateRange(ready.from, ready.to)})` : ""}. “Paid” counts paid stays. As on the Dashboard’s Coupon tab for Last 30 days.
    </InfoTip>
  );
  const netCell = (coupon: CouponRow, inline = false) => {
    if (!net || net.status === "loading") return <Skeleton className="ms-auto h-4 w-14" />;
    if (!ready || !netRows) return <span className="text-muted-foreground" title="Not available">—</span>;
    const figures = readRow(netRows.get(coupon._id), ready.truncated || !ready.ready);
    if (figures === "none") return <span className="text-muted-foreground" title="No sales with this code in the last 30 days">—</span>;
    if (figures === "unknown") return <span className="text-muted-foreground"><span aria-hidden>—</span><span className="sr-only">{ready.ready ? "Not counted, the read stopped early" : "Not counted yet"}</span></span>;
    const atLeast = figures.atLeast ? <><span aria-hidden>≥</span><span className="sr-only">at least </span></> : null;
    return (
      <SwapIn swapKey={`${figures.net}:${figures.paidStays}:${figures.atLeast}`} className={inline ? "gap-1" : "grid justify-items-end"}>
        <span className="font-semibold tabular-nums text-foreground">{atLeast}{formatMoney(figures.net)}</span>
        <span className="text-xs tabular-nums text-muted-foreground">{atLeast}{figures.paidStays.toLocaleString("en-US")} paid</span>
      </SwapIn>
    );
  };

  return (
    <div className="mx-auto w-full min-w-0 max-w-7xl px-4 py-4 sm:px-6 max-sm:px-0">
      <Toast {...quick.toast} />
      <section className="min-w-0 border border-border bg-card max-sm:border-x-0 max-sm:bg-transparent">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <p className="min-w-0 flex-[1_1_12rem] text-sm text-muted-foreground">Codes guests use at checkout or reception.</p>
          {all.length ? (
            <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto lg:flex-nowrap">
              <SearchBox value={query} onChange={setQuery} label="Search codes" />
              <Select value={campaign} onValueChange={setCampaign}>
                <SelectTrigger className="h-9 w-full rounded-lg sm:w-52" aria-label="Campaign">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_CAMPAIGNS}>All campaigns</SelectItem>
                  {(campaigns ?? []).map((item) => (
                    <SelectItem key={item._id} value={item._id}>
                      {item.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={NO_CAMPAIGN}>No campaign</SelectItem>
                </SelectContent>
              </Select>
              {capabilities.draft ? <ButtonLink href={newCouponHref} size="sm" className="w-full sm:w-auto">
                <Plus aria-hidden className="size-4" />
                New coupon
              </ButtonLink> : null}
            </div>
          ) : null}
        </div>

        {coupons === undefined ? (
          <SkeletonRows label="Loading coupons" />
        ) : all.length === 0 ? (
          <FirstRunEmpty
            icon={TicketPercent}
            title="No coupons yet"
            description={
              <>
                A coupon is a code guests type at checkout, like <span className="font-mono font-semibold text-foreground">DCNT-F1-20</span>. The rules you
                save decide the discount; the code is only a label.
              </>
            }
          >
            {capabilities.draft ? <ButtonLink href={newCouponHref} size="sm">
              <Plus aria-hidden className="size-4" />
              New coupon
            </ButtonLink> : null}
            <p className="mt-2 max-w-md text-xs text-muted-foreground">You don’t need one to track links: website guests already get the direct offer.</p>
          </FirstRunEmpty>
        ) : (
          <>
            <div className="px-4 pt-3">
              <SegmentedTabs
                label="Coupon status"
                controls="marketing-coupons-list"
                value={tab}
                onValueChange={setTab}
                tabs={countTabs(tabs)}
              />
            </div>
            <div id="marketing-coupons-list">
              {shown.length === 0 ? (
                <EmptyState
                  action={
                    <Button type="button" size="sm" variant="ghost" onClick={() => changeFilters(DEFAULT_COUPON_FILTERS)}>
                      Show all coupons
                    </Button>
                  }
                >
                  {q ? `No coupons match “${query.trim()}”.` : "No coupons here."}
                </EmptyState>
              ) : (
                <>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-left text-sm">
                      <thead className="admin-eyebrow border-b border-border bg-muted/40">
                        <tr>
                          <th scope="col" className="px-4 py-3">
                            Code
                          </th>
                          <th scope="col" className="px-4 py-3">
                            Benefit
                          </th>
                          <th scope="col" className="hidden px-4 py-3 lg:table-cell">
                            Scope
                          </th>
                          <th scope="col" className="hidden px-4 py-3 xl:table-cell">
                            Booking window
                          </th>
                          <th scope="col" className="w-40 px-4 py-3">
                            Usage
                          </th>
                          <th scope="col" className="whitespace-nowrap px-4 py-3 text-right">
                            <span className="inline-flex items-center gap-1">
                              Net · 30 d
                              {netTip}
                              <PartialResults results={ready} />
                            </span>
                          </th>
                          <th scope="col" className="px-4 py-3">
                            Status
                          </th>
                          <th scope="col" className="py-3 pe-3">
                            <span className="sr-only">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {shown.map((coupon) => {
                          const state = stateOf(coupon);
                          return (
                            <tr key={coupon._id} className="border-b border-border align-top last:border-b-0 hover:bg-muted/30">
                              <td className="px-4 py-3">
                                <Link
                                  href={couponHref(coupon._id)}
                                  className="rounded font-mono font-semibold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {coupon.code}
                                </Link>
                                <span className="block text-xs text-muted-foreground">
                                  {coupon.campaignName ?? "No campaign"} · v{coupon.currentVersion}
                                </span>
                              </td>
                              <td className="px-4 py-3">
                                <span className="font-medium text-foreground">{benefitLabel(coupon.rules.benefit)}</span>
                                {coupon.rules.benefit.kind === "percent" && coupon.rules.maxSaving ? (
                                  <span className="block text-xs text-muted-foreground">up to {formatMoney(coupon.rules.maxSaving)}</span>
                                ) : null}
                              </td>
                              <td className="hidden px-4 py-3 text-muted-foreground lg:table-cell">{scopeLabel(coupon.rules.scope, coupon.rules.propertySlugs, villaName, coupon.rules.eligibleKinds)}</td>
                              <td className="hidden whitespace-nowrap px-4 py-3 text-muted-foreground xl:table-cell">
                                <SwapIn swapKey={`${coupon.rules.bookFrom}:${coupon.rules.bookTo}`}>{formatDateRange(coupon.rules.bookFrom, coupon.rules.bookTo)}</SwapIn>
                              </td>
                              <td className="px-4 py-3">
                                <div className="grid gap-1.5">
                                  <span className="text-xs tabular-nums text-foreground">{usageLabel(coupon.used, coupon.rules.usageLimit)}</span>
                                  <UsageBar used={coupon.used} limit={coupon.rules.usageLimit} label={`${coupon.code} uses`} />
                                </div>
                              </td>
                              <td className="whitespace-nowrap px-4 py-3 text-right">{netCell(coupon)}</td>
                              <td className="px-4 py-3">
                                <SwapIn swapKey={state}>
                                  <StatusBadge {...COUPON_STATE[state]} />
                                </SwapIn>
                              </td>
                              <td className="py-2 pe-3 text-right">
                                <div className="inline-flex items-center gap-1">
                                  <MenuButton iconOnly label={`More actions for ${coupon.code}`} actions={menu(coupon)} className="size-9" />
                                  <ButtonLink
                                    href={couponHref(coupon._id)}
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`Open ${coupon.code}`}
                                    className="size-9 text-muted-foreground hover:text-foreground"
                                  >
                                    <ChevronRight aria-hidden className="size-4" />
                                  </ButtonLink>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <PartialResults results={ready} className="flex border-b border-border px-4 py-2 md:hidden" />
                  <ul className="divide-y divide-border md:hidden">
                    {shown.map((coupon) => {
                      const state = stateOf(coupon);
                      return (
                        <li key={coupon._id} className="flex items-start">
                          <Link
                            href={couponHref(coupon._id)}
                            className="grid min-w-0 flex-1 gap-2 py-3 ps-4 pe-2 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          >
                            {/* With very large text the state goes under the code instead of breaking it. */}
                            <span className="flex flex-wrap items-start gap-2">
                              <span className="min-w-0 flex-[1_1_9rem]">
                                <span className="block break-all font-mono text-sm font-semibold text-foreground">{coupon.code}</span>
                                <span className="block text-xs text-muted-foreground">
                                  {benefitLabel(coupon.rules.benefit)} · {scopeLabel(coupon.rules.scope, coupon.rules.propertySlugs, villaName, coupon.rules.eligibleKinds)}
                                </span>
                              </span>
                              <SwapIn swapKey={state}>
                                <StatusBadge {...COUPON_STATE[state]} />
                              </SwapIn>
                            </span>
                            <span className="grid gap-1.5">
                              <span className="flex flex-wrap justify-between gap-x-2 text-xs">
                                <span className="text-muted-foreground">{formatDateRange(coupon.rules.bookFrom, coupon.rules.bookTo)}</span>
                                <span className="tabular-nums text-foreground">{usageLabel(coupon.used, coupon.rules.usageLimit)}</span>
                              </span>
                              <UsageBar used={coupon.used} limit={coupon.rules.usageLimit} label={`${coupon.code} uses`} />
                              <span className="flex items-baseline justify-between gap-2 text-xs">
                                <span className="text-muted-foreground">Net · 30 d</span>
                                {netCell(coupon, true)}
                              </span>
                            </span>
                          </Link>
                          <MenuButton iconOnly label={`More actions for ${coupon.code}`} actions={menu(coupon)} className="me-2 mt-2 size-11" />
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
            <p className="flex items-center gap-1.5 border-t border-border px-4 py-3 text-xs leading-relaxed text-muted-foreground">
              One code per booking; guests get the better offer.
              <InfoTip label="About coupons and the direct offer">
                Guests always get the better of the direct-booking offer or the code. A refund doesn’t give a use back.
              </InfoTip>
            </p>
          </>
        )}
      </section>
      {qrCoupon && actions ? (
        <CouponQrDialog
          open
          onClose={() => setQrId(null)}
          coupon={{ ...qrCoupon, links: allLinks.filter((link) => link.couponId === qrCoupon._id) }}
          campaigns={campaigns ?? []}
          properties={properties ?? []}
          origin={origin}
          brand={brand}
          today={today}
          actions={actions}
          canCreateCampaign={capabilities.draft}
        />
      ) : null}
    </div>
  );
}
