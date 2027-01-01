import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { CLAWBACK_MS, REVENUE_CAP, SCORE_WEIGHTS, TIER_FROM, type Lifecycle, type Tier } from "convex/shared/customerValue";
import { resortMidnight } from "convex/shared/time";
import { TriangleAlert } from "lucide-react";
import { useId, type ReactNode } from "react";
import { pluralize, SkeletonRows } from "@/components/admin/admin-bulk";
import { displayDate } from "@/components/admin/admin-bookings-shared";
import { formatMoney } from "@/shared/format";
import { Badge } from "@/components/ui/badge";
import { TierBadge } from "./TierBadge";
import { InfoTip } from "@/components/ui/info-tip";
import { HATCH } from "@/components/admin/PaidBar";
import { cn } from "@/lib/utils";
import { useResortBusinessDate, staffDate } from "@/shared/format/dates";

/** What everyone with Customers access gets about a customer's value (no score, margin or VIP flag). */
export type ValueSummary = Omit<NonNullable<FunctionReturnType<typeof api.pos.customerValue.customerValue>>, "finance">;
type Value = NonNullable<FunctionReturnType<typeof api.pos.customerValue.customerValue>>;
type Finance = NonNullable<Value["finance"]>;

/** The earned tiers, lowest first. */
export const EARNED_TIERS = ["bronze", "silver", "gold", "platinum"] as const satisfies readonly Tier[];
export type HeldTier = (typeof EARNED_TIERS)[number];
/** The tier basis (satang) where a tier starts on the ladder: Bronze comes with the first paid visit. */
export const tierStart = (tier: HeldTier) => (tier === "bronze" ? 0 : TIER_FROM[tier]);
/** What can and can't lower an earned tier ("it"), for the Value card and the tier ladder. */
export const TIER_CLAWBACK_NOTE = `Inactivity and partial refunds don't lower it; a void or full refund within ${Math.round(CLAWBACK_MS / 86_400_000)} days of reaching it can.`;

export const NEXT_TIER: Partial<Record<Tier, { name: string; from: number }>> = {
  none: { name: "Silver", from: TIER_FROM.silver }, bronze: { name: "Silver", from: TIER_FROM.silver },
  silver: { name: "Gold", from: TIER_FROM.gold }, gold: { name: "Platinum", from: TIER_FROM.platinum },
};

const LIFECYCLE: Record<Lifecycle, { label: string; hint: string }> = {
  new: { label: "New", hint: "No completed stay or paid visit yet." },
  active: { label: "Active", hint: "Staying, booked, or visited in the last 6 months." },
  drifting: { label: "Drifting", hint: "Last visit 6–12 months ago, nothing booked." },
  lapsed: { label: "Lapsed", hint: "Last visit 1–2 years ago, nothing booked." },
  lost: { label: "Lost", hint: "Last visit over 2 years ago, nothing booked." },
};

/** A resort date as a staff date with the year when it isn't this year: "14 Nov", "3 Mar 2025". */
export const resortDateLabel = (iso: string) => staffDate(resortMidnight(iso));

/** Where the guest is on `today`: departing today first, then in house, arriving, and the next booked stay. */
export function stayStatusLabel(value: Pick<ValueSummary, "stayStatus" | "stayDate"> | null, today: string) {
  if (!value?.stayDate || value.stayStatus === "none") return null;
  if (value.stayStatus === "in_house") return value.stayDate === today ? "Departing today" : "In house";
  if (value.stayDate === today) return "Arriving today";
  return value.stayDate > today ? `Arriving ${displayDate(value.stayDate)}` : null;
}

/** A figure with its name; `about` is the explanation behind ⓘ, `note` a second figure that stays in sight. */
function Fact({ label, value, about, note }: { label: string; value: ReactNode; about: ReactNode; note?: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-0.5">
      <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">{label}<InfoTip label={`About ${label.toLowerCase()}`}>{about}</InfoTip></dt>
      <dd className="text-lg font-semibold [overflow-wrap:anywhere]">{value}</dd>
      {note ? <dd className="text-xs text-muted-foreground tabular-nums">{note}</dd> : null}
    </div>
  );
}

/**
 * Short marks shown beside a lifetime spend figure wherever it appears (directory row, profile), so a
 * partial or THB-only total never reads as the whole: the label, and why in plain words.
 */
