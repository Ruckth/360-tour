import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import type { AffiliateRow } from "convex/shared/marketingAffiliateTypes";
import { CATEGORIES, type PartnerType, type ProgrammeSettings } from "convex/shared/referralProgram";
import { resortTodayIso } from "convex/shared/time";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Row } from "@/components/ui/layout/row";
import { StatStrip } from "@/components/ui/stat";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatMoney } from "@/shared/format";
import { closeAddressPanel } from "@/platform/address-panel";
import { usePageSearchParams, useRouter } from "@/platform/navigation";
import { AffiliatesView } from "../AffiliatesView";
import { Callout, CopyButton } from "../MarketingBits";
import { useMarketingAccess } from "../MarketingAccess";
import { monthLabel, paydayText, plural, ratesLine, resortMonth, shortDate } from "./programme-copy";

type Period = "this_month" | "last_month";
type Overview = Extract<FunctionReturnType<typeof api.marketing.affiliateOverview.overview>, { enabled: true }>;
type Settings = ProgrammeSettings;

const noSubscribe = () => () => {};
const LIST = "divide-y divide-border rounded-lg border border-border";
const REVIEW = "/admin/marketing/affiliates?tab=review";
const PATH = "/admin/marketing/affiliates";
/** Invite partner › Add without invite: Overview with the full New partner form open. */
export const ADD_PARTNER_HREF = "/admin/marketing/affiliates?add=partner";

/** "Paid 5 Jan" for a monthly payday; the rule itself every two weeks. */
function paydayHint(payouts: Settings["payouts"]) {
  if (payouts.schedule !== "monthly") return `Paid ${paydayText(payouts)}`;
  const [year, month, day] = resortTodayIso().split("-").map(Number) as [number, number, number];
  const next = day <= payouts.payday ? { year, month } : month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return `Paid ${shortDate(`${next.year}-${String(next.month).padStart(2, "0")}-${String(payouts.payday).padStart(2, "0")}`)}`;
}

/**
 * Marketing › Affiliates › Overview: the month in numbers, what waits for a
 * decision and the top partners, above today's partner list. While AFFILIATE_PROGRAMME_ENABLED is off:
 * the partner list only. View referrals opens the Review tab for that partner. `invites`: new partners
 * come from the header's Invite partner (partner sign-in on), so the list has no second button; its
 * "Add without invite" opens the full New partner form here (`?add=partner`).
 */
export function OverviewTab({ invites = false }: { invites?: boolean }) {
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => "");
  const router = useRouter();
  const { capabilities } = useMarketingAccess();
  const params = usePageSearchParams();
  const requestedPartner = params.get("partner");
  const closeAdding = () => {
    const query = new URLSearchParams(params.toString());
    query.delete("add");
    const search = query.toString();
    closeAddressPanel(router, search ? `${PATH}?${search}` : PATH);
  };
  const [period, setPeriod] = useState<Period>("this_month");
  const partners = useQuery(api.marketing.affiliates.listAffiliates, {});
  const campaigns = useQuery(api.marketing.queries.listCampaignOptions, {});
  const coupons = useQuery(api.marketing.queries.listCoupons, {});
  const properties = useQuery(api.marketing.queries.catalog, {});
  const overview = useQuery(api.marketing.affiliateOverview.overview, { month: resortMonth(period === "this_month" ? 0 : 1) });
  const current = useQuery(api.marketing.program.current, {});
  const save = useMutation(api.marketing.commands.saveAffiliate.saveAffiliate);
  const status = useMutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus);
  const coupon = useMutation(api.marketing.commands.assignCoupon.assignCoupon);
  const saveCampaign = useMutation(api.marketing.commands.saveCampaign.saveCampaign);
  const focusedPartner = partners?.rows.find((row) => row._id === requestedPartner);
  const programme = overview?.enabled && current?.enabled ? { overview, current } : null;
  const viewReferrals = (id: string) => router.replace(`${REVIEW}&partner=${encodeURIComponent(id)}`, { scroll: false });
  return (
    <AffiliatesView
      origin={origin}
      partners={partners?.rows}
      partial={partners?.partial ?? false}
      portalEnabled={partners?.portalEnabled ?? false}
      campaigns={campaigns}
      coupons={coupons}
      properties={properties}
      canManage={capabilities.partners}
      actions={{ save, status, coupon, saveCampaign: capabilities.draft ? saveCampaign : undefined }}
      partnerTypes={current?.enabled ? current.settings.partners.types.map((type) => ({ value: type.id, label: type.name || "Unnamed type" })) : undefined}
      invitesInHeader={invites}
      newPartner={{ open: params.get("add") === "partner", onClose: closeAdding }}
      lead={programme ? (openPartner) => (
        <ProgrammeOverview
          overview={programme.overview}
          settings={programme.current.settings}
          partners={partners?.rows ?? []}
          origin={origin}
          period={period}
          onPeriod={setPeriod}
          onReview={() => router.replace(REVIEW, { scroll: false })}
          onOpenPartner={capabilities.partners ? openPartner : undefined}
          onViewReferrals={viewReferrals}
        />
      ) : undefined}
      focusedPartner={focusedPartner?._id}
      missingPartner={Boolean(requestedPartner && partners && !focusedPartner)}
      selectedPartner={focusedPartner?._id ?? "all"}
      onSelectPartner={viewReferrals}
    >
      {() => null}
    </AffiliatesView>
  );
}

