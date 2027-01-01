import { monthEnd } from "convex/shared/marketingReport";
import type { Href } from "@/platform/href";
import { Info } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { InfoTip } from "@/components/ui/info-tip";
import { MotionFeatures } from "@/components/ui/lazy-motion";
import { Stat } from "@/components/ui/stat";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { pluralize } from "../../admin-bulk";
import { formatDateRange, formatMoney } from "@/shared/format";
import { useMarketingAccess } from "../MarketingAccess";
import type { FigureChange, HeadlineChanges } from "./period-change";
import { PeriodChange } from "./PeriodChange";
import { formatPercent, formatRoas, heldForLater, refundedAfter, type BusinessTotals, type HeldMoney, type Prepared, type Roas } from "./report-model";
import { formatResort, staffDate } from "@/shared/format/dates";
import { resortMidnight } from "convex/shared/time";

// Short captions stay on the surface; attribution and formulas live in the information tip.
const HINTS: Record<string, string> = {
  Collected: "Payments in this period",
  Refunds: "Refunds in this period",
  "First-payment sales": "First paid in this period",
  "Coupon savings": "Taken off by coupons",
  "Tracked visits": "With tracking consent",
  "Paid bookings": "From tracked links",
  "Booked rate": "Distinct converted sessions ÷ tracked visits",
};

// One short line per tracking source, shown when its segment or legend row is pressed (335).
const TRACKING_ABOUT: Record<string, string> = {
  tracked: "Bookings from a campaign link or a QR code scanned at checkout.",
  unknown: "Website bookings with no tracked link (typed address, declined consent or another device).",
  staff: "Admin bookings, checkout orders and desk payments.",
  messaging: "Stays booked through LINE, WhatsApp, Messenger or Instagram.",
  told: "Untracked stays where staff recorded Heard from (never in tracked figures or ROAS).",
};

/** A figure with its change against the previous period beside it (wrapping under it when narrow). */
const withChange = (value: ReactNode, change: FigureChange | null | undefined) =>
  change ? <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">{value}<PeriodChange change={change} /></span> : value;

