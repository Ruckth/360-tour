import { addDays } from 'convex/shared/dates';
export { addDays } from 'convex/shared/dates';
import {
  MAX_REPORT_DAYS,
  reportDayCount,
  spendInRange,
  type ReportBucket,
  type ReportData,
  type ReportSale,
  type ReportTouch,
} from "convex/shared/marketingReport";
import { heardFromLabel } from "../../heard-from";

// The dashboard's numbers, worked out in the browser from one getReport read. No React, so every
// rule here is unit-tested (tests/unit/marketing-dashboard-model.test.ts).
//
// Rules:
// - Property filter keeps sales with that propertyId. Sessions, conversion and ROAS only exist for
//   All properties: sessions and spend have no property.
// - Last touch reads `sale.last`; first touch reads `sale.first ?? sale.last`. One touch per sale, so
//   the two are never added together.
// - Cohort basis: money is each sale's collected / refunded / discount; Paid counts paid stays, and
//   paid orders and desk payments are counted apart (they're in the money). Cash basis: collected and
//   refunds are dated events; discount uses checkout settlementDay or first paidDay for other sales.
//   Paid counts first actual payments; coupon-only checkout settlements are counted separately.
// - Conversion = distinct verified sessions behind paid web stays ÷ consented sessions in range.
//   Breakdown rates follow the session cohort, independently of the sales attribution toggle.
// - ROAS = net of a campaign's sales ÷ its spend in range. A source's ROAS sums its campaigns that have
//   spend. No spend → unavailable, never ฿0.
// - Told staff: untracked stays with a staff-recorded "Heard from" answer. Their own pinned row, split
//   by answer when drilled; never part of tracked rows, Tracked total or ROAS.

export type Touch = "last" | "first";
export type BreakdownView = "source" | "campaign" | "link" | "coupon";
type PropertyFilter = "all" | string;
export type ReportFilters = { property: PropertyFilter; touch: Touch };
export type DrillStep = { level: "source"; id: string } | { level: "campaign"; id: string } | { level: "told"; id: typeof TOLD };
/** The one Told staff drill step: its answers. */
export const TOLD = "told";
export type SortKey = "name" | "sessions" | "paid" | "conv" | "discount" | "collected" | "refunded" | "net" | "roas";
export type Sort = { key: SortKey; dir: "asc" | "desc" };
/** Highest net first: the breakdown's order until someone picks another. */
export const DEFAULT_SORT: Sort = { key: "net", dir: "desc" };

/** One sale with its touch and its money under the current basis. */
export type SaleLine = {
  sale: ReportSale;
  touch?: ReportTouch;
  group: ReportBucket;
  /** Cohort: a paid stay. Cash: paidDay in range (any kind). */
  paid: number;
  /** Cohort only: a paid checkout order or desk payment (counted in money, not in Paid). */
  paidOther: number;
  /** Cash only: positive-discount checkout settlements with no own cash received. */
  couponOnlySettlements: number;
  collected: number;
  refunded: number;
  discount: number;
};

export type Money = {
  currentLinkPaidStays: number;
  sales: number;
  paid: number;
  paidOther: number;
  /** Cash only: positive-discount checkout settlements with no own cash received. */
  couponOnlySettlements: number;
  collected: number;
  refunded: number;
  discount: number;
  net: number;
};

export type Roas =
  | { kind: "value"; value: number; net: number; spend: number; campaigns: number; /** Campaigns with sales here and no spend. */ missing: string[] }
  /** No spend entered in range: `campaignIds` are the campaigns spend can be added to. */
  | { kind: "missing"; campaignIds: string[] }
  /** A property is selected: spend isn't split by property. */
  | { kind: "all_properties_only" };

type RowKind = "tracked" | "unknown" | "staff" | "messaging" | "told" | "none";

export type BreakdownRow = Money & {
  key: string;
  kind: RowKind;
  name: string;
  sub?: string;
  /** "link" rows use a mono slug. */
  mono?: boolean;
  status?: string;
  /** null: not applicable (not tracked, coupon tab, or a property is selected). */
  sessions: number | null;
  convertedSessions: number;
  conv: number | null;
  roas?: Roas;
  /** Where selecting the row goes: one level down, or the sales list. */
  drill: DrillStep | { level: "sales" };
  lines: SaleLine[];
};

export type TotalRow = Money & { key: string; name: string; note?: string; sessions: number | null; convertedSessions: number; conv: number | null; roas?: Roas };

export type Breakdown = {
  sort: Sort;
  canSortRoas: boolean;
  scopedLines: SaleLine[];
  view: BreakdownView;
  path: DrillStep[];
  /** Tracked rows first, then the pinned "Not tracked" rows (or "No coupon"). */
  rows: BreakdownRow[];
  pinned: BreakdownRow[];
  totals: TotalRow[];
  showSessions: boolean;
  showRoas: boolean;
};