function ProgrammeOverview({
  overview: o,
  settings,
  partners,
  origin,
  period,
  onPeriod,
  onReview,
  onOpenPartner,
  onViewReferrals,
}: {
  overview: Overview;
  settings: Settings;
  partners: AffiliateRow[];
  origin: string;
  period: Period;
  onPeriod: (period: Period) => void;
  onReview: () => void;
  onOpenPartner?: (id: string) => void;
  onViewReferrals: (id: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const balances = useQuery(api.marketing.referralLedger.partnerBalances, open ? {} : "skip");
  const month = monthLabel(o.month);
  const shortMonth = month.split(" ")[0] ?? month;
  const typeName = (id: string | null) => settings.partners.types.find((type) => type.id === id)?.name ?? null;
  const { prepicked } = o.needsDecision;
  // The badges' query ("99+" past its cap), so this line and the badges show one number.
  const waiting = useQuery(api.marketing.affiliateOverview.needsDecision, {});
  const review = waiting?.count ?? o.needsDecision.review;
  const reviewTitle = waiting?.more ? `${review}+ bookings need a decision` : `${plural(review, "booking")} need${review === 1 ? "s" : ""} a decision`;

  return (
    <section className="grid gap-4" aria-label="Programme overview">
      <PaneHeader
        title={month}
        description="Sales count in the month the booking was made."
        actions={
          <ToggleGroup variant="segmented" tone="subtle" sizing="fit" value={period} onValueChange={onPeriod} aria-label="Period">
            <ToggleGroupItem value="this_month">This month</ToggleGroupItem>
            <ToggleGroupItem value="last_month">Last month</ToggleGroupItem>
          </ToggleGroup>
        }
      />
      <StatStrip items={[
        {
          label: "Partner sales",
          value: formatMoney(o.partnerSales),
          hint: `${plural(o.partnerBookings, "booking")} · ${formatMoney(o.inviteSales)} from guest invites`,
          info: `What guests paid on bookings a partner brought in, ${month}, after refunds. Guest invites are counted apart.`,
        },
        {
          label: "Owed to partners",
          value: formatMoney(o.owed),
          hint: paydayHint(settings.payouts),
          info: `Commission on hold or approved and not paid yet, whatever month the sale was in. Payday is ${paydayText(settings.payouts)}.`,
        },
        {
          label: "Guest credit",
          value: formatMoney(o.guestCredit),
          hint: `${plural(o.guestReleased, "invite")} stayed`,
          info: `Resort credit released to guests whose invited friends stayed, ${month}.`,
        },
      ]} />
      {o.partial ? <Callout tone="warning">Some numbers may be short: there were more sales than this page reads at once.</Callout> : null}
      {review + prepicked > 0 ? (
        <ul className={LIST}>
          <Row
            tone={review ? "warning" : undefined}
            onClick={onReview}
            leading={<AlertTriangle className="size-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />}
            title={review ? reviewTitle : `${plural(prepicked, "booking")} picked automatically`}
            subtitle={review && prepicked ? `${prepicked} more picked automatically · check them in Review` : review ? "Two claim one sale, or a possible self-invite" : "Your claim order chose who gets them · check them in Review"}
            meta={<ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />}
          />
        </ul>
      ) : null}
      <section className="grid gap-2">
        <h3 className="text-sm font-semibold">Top partners · {shortMonth}</h3>
        {o.top.length ? (
          <ul className={LIST}>
            {o.top.map((top) => {
              const partner = partners.find((p) => p._id === top.affiliateId);
              const type = settings.partners.types.find((t) => t.id === top.partnerType);
              const own = settings.partners.overrides.filter((override) => override.affiliateId === top.affiliateId);
              const balance = balances?.rows.find((row) => row.affiliateId === top.affiliateId);
              const kind = [typeName(top.partnerType), top.ownRate ? "own rate" : null, plural(top.bookings, "booking")].filter(Boolean).join(" · ");
              return (
                <Row
                  key={top.affiliateId}
                  open={open === top.affiliateId}
                  onClick={() => setOpen((was) => (was === top.affiliateId ? null : top.affiliateId))}
                  leading={<span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-muted text-xs font-bold text-muted-foreground">{top.name.replace("@", "").charAt(0).toUpperCase()}</span>}
                  title={top.name}
                  subtitle={kind.charAt(0).toUpperCase() + kind.slice(1)}
                  meta={
                    <span className="grid text-end tabular-nums">
                      <span className="font-medium">{formatMoney(top.sales)}</span>
                      <span className="text-xs text-muted-foreground">{formatMoney(top.owed)} owed</span>
                    </span>
                  }
                  detail={open === top.affiliateId ? (
                    <div className="grid gap-2 py-3 text-sm">
                      {partner ? (
                        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="inline-flex min-w-0 items-center gap-1">
                            <span className="break-all font-mono text-xs">{partner.canonicalPath}</span>
                            <CopyButton text={`${origin}${partner.canonicalPath}`} label={`Copy ${partner.canonicalPath}`} />
                          </span>
                          <span className="text-xs text-muted-foreground">Codes: {partner.coupons.map((c) => c.code).join(", ") || "none"}</span>
                        </div>
                      ) : null}
                      <p className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-muted-foreground">Rate</span>
                        {own.length ? (
                          <>
                            <StatusBadge tone="accent" label="Own rate" />
                            {ratesLine(Object.fromEntries(CATEGORIES.map((category) => [
                              category,
                              own.find((item) => item.category === category)?.rate ?? type?.rates[category] ?? { kind: "off" },
                            ])) as PartnerType["rates"])}
                          </>
                        ) : type ? ratesLine(type.rates) : "No partner type: no commission"}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {balance
                          ? `${formatMoney(balance.onHold)} on hold · ${formatMoney(balance.payable)} payable · ${formatMoney(balance.paidThisYear)} paid this year`
                          : "Loading balances…"}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {onOpenPartner && partner && partner.status !== "archived" ? (
                          <Button size="sm" variant="outline" onClick={() => onOpenPartner(top.affiliateId)}>Open partner</Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={() => onViewReferrals(top.affiliateId)}>View referrals</Button>
                      </div>
                    </div>
                  ) : undefined}
                />
              );
            })}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            No partner sales in {month} yet.
          </p>
        )}
      </section>
    </section>
  );
}
