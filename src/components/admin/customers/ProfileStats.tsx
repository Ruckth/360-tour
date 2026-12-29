import type { CustomerLens } from "convex/shared/customerLens";
import { resortMidnight } from "convex/shared/time";
import type { ReactNode } from "react";
import { pluralize } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { owesSomething, unpaidHeadline, unpaidNotes, type Balances } from "./customer-history";
import { resortDateLabel, spendQualifiers, valueNotes } from "./customer-value";
import type { ProfileData } from "./use-profile-data";

type Item = { label: string; value: ReactNode; sub?: string; tone?: "warn"; /** Long text: one line, the full text in a tooltip. */ title?: string };

/** "9 Jan", never with a weekday or a year: the strip says what is next, the Stays tab has the full dates. */
const shortDay = (iso: string) => staffDate(resortMidnight(iso), { now: resortMidnight(iso) });

/** Where the guest is, in a few words: "Arrives 9 Jan", "Leaves 12 Jan", "Arriving today". Null when no stay is on now or next. */
function nowNextLabel(value: { stayStatus: string; stayDate?: string | null } | null | undefined, today: string) {
  if (!value?.stayDate || value.stayStatus === "none") return null;
  if (value.stayStatus === "in_house") return value.stayDate === today ? "Departing today" : `Leaves ${shortDay(value.stayDate)}`;
  if (value.stayDate === today) return "Arriving today";
  return value.stayDate > today ? `Arrives ${shortDay(value.stayDate)}` : null;
}

/** Credit, vouchers and sessions as a main amount and a small line under it: "฿1,500" over "credit · 3 sessions". */
function balanceParts(summary: Balances["summary"]): { value: string; sub: string } | null {
  const parts = [
    summary.voucherBalance ? { value: formatMoney(summary.voucherBalance), what: "in vouchers" } : null,
    summary.creditBalance ? { value: formatMoney(summary.creditBalance), what: "credit" } : null,
    summary.sessions ? { value: String(summary.sessions), what: pluralize(summary.sessions, "session").replace(/^\d+ /, "") } : null,
  ].filter((part): part is { value: string; what: string } => part !== null);
  if (!parts.length) return null;
  const [first, ...rest] = parts;
  return { value: first.value, sub: [first.what, ...rest.map((part) => `${part.value} ${part.what}`)].join(" · ") };
}

/** Which items the quick view keeps when it has room for four, most useful first. */
const COMPACT_ORDER = ["Lifetime spend", "Unpaid", "To pay", "Credit & vouchers", "Now / next", "Stays", "Last stay"];

/**
 * The profile's one strip of numbers (Customers redesign PR 5). Each item comes from the lens: lifetime
 * spend and the stay items need `money`, which the value read asks for; Unpaid needs `due` or `money`;
 * Credit & vouchers needs `due`. An item the viewer can't see isn't drawn, and the others
 * close the gap. Loading shows "…".
 */
function profileStatItems(lens: CustomerLens, data: ProfileData): Item[] {
  const { value, unpaid, balances, today, toPay } = data;
  const counted = value?.counted ? value : null;
  const pending = "…";
  const credit = balances ? balanceParts(balances.summary) : null;
  const nowNext = nowNextLabel(counted, today);
  const items: (Item | false)[] = [
    lens.money && lens.directory && { label: "Lifetime spend", value: value === undefined ? pending : counted ? (
      <>{formatMoney(counted.spend)}{spendQualifiers(counted).map((mark) => (
        <Badge key={mark.label} variant="muted" title={mark.why} className="ml-1.5 align-middle text-xs font-normal">{mark.label}<span className="sr-only">: {mark.why}</span></Badge>
      ))}</>
    ) : "Updating…" },
    toPay !== undefined ? toPay !== null && { label: "To pay", value: toPay.value, tone: toPay.owed ? "warn" : undefined }
      : (lens.due || lens.money) && { label: "Unpaid", value: unpaid === undefined ? pending : unpaidHeadline(unpaid).value, tone: unpaid && owesSomething(unpaid) ? "warn" : undefined },
    lens.due && { label: "Credit & vouchers", value: balances === undefined ? pending : credit?.value ?? "None", sub: credit?.sub },
    lens.stays && lens.money && { label: "Stays", value: value === undefined ? pending : counted ? String(counted.stays) : "—" },
    lens.stays && lens.money && { label: "Last stay", value: value === undefined ? pending : counted?.lastStay ? resortDateLabel(counted.lastStay) : "—" },
    lens.stays && lens.money && { label: "Now / next", value: value === undefined ? pending : nowNext ?? "—", title: nowNext ?? undefined },
  ];
  return items.filter((item): item is Item => item !== false);
}

/**
 * On the visit page's Profile tab the numbers stand in even rows by the room the strip has: two across,
 * then three, then all in one. A row that isn't full stretches, so no empty block shows.
 */
function fitted(count: number) {
  if (count <= 3) return "basis-[calc(50%-1px)] @[24rem]:basis-0";
  if (count === 4) return "basis-[calc(50%-1px)] @[36rem]:basis-0";
  return "basis-[calc(50%-1px)] @[24rem]:basis-[calc(33.333%-1px)] @[54rem]:basis-0";
}

export function ProfileStats({ lens, data, compact = false, className }: { lens: CustomerLens; data: ProfileData; /** The quick view: at most four items. */ compact?: boolean; className?: string }) {
  const all = profileStatItems(lens, data);
  const keep = compact ? new Set([...all].sort((a, b) => COMPACT_ORDER.indexOf(a.label) - COMPACT_ORDER.indexOf(b.label)).slice(0, 4).map((item) => item.label)) : null;
  const items = keep ? all.filter((item) => keep.has(item.label)) : all;
  if (!items.length) return null;
  const counted = data.value?.counted ? data.value : null;
  const notes = [...(lens.money && counted ? valueNotes(counted) : []), ...(lens.due && data.unpaid && data.toPay === undefined ? unpaidNotes(data.unpaid) : [])];
  // `toPay` is only read on the visit page's Profile tab; elsewhere the strip stays as it was.
  const fit = !compact && data.toPay !== undefined;
  return (
    <div className={cn("grid gap-2", fit && "@container", className)}>
      {/* A phone scrolls the strip sideways in one row (flex); from 640px up the items share the row (the quick view, four across). */}
      <dl aria-label="Customer numbers" className={cn(
        "flex gap-px rounded-lg border border-border bg-border",
        fit ? "flex-wrap overflow-hidden" : "overflow-x-auto sm:grid sm:overflow-hidden",
        !fit && (compact ? "sm:grid-cols-4" : "sm:grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))]"),
      )}>
        {items.map((item) => (
          <div key={item.label} className={cn("grid min-w-0 content-start gap-0.5 bg-background px-3 py-2.5", fit ? ["grow", fitted(items.length)] : "max-sm:w-[8.5rem] max-sm:shrink-0")}>
            <dt className="text-xs text-muted-foreground">{item.label}</dt>
            <dd title={item.title} className={cn("text-base font-semibold leading-tight tabular-nums [overflow-wrap:anywhere]", item.title && !fit && "truncate", item.tone === "warn" && "text-destructive")}>{item.value}</dd>
            {item.sub ? <dd className="text-xs text-muted-foreground">{item.sub}</dd> : null}
          </div>
        ))}
      </dl>
      {notes.length ? (
        <ul aria-label="About these totals" className="grid gap-1 text-xs text-muted-foreground">
          {notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      ) : null}
    </div>
  );
}