const BUCKET_LABEL: Record<Exclude<RowKind, "tracked">, { name: string; sub: string }> = {
  unknown: { name: "Not tracked", sub: "Web bookings with no tracked link" },
  staff: { name: "Staff-entered", sub: "Admin bookings, checkout orders and desk payments" },
  messaging: { name: "Messaging", sub: "Stays booked through LINE, WhatsApp, Messenger or Instagram" },
  told: { name: "Told staff", sub: "Stays with a “Heard from” answer and no tracked link" },
  none: { name: "No coupon", sub: "Direct-booking offer or full price" },
};

/** "f1" or "/f1" → "/f1". */
export const slugPath = (slug: string) => `/${slug.replace(/^\/+/, "")}`;

// ---------------------------------------------------------------- dates

export const PRESETS = [
  { id: "last7", label: "Last 7 days" },
  { id: "lastweek", label: "Last week" },
  { id: "last30", label: "Last 30 days" },
  { id: "last90", label: "Last 90 days" },
  { id: "month", label: "This month" },
  { id: "lastmonth", label: "Last month" },
  { id: "prev30", label: "Previous 30 days" },
] as const;
export type PresetId = (typeof PRESETS)[number]["id"];
export type RangeChoice = { preset: PresetId | "custom"; from: string; to: string };

/**
 * Rolling ranges end yesterday, so every day in them is complete; This month runs to today. Last
 * week is the previous Monday to Sunday, Last month the whole calendar month before this one.
 */
export function presetRange(id: PresetId, today: string): { from: string; to: string } {
  const yesterday = addDays(today, -1);
  switch (id) {
    case "last7":
      return { from: addDays(today, -7), to: yesterday };
    case "lastweek": {
      // 0 = Monday … 6 = Sunday, from the calendar date (no time zone involved).
      const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
      const monday = addDays(today, -weekday - 7);
      return { from: monday, to: addDays(monday, 6) };
    }
    case "last30":
      return { from: addDays(today, -30), to: yesterday };
    case "last90":
      return { from: addDays(today, -90), to: yesterday };
    case "month":
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case "lastmonth": {
      const last = addDays(`${today.slice(0, 7)}-01`, -1);
      return { from: `${last.slice(0, 7)}-01`, to: last };
    }
    case "prev30":
      return { from: addDays(today, -60), to: addDays(today, -31) };
  }
}

/** The first problem with a custom range in plain words, or null. */
export function customRangeProblem(from: string, to: string, today: string): string | null {
  if (!from || !to) return "Choose both dates.";
  const days = reportDayCount(from, to);
  if (days === null) return "Choose a start date on or before the end date.";
  if (to > today) return "The end date can’t be after today.";
  if (days > MAX_REPORT_DAYS) return `Choose at most ${MAX_REPORT_DAYS} days.`;
  return null;
}

// ---------------------------------------------------------------- preparing the read

export type Prepared = {
  report: ReportData;
  filters: ReportFilters;
  cash: boolean;
  allProperties: boolean;
  lines: SaleLine[];
  conversionSessions: NonNullable<ReportSale["session"]>[];
  campaigns: Map<string, ReportData["campaigns"][number]>;
  links: Map<string, ReportData["links"][number]>;
  coupons: Map<string, ReportData["coupons"][number]>;
  /** Sessions grouped by their recorded link/campaign; total also includes direct arrivals. Empty unless All properties. */
  sessions: { byLink: Map<string, number>; byCampaign: Map<string, number>; bySource: Map<string, number>; /** campaign → link → sessions */ byCampaignLink: Map<string, Map<string, number>>; tracked: number };
  /** Spend in range per campaign (prorated by days), only campaigns with spend > 0. */
  spend: Map<string, number>;
};

/** The touch a sale is credited to; undefined for sales that aren't tracked. */
export function saleTouch(sale: ReportSale, touch: Touch): ReportTouch | undefined {
  if (sale.bucket !== "tracked") return undefined;
  return touch === "first" ? (sale.first ?? sale.last) : sale.last;
}

function add(map: Map<string, number>, key: string | undefined, value: number) {
  if (key === undefined) return;
  map.set(key, (map.get(key) ?? 0) + value);
}