export function spendQualifiers(value: Pick<ValueSummary, "partial" | "otherCurrency">) {
  return [
    value.partial ? { label: "Incomplete", why: "Counts the latest 100 receipts, stays and visits only" } : null,
    value.otherCurrency ? { label: "THB only", why: "Money in other currencies isn't counted" } : null,
  ].filter((mark): mark is { label: string; why: string } => mark !== null);
}

/** Why the spend (and so the tier) may be low, in plain words. */
export function valueNotes(value: ValueSummary) {
  return [
    value.partial && "Counts the latest 100 receipts, stays and visits only.",
    value.otherCurrency && "Money in other currencies isn't counted.",
  ].filter((note): note is string => Boolean(note));
}

/** A profile's Value card: tier, lifecycle, last stay and spend for everyone; the score and its parts for finance. */
export function ValueCard({ customerId, className, id }: { customerId: Id<"customers">; className?: string; id?: string }) {
  const today = useResortBusinessDate();
  const value = useQuery(api.pos.customerValue.customerValue, { customerId, today });
  const titleId = useId();
  return (
    <section id={id} aria-labelledby={titleId} className={className}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={titleId} className="text-lg font-semibold">Value</h2>
        {/* Polite: a recompute finishing shouldn't interrupt. */}
        <span role="status" className="text-xs text-muted-foreground">{value === null || (value && (!value.counted || value.updating)) ? "Updating…" : ""}</span>
      </div>
      {value === undefined ? <SkeletonRows label="Loading value" rows={1} />
        // Before the first calculation lands, show nothing that looks like a result (no ฿0, New or tier).
        : value === null || !value.counted ? <p className="text-sm text-muted-foreground">Value appears here once this customer&apos;s records are counted.</p>
        : <ValueFacts value={value} />}
    </section>
  );
}

function ValueFacts({ value }: { value: Value }) {
  const next = NEXT_TIER[value.tier];
  const notes = valueNotes(value);
  return <>
    {/* Two beside each other on a phone; one under the other when very large text leaves no room. */}
    <dl className="grid grid-cols-[repeat(auto-fill,minmax(max(8rem,calc(50%_-_1rem)),1fr))] gap-x-4 gap-y-3 lg:grid-cols-4">
      <Fact label="Tier" value={value.tier === "none" ? "No tier yet" : <TierBadge tier={value.tier} className="text-sm" />}
        about={<>Earned from lifetime spend{value.tierAt ? ` (reached ${staffDate(value.tierAt)})` : ""}. Counts stays once they start. {TIER_CLAWBACK_NOTE}</>}
        note={next ? `${formatMoney(Math.max(0, next.from - value.tierSpend))} more to ${next.name}` : null} />
      <Fact label="Lifecycle" value={LIFECYCLE[value.lifecycle].label} about={LIFECYCLE[value.lifecycle].hint}
        note={value.lastVisit ? `Last visit ${resortDateLabel(value.lastVisit)}` : null} />
      <Fact label="Last stay" value={value.lastStay ? resortDateLabel(value.lastStay) : "No completed stay"}
        about={value.autoStays ? `${pluralize(value.autoStays, "stay")} linked automatically by exact phone or email.` : "Stays count once they're linked to this customer."}
        note={value.stays ? pluralize(value.stays, "completed stay") : null} />
      <Fact label="Lifetime spend" value={<>{formatMoney(value.spend)}{spendQualifiers(value).map((mark) => (
        <Badge key={mark.label} variant="muted" title={mark.why} className="ml-2 align-middle text-xs font-normal">{mark.label}<span className="sr-only">: {mark.why}</span></Badge>
      ))}</>}
        about="Receipts this customer paid, plus their stays and services nobody else paid for. Refunds are taken off." />
    </dl>
    {notes.length ? (
      <ul aria-label="About this value" className="grid gap-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">
        {notes.map((note) => <li key={note} className="flex gap-1.5"><TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{note}</li>)}
      </ul>
    ) : null}
    {value.finance ? <ScorePanel value={value} finance={value.finance} /> : null}
  </>;
}

/** One slice of the score: `weight` is its width, `coverage` (0–1) the share of it there is data for. */
type Slice = { label: string; weight: number; weighs: string; score: number | null; coverage: number; about: ReactNode };

const percent = (bps: number) => `${Math.round(bps / 100)}%`;