function SecondaryMetric({
  label,
  value,
  info,
  hint,
  inlineDefinitions,
  children,
}: {
  label: string;
  value: ReactNode;
  info: ReactNode;
  hint?: string;
  inlineDefinitions: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const defId = useId();
  const aboutLabel = `About ${label.toLowerCase()}`;

  if (!inlineDefinitions) {
    return (
      <Stat
        label={label}
        value={value}
        info={info}
        hint={hint}
        className="gap-1 rounded-none border-0 bg-transparent px-0 py-2 shadow-none sm:px-0 sm:py-2"
      >
        {children}
      </Stat>
    );
  }

  return (
    <div data-slot="stat" className="grid min-w-0 content-start gap-1 py-3">
      <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <span>{label}</span>
        <button
          type="button"
          aria-label={aboutLabel}
          aria-expanded={open}
          aria-controls={defId}
          onClick={() => setOpen((current) => !current)}
          className={cn(
            "relative inline-grid size-5 shrink-0 place-items-center rounded-full align-middle text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            // A 44px touch target without shifting the label row.
            "after:absolute after:-inset-3 after:content-['']",
            open && "text-gold-text",
          )}
        >
          <Info aria-hidden className="size-4" />
        </button>
      </div>
      <p className="wrap-anywhere font-sans text-[26px] leading-tight font-semibold tabular-nums tracking-tight text-foreground">
        {value}
      </p>
      {hint ? <p className="text-balance text-[13px] text-muted-foreground" title={hint}>{hint}</p> : null}
      <div
        id={defId}
        hidden={!open}
        className="mt-1 mb-0.5 rounded-[10px] bg-secondary px-2.5 py-2 text-[13px] leading-5 text-secondary-foreground"
      >
        {open ? info : null}
      </div>
      {children}
    </div>
  );
}

function Tile({ label, value, change, children, hint, inlineDefinitions }: { label: string; value: ReactNode; change?: FigureChange | null; children: ReactNode; hint?: string; inlineDefinitions: boolean }) {
  return <SecondaryMetric label={label} value={withChange(value, change)} info={children} hint={hint ?? HINTS[label]} inlineDefinitions={inlineDefinitions} />;
}

const Strong = ({ children }: { children: ReactNode }) => <span className="font-medium text-foreground">{children}</span>;

function AddSpendLink({ onClick, label = "Add spend" }: { onClick: () => void; label?: string }) {
  const { capabilities } = useMarketingAccess();
  if (!capabilities.spend) return null;
  return (
    <Button type="button" size="sm" variant="ghost" onClick={onClick} className="-ms-2 text-foreground underline underline-offset-4 hover:bg-muted">
      {label}
    </Button>
  );
}

function RoasTile({ roas, change, eligible, campaignsHref, onAddSpend, inlineDefinitions }: { roas: Roas; change?: FigureChange | null; eligible: string[]; campaignsHref: Href; onAddSpend: (campaignIds: string[]) => void; inlineDefinitions: boolean }) {
  const { capabilities } = useMarketingAccess();
  const info = roas.kind === "all_properties_only" ? "All properties only: spend isn’t split by property."
    : roas.kind === "missing" ? `No spend entered for these dates.${capabilities.spend ? " Record it from Campaigns → Spend." : ""}`
      : `${formatMoney(Math.round(roas.net))} net ÷ ${formatMoney(Math.round(roas.spend))} spend · ${pluralize(roas.campaigns, "campaign")} with spend${roas.missing.length ? ` · ${pluralize(roas.missing.length, "more campaign")} with sales have no spend` : ""}. Shows what came back, not that the ads caused it.`;
  const missing = roas.kind === "missing" ? roas.campaignIds : roas.kind === "value" ? roas.missing : [];
  const addable = missing.filter((id) => eligible.includes(id));
  return (
    <SecondaryMetric
      label="Return on ad spend"
      value={roas.kind === "value" ? withChange(formatRoas(roas.value), change) : "—"}
      info={info}
      hint={roas.kind === "all_properties_only" ? "All properties only" : roas.kind === "missing" ? "No spend entered" : `${pluralize(roas.campaigns, "campaign")} included${roas.missing.length ? ` · ${roas.missing.length} excluded (no spend)` : ""}`}
      inlineDefinitions={inlineDefinitions}
    >
      {addable.length ? <div className="pt-1"><AddSpendLink onClick={() => onAddSpend(addable)} /></div> : roas.kind === "missing" && capabilities.spend ? <ButtonLink href={campaignsHref} variant="link" size="sm" className="w-fit pointer-coarse:min-h-11 pointer-coarse:min-w-11">Review campaigns</ButtonLink> : null}
    </SecondaryMetric>
  );
}

const ALL_ONLY = "All properties only";

const shortDay = (day: string) => staffDate(resortMidnight(day));
/** "December" where the dates end with their month, else the last day. */
const periodEnd = (to: string) => (monthEnd(to) === to ? formatResort(resortMidnight(to), "MMMM") : shortDay(to));

const HELD_WORDS: Record<HeldMoney["parts"][number]["what"], string> = { check_in: "Check-in", appointment: "Appointment", cancelled: "Cancelled" };

function HeldSplit({ split }: { split: HeldMoney }) {
  const parts = [
    { key: "earned", amount: split.earned, color: "var(--primary)" },
    { key: "held", amount: split.held, color: "var(--chart-s5)" },
  ];
  const dot = (color: string) => <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />;
  return (
    <div data-slot="held-split" className="grid gap-1.5 text-[13px]">
      <div aria-hidden className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full">
        {parts.filter((part) => part.amount > 0).map((part) => <span key={part.key} className="block h-2 rounded-full" style={{ flex: `${part.amount} 1 0`, background: part.color }} />)}
      </div>
      <p className="flex items-center gap-2">
        {dot(parts[0]!.color)}
        <span className="flex-1 text-muted-foreground">Earned by {shortDay(split.after)}</span>
        <span className="money font-medium text-foreground">{formatMoney(split.earned)}</span>
      </p>
      <Disclosure
        label={<span className="flex flex-wrap items-center gap-2">{dot(parts[1]!.color)}<span>Held for later months</span><span className="money font-semibold">{formatMoney(split.held)}</span></span>}
        contentClassName="grid gap-2 pt-1"
      >
        <ul aria-label="Held for later months" className="grid gap-2">
          {split.parts.map((part, index) => (
            <li key={`${part.id}:${index}`} className="flex items-start justify-between gap-3">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="block text-foreground">{part.label}{part.ref ? ` · ${part.ref}` : ""}</span>
                <span className="text-muted-foreground">{HELD_WORDS[part.what]} {shortDay(part.day)}</span>
              </span>
              <span className="money shrink-0 font-medium text-foreground">{formatMoney(part.amount)}</span>
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground">Money counts on the day it was paid; a stay is earned in the month it checks in, an appointment in the month it takes place, a cancelled one when it was cancelled. Packages and gift vouchers count when sold.</p>
      </Disclosure>
    </div>
  );
}

/** What the change on each figure compares, or why there is none. */
export type ComparedWith =
  | { state: "shown"; latest: { from: string; to: string }; previous: { from: string; to: string }; throughYesterday: boolean }
  | { state: "incomplete" }
  | { state: "today" };

function comparedLine(compared: ComparedWith) {
  if (compared.state === "incomplete") return "No change shown: the previous period is incomplete";
  if (compared.state === "today") return "No change shown until today is over";
  const previous = formatDateRange(compared.previous.from, compared.previous.to);
  return compared.throughYesterday ? `Change to yesterday: ${formatDateRange(compared.latest.from, compared.latest.to)} vs ${previous}` : `Change vs ${previous}`;
}

export function DashboardTiles({ p, totals, changes, comparedWith, onAddSpend, campaignsHref, afterTotal }: {
  p: Prepared;
  totals: BusinessTotals;
  /** Each figure's change against the previous period, once that read is in. */
  changes?: HeadlineChanges;
  /** The previous period; `incomplete` when its read was cut short, so nothing is compared. */
  comparedWith?: ComparedWith;
  onAddSpend: (campaignIds: string[]) => void;
  campaignsHref: Href;
  /** On a phone: what stands between the total and the other figures. */
  afterTotal?: ReactNode;
}) {
  const { tracked, unknown, staff, messaging, all } = totals;
  const isPhone = useIsMobile(640);
  const [selectedPart, setSelectedPart] = useState<string | null>(null);
  const partTipId = useId();
  const eligible = p.report.campaigns.filter((campaign) => campaign.status === "active").map((campaign) => campaign.id);
  const tiles = p.cash ? (
    <>
      <Tile key="cash-collected" label="Collected" value={formatMoney(all.collected)} change={changes?.collected} inlineDefinitions={isPhone}>
        Payments received in range, Bangkok time (THB) · tracked <Strong>{formatMoney(tracked.collected)}</Strong>
      </Tile>
      <Tile key="cash-refunds" label="Refunds" value={formatMoney(all.refunded)} change={changes?.refunds} inlineDefinitions={isPhone}>
        Refunds dated in range (lowers net, keeps sale counted) · tracked <Strong>{formatMoney(tracked.refunded)}</Strong>
      </Tile>
      <Tile key="cash-first-payment" label="First-payment sales" value={all.paid.toLocaleString("en-US")} change={changes?.firstPaid} inlineDefinitions={isPhone}>
        Sales first paid in range (partial payments count) · tracked <Strong>{tracked.paid.toLocaleString("en-US")}</Strong> · {pluralize(all.couponOnlySettlements, "coupon-only checkout settlement")}
      </Tile>
      <Tile key="cash-discounts" label="Coupon savings" value={formatMoney(all.discount)} change={changes?.discounts} inlineDefinitions={isPhone}>
        Coupon discounts at first payment or settlement (excludes direct offer and custom prices) · tracked <Strong>{formatMoney(tracked.discount)}</Strong>
      </Tile>
      <RoasTile key="cash-roas" roas={totals.roas} change={changes?.roas} eligible={eligible} campaignsHref={campaignsHref} onAddSpend={onAddSpend} inlineDefinitions={isPhone} />
    </>
  ) : (
    <>
      <Tile key="cohort-visits" label="Tracked visits" value={totals.trackedSessions === null ? "—" : totals.trackedSessions.toLocaleString("en-US")} change={changes?.visits} inlineDefinitions={isPhone}>
        {totals.trackedSessions === null ? ALL_ONLY : "Consented visits started in range, direct arrivals included (visits, not people)."}
      </Tile>
      <Tile key="cohort-paid" label="Paid bookings" value={tracked.paid.toLocaleString("en-US")} change={changes?.paid} inlineDefinitions={isPhone}>
        {tracked.paid.toLocaleString("en-US")} of {all.paid.toLocaleString("en-US")} paid stays came from tracked links. {pluralize(all.paidOther, "checkout order")}: money only.
      </Tile>
      <Tile key="cohort-rate" label="Booked rate" hint={totals.trackedSessions === null ? ALL_ONLY : `${totals.convertedSessions.toLocaleString("en-US")} converted sessions / ${totals.trackedSessions.toLocaleString("en-US")} visits`} value={totals.conv === null ? "—" : formatPercent(totals.conv)} change={changes?.rate} inlineDefinitions={isPhone}>
        {totals.trackedSessions === null ? ALL_ONLY : "Visits that led to a paid web stay ÷ all tracked visits, direct ones included. Each visit counts once."}
      </Tile>
      <Tile key="cohort-discounts" label="Coupon savings" value={formatMoney(tracked.discount)} change={changes?.discounts} inlineDefinitions={isPhone}>
        Coupon discounts on tracked sales (direct offer excluded) · <Strong>{formatMoney(all.discount)}</Strong> business total
      </Tile>
      <RoasTile key="cohort-roas" roas={totals.roas} change={changes?.roas} eligible={eligible} campaignsHref={campaignsHref} onAddSpend={onAddSpend} inlineDefinitions={isPhone} />
    </>
  );

  const parts = [
    { key: "tracked", label: "Tracked links", money: tracked, color: "var(--primary)" },
    { key: "unknown", label: "Not tracked", money: unknown, color: "var(--chart-s0)" },
    { key: "staff", label: "Staff-entered", money: staff, color: "var(--chart-s0b)" },
    { key: "messaging", label: "Messaging", money: messaging, color: "var(--chart-s5)" },
    // A neutral, untracked-style tone that no chart series uses, so it never reads as a tracked source.
    { key: "told", label: "Told staff", money: totals.told, color: "var(--muted-foreground)" },
  ].filter((part) => part.key === "tracked" || part.money.sales > 0 || part.money.net < 0);
  const hasNegativeNet = parts.some((part) => part.money.net < 0);
  const activePart = parts.find((part) => part.key === selectedPart) ?? null;
  const togglePart = (key: string) => setSelectedPart((current) => (current === key ? null : key));
  const split = heldForLater(p, all.net);
  const later = refundedAfter(p);

  const trackingBreakdown = <>
    {hasNegativeNet ? <p className="text-[13px] text-muted-foreground">Refunds exceed income for some sources.</p> : (
      /* The same choice as the list under it, for a mouse or a finger; the keyboard and a screen reader use the list. */
      <div aria-hidden data-slot="tracking-bar" className="flex h-2.5 w-full gap-0.5">
        {parts.filter((part) => part.money.net > 0).map((part) => {
          const on = selectedPart === part.key;
          return (
            <button
              key={part.key}
              type="button"
              tabIndex={-1}
              onClick={() => togglePart(part.key)}
              className={cn(
                "relative block h-2.5 min-w-2 cursor-pointer rounded-full transition-opacity focus:outline-none pointer-coarse:after:absolute pointer-coarse:after:-inset-y-4 pointer-coarse:after:inset-x-0 pointer-coarse:after:content-['']",
                selectedPart && !on ? "opacity-35" : "opacity-100",
              )}
              style={{ flex: `${Math.abs(part.money.net)} 1 0`, background: part.color }}
            />
          );
        })}
      </div>
    )}
    <ul aria-label="Net collected by tracking" className="grid gap-0.5 text-[13px] text-muted-foreground">
      {parts.map((part) => {
        const on = selectedPart === part.key;
        return (
          <li key={part.key}>
            <button
              type="button"
              aria-pressed={on}
              aria-controls={partTipId}
              onClick={() => togglePart(part.key)}
              className={cn(
                "flex min-h-8 w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11",
                on && "bg-muted text-foreground",
              )}
            >
              <span aria-hidden className={cn("size-2 shrink-0 rounded-full", on && "ring-2 ring-foreground/40 ring-offset-1 ring-offset-background")} style={{ background: part.color }} />
              <span className="flex-1">{part.label}</span>
              <span className="money font-medium text-foreground">{formatMoney(part.money.net)}</span>
            </button>
          </li>
        );
      })}
    </ul>
    <p id={partTipId} role="status" hidden={!activePart} className="rounded-md bg-secondary px-2.5 py-2 text-xs leading-5 text-secondary-foreground">
      {activePart ? (
        <>
          <span className="font-semibold text-foreground">{activePart.label}:</span> {TRACKING_ABOUT[activePart.key]}
        </>
      ) : null}
    </p>
  </>;

  return (
    <MotionFeatures>
    <section aria-labelledby="kpi-title" className="grid min-w-0 gap-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 id="kpi-title" className="text-base font-semibold text-foreground">{p.cash ? "Money in and out" : "Results from tracked links"}</h2>
          {comparedWith ? (
            <p data-slot="compared-with" className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>{comparedLine(comparedWith)}</span>
              <InfoTip label="About the change">
                Each figure against the same number of days just before these dates, with the same view and filters. Rates and ROAS show the difference; other figures the percentage change.
                {comparedWith.state === "shown" && comparedWith.throughYesterday ? " Today isn’t over, so both periods end yesterday and have the same number of days." : ""}
                {p.cash ? "" : " On sale dates, the later period has had less time for its bookings to be paid, so it can look lower."}
              </InfoTip>
            </p>
          ) : null}
        </div>
      </header>
      {/* Calm layout: hero figure separated by thin lines, secondary metrics sit directly on the page without boxes. */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-b border-border pb-4 md:grid-cols-5">
        <Stat hero label={p.cash ? "Business net" : "Tracked net"} value={withChange(formatMoney(p.cash ? all.net : tracked.net), changes?.hero)} hint={p.cash ? "Collected minus refunds" : undefined}
          info="Collected minus refunds (not profit: costs, commissions and taxes stay in). Business total includes untracked, staff and messaging sales."
          className="@container col-span-2 flex flex-col gap-2 rounded-none border-0 bg-transparent p-0 shadow-none sm:p-0 md:border-e md:border-border md:pe-6 [&>p:first-of-type]:wrap-anywhere [&>p:first-of-type]:text-[clamp(1.75rem,12cqi,2.5rem)]">
          <div className="mt-1 grid gap-2 border-t border-border pt-2">
            {!p.cash ? <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-[13px] text-muted-foreground">Business total</span>
              <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                <span className="money text-lg font-semibold">{formatMoney(all.net)} <span className="text-xs font-normal text-muted-foreground">net</span></span>
                <PeriodChange change={changes?.business} />
              </span>
            </div> : null}
            {later > 0 ? <p data-slot="refunded-after" className="text-[13px] text-muted-foreground">By sale date: <span className="money">{formatMoney(later)}</span> refunded after {periodEnd(p.report.to)} is taken off.</p> : null}
            {split ? <HeldSplit split={split} /> : null}
            {p.cash && !p.report.heldRead ? <p role="status" className="text-[13px] text-muted-foreground">Couldn’t work out how much is held for later months. Try fewer days.</p> : null}
            {hasNegativeNet ? <div className="grid gap-3">{trackingBreakdown}</div> : <>
              <Disclosure label="Tracking breakdown" className="sm:hidden" contentClassName="grid gap-3">{trackingBreakdown}</Disclosure>
              <div className="hidden gap-2 sm:grid">{trackingBreakdown}</div>
            </>}
          </div>
        </Stat>
        {afterTotal ? <div className="col-span-2 grid min-w-0 gap-4">{afterTotal}</div> : null}
        <div
          data-slot="secondary-metrics"
          className="col-span-2 grid grid-cols-1 max-sm:divide-y max-sm:divide-border sm:grid-cols-2 sm:gap-x-6 sm:gap-y-2 md:col-span-3 lg:grid-cols-3 sm:[&>*:last-child:nth-child(odd)]:col-span-2"
        >
          {tiles}
        </div>
      </div>
    </section>
    </MotionFeatures>
  );
}