export function prepareReport(report: ReportData, filters: ReportFilters): Prepared {
  const cash = report.basis === "cash";
  const allProperties = filters.property === "all";
  const inRange = (day?: string) => !!day && day >= report.from && day <= report.to;

  const events = new Map<string, { collected: number; refunded: number }>();
  if (cash) {
    for (const event of report.events) {
      if (!inRange(event.day)) continue;
      const entry = events.get(event.saleId) ?? { collected: 0, refunded: 0 };
      if (event.kind === "payment") entry.collected += event.amount;
      else entry.refunded += event.amount;
      events.set(event.saleId, entry);
    }
  }

  const lines: SaleLine[] = [];
  for (const sale of report.sales) {
    if (!allProperties && sale.propertyId !== filters.property) continue;
    const touch = saleTouch(sale, filters.touch);
    // A tracked sale without a touch can't be credited to a link: it's shown as unknown.
    const group: ReportBucket = sale.bucket === "tracked" && !touch ? "unknown" : sale.bucket;
    if (cash) {
      const money = events.get(sale.id) ?? { collected: 0, refunded: 0 };
      const paidInRange = inRange(sale.paidDay);
      const discountInRange = inRange(sale.settlementDay ?? sale.paidDay);
      const couponOnly = sale.kind === "order" && !sale.paidDay && sale.collected === 0 && sale.discount > 0 && discountInRange;
      lines.push({ sale, touch, group, paid: paidInRange ? 1 : 0, paidOther: 0, couponOnlySettlements: couponOnly ? 1 : 0, ...money, discount: discountInRange ? sale.discount : 0 });
    } else {
      const isStay = sale.kind === "stay";
      lines.push({
        sale,
        touch,
        group,
        paid: sale.paid && isStay ? 1 : 0,
        paidOther: sale.paid && !isStay ? 1 : 0,
        couponOnlySettlements: 0,
        collected: sale.collected,
        refunded: sale.refunded,
        discount: sale.discount,
      });
    }
  }

  const campaigns = new Map(report.campaigns.map((c) => [c.id as string, c]));
  const links = new Map(report.links.map((l) => [l.id as string, l]));
  const coupons = new Map(report.coupons.map((c) => [c.id as string, c]));

  const sessions = { byLink: new Map<string, number>(), byCampaign: new Map<string, number>(), bySource: new Map<string, number>(), byCampaignLink: new Map<string, Map<string, number>>(), tracked: 0 };
  if (allProperties) {
    for (const row of report.sessions) {
      if (!inRange(row.day)) continue;
      sessions.tracked += row.count;
      if (!row.linkId) continue;
      // The campaign the link belonged to when the session was counted; the link's campaign now only for a row without one.
      const campaignId = row.campaignId ?? links.get(row.linkId)?.campaignId;
      add(sessions.byLink, row.linkId, row.count);
      add(sessions.byCampaign, campaignId, row.count);
      add(sessions.bySource, campaignId ? campaigns.get(campaignId)?.source : undefined, row.count);
      if (campaignId) {
        const ofCampaign = sessions.byCampaignLink.get(campaignId) ?? new Map<string, number>();
        add(ofCampaign, row.linkId, row.count);
        sessions.byCampaignLink.set(campaignId, ofCampaign);
      }
    }
  }

  const cohortKey = (session: { day: string; linkId?: string; campaignId?: string }) =>
    JSON.stringify([session.day, session.linkId, session.campaignId ?? (session.linkId ? links.get(session.linkId)?.campaignId : undefined)]);
  const cohorts = new Set(report.sessions.filter(s => s.count > 0 && inRange(s.day)).map(cohortKey));
  const converted = new Map<string, NonNullable<ReportSale["session"]>>();
  const conversionEvidence = report.convertedSessions ?? lines.flatMap(({ sale, paid }) =>
    paid && sale.kind === "stay" && sale.session ? [sale.session] : []);
  for (const session of conversionEvidence) {
    if (allProperties && inRange(session.day) && cohorts.has(cohortKey(session)))
      converted.set(session.id, session);
  }

  const spend = new Map<string, number>();
  for (const entry of report.spend) add(spend, entry.campaignId, spendInRange(entry, report.from, report.to));
  for (const [id, amount] of spend) if (!(amount > 0)) spend.delete(id);

  return { report, filters, cash, allProperties, lines, conversionSessions: [...converted.values()], campaigns, links, coupons, sessions, spend };
}

// ---------------------------------------------------------------- sums

export function sumLines(lines: readonly SaleLine[]): Money {
  const money: Money = { currentLinkPaidStays: 0, sales: lines.length, paid: 0, paidOther: 0, couponOnlySettlements: 0, collected: 0, refunded: 0, discount: 0, net: 0 };
  for (const line of lines) {
    money.currentLinkPaidStays += Number(line.sale.kind === "stay" && line.sale.evidence === "current_link" && !line.sale.session && line.paid > 0);
    money.paid += line.paid;
    money.paidOther += line.paidOther;
    money.couponOnlySettlements += line.couponOnlySettlements;
    money.collected += line.collected;
    money.refunded += line.refunded;
    money.discount += line.discount;
  }
  money.net = money.collected - money.refunded;
  return money;
}