/** The score as one bar: each part as wide as its weight and filled by its score, hatched where there is no data. */
function ScoreBar({ slices }: { slices: Slice[] }) {
  return (
    <div aria-hidden data-score-bar="" className="flex h-3 gap-0.5 overflow-hidden rounded-full">
      {slices.map((slice) => (
        <div key={slice.label} data-slice={slice.label} className="flex basis-0 bg-muted" style={{ flexGrow: slice.weight }}>
          <div className="h-full" style={{ width: `${slice.coverage * 100}%` }}>
            <div className="h-full bg-primary" style={{ width: `${slice.score ?? 0}%` }} />
          </div>
          <div className={cn("h-full flex-1", slice.coverage < 1 && HATCH)} />
        </div>
      ))}
    </div>
  );
}

/** Finance only: the score, what each part means for this customer, and VIP. */
function ScorePanel({ value, finance }: { value: Value; finance: Finance }) {
  const titleId = useId();
  const last = value.lastVisit ? `last visit ${resortDateLabel(value.lastVisit)}` : "no visit yet";
  const known = (score: number | null) => (score === null ? 0 : 1);
  const slices: Slice[] = [
    { label: "Revenue", weight: SCORE_WEIGHTS.revenue, weighs: `${SCORE_WEIGHTS.revenue}%`, score: finance.revenueScore, coverage: known(finance.revenueScore),
      about: <>{formatMoney(value.spend)} lifetime spend. Full marks at {formatMoney(REVENUE_CAP)}.</> },
    { label: "Retention", weight: SCORE_WEIGHTS.retention, weighs: `${SCORE_WEIGHTS.retention}%`, score: finance.retentionScore, coverage: known(finance.retentionScore),
      about: <>{pluralize(value.stays, "completed stay")}, {last}{value.stayStatus === "none" ? ", nothing booked" : ", a stay booked"}. Reviews aren&apos;t linked yet.</> },
    { label: "Margin", weight: SCORE_WEIGHTS.margin, weighs: `up to ${SCORE_WEIGHTS.margin}%`, score: finance.marginScore,
      coverage: finance.marginScore === null ? 0 : Math.min(1, finance.marginCoverageBps / 10_000),
      about: finance.marginBps === null
        ? "Margin covers services only, and no service with a recorded cost was paid, so it doesn't count."
        : `Margin covers services only: ${percent(finance.marginBps)} on ${formatMoney(finance.coveredRevenue)} of services before VAT. It counts in proportion to the share of spend it covers (${percent(finance.marginCoverageBps)}).` },
  ];
  return (
    <section aria-labelledby={titleId} className="grid gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <h3 id={titleId} className="font-semibold">Value score</h3>
          <InfoTip label="About value score">
            {finance.score === null
              ? "Not scored yet: no money paid and no stay."
              : "How much this customer is worth now. Unlike the tier, it falls when they stop visiting. Parts without data don't count, and the rest are weighted up."}
            {value.autoStays ? ` Includes ${pluralize(value.autoStays, "stay")} linked automatically by exact phone or email.` : ""}
            {" "}Referrals aren&apos;t recorded yet, so they don&apos;t count. VIP is Gold tier and above.
          </InfoTip>
        </span>
        <span className="flex items-center gap-2">
          {finance.vip ? <Badge variant="gold">VIP</Badge> : null}
          <span className="text-2xl font-semibold tabular-nums">{finance.score === null ? "Not scored" : `${finance.score} / 100`}</span>
        </span>
      </div>
      <ScoreBar slices={slices} />
      {/* The same as the bar, in words. */}
      <ul className="grid gap-1 text-sm">
        {slices.map((slice) => (
          <li key={slice.label} className="flex flex-wrap items-center gap-x-2">
            <span className="font-medium">{slice.label}</span>
            <span className="text-xs text-muted-foreground">weighs {slice.weighs}</span>
            <InfoTip label={`About ${slice.label.toLowerCase()}`}>{slice.about}</InfoTip>
            <span className="ml-auto tabular-nums">{slice.score === null ? "No data" : `${slice.score} / 100`}</span>
            {slice.score !== null && slice.coverage < 1 ? <span className="w-full text-right text-xs text-muted-foreground">No data for {Math.round((1 - slice.coverage) * 100)}% of its share</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
