import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { CLAWBACK_MS, REVENUE_CAP, TIER_FROM, type Lifecycle, type Tier } from "convex/shared/customerValue";
import { resortMidnight } from "convex/shared/time";
import { TriangleAlert } from "lucide-react";
import { useId, type ReactNode } from "react";
import { pluralize, SkeletonRows } from "@/components/admin/admin-bulk";
import { displayDate } from "@/components/admin/admin-bookings-shared";
import { formatMoney } from "@/shared/format";
import { Badge } from "@/components/ui/badge";
import { TierBadge } from "./TierBadge";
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

function Fact({ label, value, hint, children }: { label: string; value: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1 rounded-lg border border-border p-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold [overflow-wrap:anywhere]">{value}</dd>
      {hint ? <dd className="text-xs text-muted-foreground">{hint}</dd> : null}
      {children}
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
    <dl className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
      <Fact label="Tier" value={value.tier === "none" ? "No tier yet" : <TierBadge tier={value.tier} className="text-sm" />}
        hint={<>Earned from lifetime spend{value.tierAt ? ` (reached ${staffDate(value.tierAt)})` : ""}. Counts stays once they start. {TIER_CLAWBACK_NOTE}{next ? ` ${formatMoney(Math.max(0, next.from - value.tierSpend))} more to ${next.name}.` : ""}</>} />
      <Fact label="Lifecycle" value={LIFECYCLE[value.lifecycle].label}
        hint={value.lastVisit ? `${LIFECYCLE[value.lifecycle].hint} Last visit ${resortDateLabel(value.lastVisit)}.` : LIFECYCLE[value.lifecycle].hint} />
      <Fact label="Last stay" value={value.lastStay ? resortDateLabel(value.lastStay) : "No completed stay"}
        hint={value.stays ? `${pluralize(value.stays, "completed stay")}${value.autoStays ? `, ${value.autoStays} linked automatically by exact phone or email` : ""}.` : "Stays count once they're linked to this customer."} />
      <Fact label="Lifetime spend" value={<>{formatMoney(value.spend)}{spendQualifiers(value).map((mark) => (
        <Badge key={mark.label} variant="muted" title={mark.why} className="ml-2 align-middle text-xs font-normal">{mark.label}<span className="sr-only">: {mark.why}</span></Badge>
      ))}</>}
        hint="Receipts this customer paid, plus their stays and services nobody else paid for. Refunds are taken off." />
    </dl>
    {notes.length ? (
      <ul aria-label="About this value" className="grid gap-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">
        {notes.map((note) => <li key={note} className="flex gap-1.5"><TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{note}</li>)}
      </ul>
    ) : null}
    {value.finance ? <ScorePanel value={value} finance={value.finance} /> : null}
  </>;
}

/** 0–100 with a bar; the number is the accessible value, the bar is decoration. */
function Part({ label, score, weight, children }: { label: string; score: number | null; weight: string; children: ReactNode }) {
  return (
    <li className="grid gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium">{label} <span className="text-xs font-normal text-muted-foreground">{weight}</span></span>
        <span className="tabular-nums">{score === null ? "Doesn't count" : `${score} / 100`}</span>
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${score ?? 0}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">{children}</p>
    </li>
  );
}

const percent = (bps: number) => `${Math.round(bps / 100)}%`;

/** Finance only: the score, what each part means for this customer, and VIP. */
function ScorePanel({ value, finance }: { value: Value; finance: Finance }) {
  const titleId = useId();
  const margin = finance.marginBps === null
    ? "Margin covers services only, and no service with a recorded cost was paid, so it doesn't count."
    : `Margin covers services only: ${percent(finance.marginBps)} on ${formatMoney(finance.coveredRevenue)} of services before VAT. It counts in proportion to the share of spend it covers (${percent(finance.marginCoverageBps)}).`;
  const last = value.lastVisit ? `last visit ${resortDateLabel(value.lastVisit)}` : "no visit yet";
  return (
    <section aria-labelledby={titleId} className="grid gap-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={titleId} className="font-semibold">Value score</h3>
        <span className="flex items-center gap-2">
          {finance.vip ? <Badge variant="gold">VIP</Badge> : null}
          <span className="text-2xl font-semibold tabular-nums">{finance.score === null ? "Not scored" : `${finance.score} / 100`}</span>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {finance.score === null
          ? "Not scored yet: no money paid and no stay."
          : "How much this customer is worth now. Unlike the tier, it falls when they stop visiting. Parts without data don't count, and the rest are weighted up."}
        {value.autoStays ? ` Includes ${pluralize(value.autoStays, "stay")} linked automatically by exact phone or email.` : ""}
        {" "}VIP is Gold tier and above.
      </p>
      <ul className="grid gap-3 text-sm">
        <Part label="Revenue" score={finance.revenueScore} weight="35%">{formatMoney(value.spend)} lifetime spend. Full marks at {formatMoney(REVENUE_CAP)}.</Part>
        <Part label="Retention" score={finance.retentionScore} weight="30%">
          {pluralize(value.stays, "completed stay")}, {last}{value.stayStatus === "none" ? ", nothing booked" : ", a stay booked"}. Reviews aren&apos;t linked yet.
        </Part>
        <Part label="Margin" score={finance.marginScore} weight="up to 20%">{margin}</Part>
        <Part label="Referrals" score={null} weight="15%">Referrals aren&apos;t recorded yet, so they don&apos;t count.</Part>
      </ul>
    </section>
  );
}