// Defensive guard for partial/corrupt rollups. Normal reads use a subset of these session cohorts.
const ratio = (converted: number, sessions: number | null) => (sessions ? Math.min(1, converted / sessions) : null);

type Session = NonNullable<ReportSale["session"]>;
/** Count a session once, even if it produced several stays. Old or missing sessions cannot convert. */
export function convertedSessions(p: Prepared, matches: (session: Session) => boolean = () => true): number {
  return p.conversionSessions.filter(matches).length;
}

/** ROAS for a set of campaigns: the net of those that have spend ÷ their spend. */
export function roasFor(p: Prepared, campaignIds: readonly string[], lines: readonly SaleLine[] = p.lines): Roas {
  if (!p.allProperties) return { kind: "all_properties_only" };
  const withSpend = campaignIds.filter((id) => p.spend.has(id));
  if (!withSpend.length) return { kind: "missing", campaignIds: [...campaignIds] };
  const ids = new Set(withSpend);
  const net = sumLines(lines.filter((line) => line.touch && ids.has(line.touch.campaignId))).net;
  const spend = withSpend.reduce((total, id) => total + p.spend.get(id)!, 0);
  const missing = campaignIds.filter((id) => !ids.has(id) && lines.some((line) => line.touch?.campaignId === id));
  return { kind: "value", value: net / spend, net, spend, campaigns: withSpend.length, missing };
}

export type BusinessTotals = Record<ReportBucket, Money> & { all: Money; trackedSessions: number | null; convertedSessions: number; conv: number | null; roas: Roas };

export function businessTotals(p: Prepared): BusinessTotals {
  const by = (group: ReportBucket) => sumLines(p.lines.filter((line) => line.group === group));
  const tracked = by("tracked");
  const trackedSessions = p.allProperties ? p.sessions.tracked : null;
  const converted = convertedSessions(p);
  return {
    tracked,
    unknown: by("unknown"),
    staff: by("staff"),
    messaging: by("messaging"),
    told: by("told"),
    all: sumLines(p.lines),
    trackedSessions,
    convertedSessions: converted,
    conv: ratio(converted, trackedSessions),
    roas: roasFor(p, [...new Set([...p.campaigns.keys(), ...p.lines.flatMap((l) => (l.touch ? [l.touch.campaignId as string] : []))])]),
  };
}

// ---------------------------------------------------------------- breakdown

const pathMatches = (path: readonly DrillStep[]) => (line: SaleLine) =>
  !!line.touch &&
  path.every((step) => (step.level === "source" ? line.touch!.source === step.id : line.touch!.campaignId === step.id));

const ACTIVE = new Set(["active"]);

/** Spend follows a campaign's source as it is now, so a campaign whose source was edited isn't counted under both. */
const spendsUnder = (p: Prepared, source: string) => (campaignId: string) => (p.campaigns.get(campaignId)?.source ?? source) === source;

function campaignName(p: Prepared, id: string) {
  return p.campaigns.get(id)?.name ?? p.lines.find((l) => l.touch?.campaignId === id)?.touch?.campaignName ?? "Removed campaign";
}

function trackedRow(p: Prepared, base: Omit<BreakdownRow, keyof Money | "kind" | "conv" | "convertedSessions">, campaignId?: string): BreakdownRow {
  const money = sumLines(base.lines);
  const [level, ...parts] = base.key.split(":");
  const id = parts.join(":");
  const converted = convertedSessions(p, session => {
    const campaign = session.campaignId ?? (session.linkId ? p.links.get(session.linkId)?.campaignId : undefined);
    return level === "source" ? !!campaign && p.campaigns.get(campaign)?.source === id
      : level === "campaign" ? campaign === id
      : session.linkId === id && (!campaignId || campaign === campaignId);
  });
  return { ...money, ...base, kind: "tracked", convertedSessions: converted, conv: ratio(converted, base.sessions) };
}

/** Only rows with something to show, plus active setup that hasn't had results yet. */
const hasActivity = (row: BreakdownRow) => row.lines.length > 0 || !!row.sessions || row.roas?.kind === "value";

function utmSourceLabel(source: string) {
  const known: Record<string, string> = { facebook: "Facebook", google: "Google", line: "LINE", instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube" };
  return known[source.toLowerCase()] ?? source.replace(/(^|[ _-])(\w)/g, (_, separator: string, letter: string) => `${separator ? " " : ""}${letter.toUpperCase()}`);
}

function sourceRows(p: Prepared, tracked: SaleLine[]): BreakdownRow[] {
  const sources = new Set<string>();
  for (const c of p.campaigns.values()) if (ACTIVE.has(c.status) || p.spend.has(c.id)) sources.add(c.source);
  for (const line of tracked) sources.add(line.touch!.source);
  for (const source of p.sessions.bySource.keys()) sources.add(source);
  return [...sources].map((source) => {
    const lines = tracked.filter((line) => line.touch!.source === source);
    const campaignIds = new Set([...p.campaigns.values()].filter((c) => c.source === source).map((c) => c.id as string));
    for (const line of lines) campaignIds.add(line.touch!.campaignId);
    const n = campaignIds.size;
    return trackedRow(p, {
      key: `source:${source}`,
      name: utmSourceLabel(source),
      sub: `${n} ${n === 1 ? "campaign" : "campaigns"}`,
      sessions: p.allProperties ? (p.sessions.bySource.get(source) ?? 0) : null,
      roas: roasFor(p, [...campaignIds].filter(spendsUnder(p, source)), lines),
      drill: { level: "source", id: source },
      lines,
    });
  });
}

function campaignRows(p: Prepared, tracked: SaleLine[], source?: string): BreakdownRow[] {
  const ids = new Set<string>();
  for (const c of p.campaigns.values()) if ((!source || c.source === source) && (ACTIVE.has(c.status) || p.spend.has(c.id))) ids.add(c.id);
  for (const line of tracked) ids.add(line.touch!.campaignId);
  for (const id of p.sessions.byCampaign.keys()) if (!source || p.campaigns.get(id)?.source === source) ids.add(id);
  return [...ids].map((id) => {
    const campaign = p.campaigns.get(id);
    const lines = tracked.filter((line) => line.touch!.campaignId === id);
    const touch = lines[0]?.touch;
    return trackedRow(p, {
      key: `campaign:${id}`,
      name: campaignName(p, id),
      sub: campaign ? `${utmSourceLabel(campaign.source)} · ${campaign.medium}` : touch ? `${utmSourceLabel(touch.source)} · ${touch.medium}` : undefined,
      status: campaign && campaign.status !== "active" ? campaign.status : undefined,
      sessions: p.allProperties ? (p.sessions.byCampaign.get(id) ?? 0) : null,
      roas: !source || spendsUnder(p, source)(id) ? roasFor(p, [id], lines) : undefined,
      drill: { level: "campaign", id },
      lines,
    });
  });
}

function linkRows(p: Prepared, tracked: SaleLine[], campaignId?: string): BreakdownRow[] {
  const ids = new Set<string>();
  for (const l of p.links.values()) if ((!campaignId || l.campaignId === campaignId) && ACTIVE.has(l.status)) ids.add(l.id);
  for (const line of tracked) ids.add(line.touch!.linkId);
  // Under a campaign, a link's sessions are the ones counted while it belonged to that campaign.
  const sessionsHere = campaignId ? p.sessions.byCampaignLink.get(campaignId) : p.sessions.byLink;
  for (const id of sessionsHere?.keys() ?? []) ids.add(id);
  return [...ids].map((id) => {
    const link = p.links.get(id);
    const lines = tracked.filter((line) => line.touch!.linkId === id);
    const touch = lines[0]?.touch;
    return trackedRow(p, {
      key: `link:${id}`,
      name: slugPath(link?.slug ?? touch?.slug ?? ""),
      mono: true,
      sub: [link?.name, campaignName(p, link?.campaignId ?? touch?.campaignId ?? ""), (link?.entry ?? touch?.entry) === "qr" ? "QR" : null]
        .filter(Boolean)
        .join(" · "),
      status: link && link.status !== "active" ? link.status : undefined,
      sessions: p.allProperties ? (sessionsHere?.get(id) ?? 0) : null,
      drill: { level: "sales" },
      lines,
    }, campaignId);
  });
}

function couponRows(p: Prepared): BreakdownRow[] {
  const byCoupon = new Map<string, SaleLine[]>();
  for (const line of p.lines) {
    const id = line.sale.coupon?.couponId;
    if (id) byCoupon.set(id, [...(byCoupon.get(id) ?? []), line]);
  }
  return [...byCoupon].map(([id, lines]) => {
    const coupon = p.coupons.get(id);
    const campaignId = coupon?.campaignId ?? lines[0].sale.coupon?.campaignId;
    const money = sumLines(lines);
    return {
      ...money,
      key: `coupon:${id}`,
      kind: "tracked",
      name: coupon?.code ?? lines[0].sale.coupon!.code,
      mono: true,
      sub: campaignId ? campaignName(p, campaignId) : "No campaign",
      status: coupon && coupon.status !== "active" ? coupon.status : undefined,
      sessions: null,
      convertedSessions: 0,
      conv: null,
      drill: { level: "sales" },
      lines,
    } satisfies BreakdownRow;
  });
}

function pinnedRow(kind: Exclude<RowKind, "tracked">, lines: SaleLine[]): BreakdownRow {
  // Told staff drills into its answers; the other pinned rows open their sales.
  const drill = kind === "told" ? { level: "told", id: TOLD } as const : { level: "sales" } as const;
  return { ...sumLines(lines), key: kind === "told" ? `told:${TOLD}` : kind, kind, ...BUCKET_LABEL[kind], sessions: null, convertedSessions: 0, conv: null, drill, lines };
}

/** Told staff split by answer: one row each, opening its sales. */
function toldRows(lines: SaleLine[]): BreakdownRow[] {
  const byAnswer = new Map<string, SaleLine[]>();
  for (const line of lines) {
    const answer = line.sale.heardFrom ?? "";
    byAnswer.set(answer, [...(byAnswer.get(answer) ?? []), line]);
  }
  return [...byAnswer].map(([answer, group]) => ({
    ...sumLines(group),
    key: `heard:${answer}`,
    kind: "told",
    name: answer ? heardFromLabel(answer) : "No answer",
    sessions: null,
    convertedSessions: 0,
    conv: null,
    drill: { level: "sales" },
    lines: group,
  }) satisfies BreakdownRow);
}

function sortValue(row: BreakdownRow, key: SortKey): number | string {
  if (key === "name") return row.name.toLowerCase();
  if (key === "roas") return row.roas?.kind === "value" ? row.roas.value : -1;
  return row[key] ?? -1;
}

function sortRows(rows: BreakdownRow[], sort: Sort): BreakdownRow[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    // Rows with nothing yet sink to the bottom whatever the sort.
    const idle = Number(hasActivity(b)) - Number(hasActivity(a));
    if (idle) return idle;
    const x = sortValue(a, sort.key);
    const y = sortValue(b, sort.key);
    return (x > y ? 1 : x < y ? -1 : 0) * sign || a.name.localeCompare(b.name);
  });
}

function totalRow(key: string, name: string, money: Money, sessions: number | null, converted = 0, roas?: Roas, note?: string): TotalRow {
  return { ...money, key, name, note, sessions, convertedSessions: converted, conv: ratio(converted, sessions), roas };
}

/** The breakdown table for a tab and drill path. */
export function buildBreakdown(p: Prepared, view: BreakdownView, path: DrillStep[], sort: Sort): Breakdown {
  const tracked = p.lines.filter((line) => line.group === "tracked");
  const valid: DrillStep[] = [];
  for (const step of path) {
    const parent = valid.at(-1);
    // Told staff is a top-level pinned row with nothing below its answers.
    if (step.level === "told" || parent?.level === "told") {
      if (step.level === "told" && !parent && view !== "coupon" && p.lines.some((line) => line.group === "told")) valid.push(step);
      break;
    }
    const validRows = parent?.level === "source" ? campaignRows(p, tracked.filter(pathMatches(valid)), parent.id)
      : !parent && view === "source" ? sourceRows(p, tracked)
      : !parent && view === "campaign" ? campaignRows(p, tracked)
      : [];
    if (!validRows.some((row) => row.drill.level === step.level && row.drill.id === step.id && (p.allProperties || row.lines.length > 0))) break;
    valid.push(step);
  }
  path = valid;
  const top = path.length === 0;
  const last = path[path.length - 1];
  const told = last?.level === "told";
  const scoped = told ? p.lines.filter((line) => line.group === "told") : tracked.filter(pathMatches(path));
  const showSessions = p.allProperties && !p.cash && view !== "coupon" && !told;
  const showRoas = p.allProperties && (view === "source" || view === "campaign") && last?.level !== "campaign" && !told;

  let rows: BreakdownRow[];
  if (view === "coupon") rows = couponRows(p);
  else if (told) rows = toldRows(scoped);
  else if (top) rows = view === "source" ? sourceRows(p, scoped) : view === "campaign" ? campaignRows(p, scoped) : linkRows(p, scoped);
  else if (last.level === "source") rows = campaignRows(p, scoped, last.id);
  else rows = linkRows(p, scoped, last.id);
  const canSortRoas = showRoas && rows.some((row) => row.roas?.kind === "value");
  const currentSort = (!showSessions && (sort.key === "sessions" || sort.key === "conv")) || (!canSortRoas && sort.key === "roas")
    ? { key: "net", dir: "desc" } as const : sort;
  rows = sortRows(rows, currentSort);

  const pinned: BreakdownRow[] = [];
  if (view === "coupon") {
    const none = p.lines.filter((line) => !line.sale.coupon);
    if (none.length) pinned.push(pinnedRow("none", none));
  } else if (top) {
    for (const kind of ["told", "unknown", "staff", "messaging"] as const) {
      const lines = p.lines.filter((line) => line.group === kind);
      if (lines.length) pinned.push(pinnedRow(kind, lines));
    }
  }

  const totals: TotalRow[] = [];
  const business = businessTotals(p);
  if (view !== "coupon" && top) {
    totals.push(totalRow("tracked", "Tracked total", business.tracked, business.trackedSessions, business.convertedSessions, business.roas));
  } else if (told) {
    totals.push(totalRow("scope", `Total for ${BUCKET_LABEL.told.name}`, sumLines(scoped), null));
  } else if (!top) {
    const name = last.level === "source" ? utmSourceLabel(last.id) : campaignName(p, last.id);
    const sessions = p.allProperties ? rows.reduce((total, row) => total + (row.sessions ?? 0), 0) : null;
    const roas = last.level === "source" ? roasFor(p, rows.map((row) => row.key.replace(/^campaign:/, "")).filter(spendsUnder(p, last.id)), scoped) : roasFor(p, [last.id], scoped);
    totals.push(totalRow("scope", `Total for ${name}`, sumLines(scoped), sessions, convertedSessions(p, session => {
      const campaign = session.campaignId ?? (session.linkId ? p.links.get(session.linkId)?.campaignId : undefined);
      return last.level === "source" ? !!campaign && p.campaigns.get(campaign)?.source === last.id : campaign === last.id;
    }), roas));
  }
  if (top) totals.push(totalRow("business", "Business total", business.all, null, 0, undefined, p.cash ? "Payments, refunds and coupon settlements, tracked or not" : "All paid sales, tracked or not"));

  return { view, path, sort: currentSort, canSortRoas, scopedLines: top ? p.lines : scoped, rows, pinned, totals, showSessions, showRoas };
}

/** Display name of a drill step for breadcrumbs. */
export function stepName(p: Prepared, step: DrillStep) {
  return step.level === "source" ? utmSourceLabel(step.id) : step.level === "told" ? BUCKET_LABEL.told.name : campaignName(p, step.id);
}

/** Sales for the sheet: refunded first, then newest. */
export function sheetLines(lines: readonly SaleLine[]) {
  return [...lines].sort(
    (a, b) => Number(b.refunded > 0) - Number(a.refunded > 0) || b.sale.createdDay.localeCompare(a.sale.createdDay) || a.sale.id.localeCompare(b.sale.id),
  );
}

// ---------------------------------------------------------------- chart

export type ChartMetric = "net" | "paid" | "collected" | "refunds";
type ChartSeries = { key: string; label: string; color: string };
type ChartBucket = { from: string; to: string; label: string; long: string; values: Record<string, number>; total: number };
export type ChartData = { interval: "day" | "week"; series: ChartSeries[]; buckets: ChartBucket[] };

/** Validated categorical chart colour slots. */
export const CHART_COLOR_VARS =
  "[--chart-s1:#3568b2] [--chart-s2:#d58d25] [--chart-s3:#009589] [--chart-s4:#d45b3d] [--chart-s5:#8c5cad] [--chart-s0:#b3aea6] dark:[--chart-s1:#5589d7] dark:[--chart-s2:#c68627] dark:[--chart-s3:#00998c] dark:[--chart-s4:#c9593d] dark:[--chart-s5:#9868ba] dark:[--chart-s0:#5c6068]";
const SOURCE_COLORS = ["var(--chart-s1)", "var(--chart-s2)", "var(--chart-s3)", "var(--chart-s4)"];
const OTHER = { key: "__other", label: "Other sources", color: "var(--chart-s5)" };
const UNTRACKED = { key: "__untracked", label: "Not tracked", color: "var(--chart-s0)" };
/** Desk "Heard from" sales, as in the breakdown's own row: the tiles' neutral tone, never a tracked source's. */
const TOLD_SERIES = { key: "__told", label: BUCKET_LABEL.told.name, color: "var(--muted-foreground)" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dm = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

/** Daily up to 31 days, weekly (Monday to Sunday, clipped to the range) above. */
export function chartData(p: Prepared, metric: ChartMetric): ChartData {
  const { from, to } = p.report;
  const days = reportDayCount(from, to) ?? 1;
  const interval = days > 31 ? "week" : "day";
  const buckets: ChartBucket[] = [];
  for (let day = from; day <= to; ) {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    const end = interval === "day" ? day : [addDays(day, (7 - weekday) % 7), to].sort()[0];
    const span = (reportDayCount(day, end) ?? 1);
    buckets.push({
      from: day,
      to: end,
      label: interval === "day" ? dm(day) : `${dm(day)}–${dm(end)}`,
      long: interval === "day" ? `${WEEKDAYS[weekday]} ${dm(day)}` : `${span < 7 ? "Part week" : "Week"} ${dm(day)}–${dm(end)}`,
      values: {},
      total: 0,
    });
    day = addDays(end, 1);
  }
  const index = (day?: string) => (day ? buckets.findIndex((b) => day >= b.from && day <= b.to) : -1);

  // Series: the four biggest sources by the chosen metric, the rest as "Other sources", then Told staff
  // (when there are any, the breakdown's own row) and not tracked.
  const sourceOf = (line: SaleLine) => (line.group === "told" ? TOLD_SERIES.key : line.touch ? line.touch.source : UNTRACKED.key);
  const points: { key: string; day?: string; value: number }[] = [];
  for (const line of p.lines) {
    if (!p.cash) {
      points.push({ key: sourceOf(line), day: line.sale.createdDay, value: metric === "net" ? line.collected - line.refunded : line.paid });
    } else if (metric === "paid") {
      if (line.paid) points.push({ key: sourceOf(line), day: line.sale.paidDay, value: 1 });
    }
  }
  if (p.cash && metric !== "paid") {
    const bySale = new Map(p.lines.map((line) => [line.sale.id, line]));
    for (const event of p.report.events) {
      const line = bySale.get(event.saleId);
      if (!line || (metric === "collected" && event.kind !== "payment") || (metric === "refunds" && event.kind !== "refund")) continue;
      points.push({ key: sourceOf(line), day: event.day, value: metric === "net" && event.kind === "refund" ? -event.amount : event.amount });
    }
  }
  const totals = new Map<string, number>();
  const ownSeries = (key: string) => key === UNTRACKED.key || key === TOLD_SERIES.key;
  for (const point of points) if (!ownSeries(point.key)) add(totals, point.key, Math.abs(point.value));
  const ranked = [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key]) => key);
  const named = ranked.length > SOURCE_COLORS.length + 1 ? ranked.slice(0, SOURCE_COLORS.length) : ranked.slice(0, SOURCE_COLORS.length + 1);
  const series: ChartSeries[] = named.map((key, i) => ({ key, label: utmSourceLabel(key), color: SOURCE_COLORS[i] ?? OTHER.color }));
  if (ranked.length > named.length) series.push(OTHER);
  if (p.lines.some((line) => line.group === "told")) series.push(TOLD_SERIES);
  series.push(UNTRACKED);
  const keyFor = (key: string) => (ownSeries(key) || named.includes(key) ? key : OTHER.key);

  for (const bucket of buckets) for (const s of series) bucket.values[s.key] = 0;
  for (const point of points) {
    const i = index(point.day);
    if (i < 0) continue;
    buckets[i].values[keyFor(point.key)] += point.value;
  }
  for (const bucket of buckets) bucket.total = Object.values(bucket.values).reduce((a, b) => a + b, 0);
  return { interval, series, buckets };
}

/** A round axis step for `max` split into about `n` parts. */
export function niceStep(max: number, n = 4) {
  if (max <= 0) return 1;
  const raw = max / n;
  const power = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) ?? 10) * power;
}

export function formatRoas(value: number) {
  return `${value.toFixed(2)}×`;
}

export function formatPercent(value: number | null) {
  return value === null ? "—" : `${(value * 100).toFixed(2)}%`;
}

/** The last day of the month `day` is in. */
export const monthEnd = (day: string) => addDays(`${addDays(`${day.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1);

export type HeldMoney = { after: string; earned: number; held: number; stays: { id: string; label: string; ref?: string; checkIn: string; amount: number }[] };

/**
 * Finance: the part of the money in these dates that is for stays checking in after their last month. `earned` and
 * `held` add up to `net` to the satang: nothing is moved, only told apart. Null when nothing is held, or when a
 * stay's check-in is not known.
 */
export function heldForLater(p: Prepared, net: number): HeldMoney | null {
  if (!p.cash) return null;
  const after = monthEnd(p.report.to), stays: HeldMoney["stays"] = [];
  for (const { sale, collected, refunded } of p.lines) {
    if (sale.kind !== "stay" || (!collected && !refunded)) continue;
    if (sale.checkIn === undefined) return null;
    if (sale.checkIn > after) stays.push({ id: sale.id, label: sale.label, ref: sale.ref, checkIn: sale.checkIn, amount: collected - refunded });
  }
  if (!stays.length) return null;
  const held = stays.reduce((sum, stay) => sum + stay.amount, 0);
  return { after, earned: net - held, held, stays: stays.sort((a, b) => a.checkIn.localeCompare(b.checkIn) || a.id.localeCompare(b.id)) };
}

/** Marketing: what was given back after the last day chosen, already taken off the totals. */
export const refundedAfter = (p: Prepared) => (p.cash ? 0 : p.lines.reduce((sum, line) => sum + (line.sale.refundedLater ?? 0), 0));
