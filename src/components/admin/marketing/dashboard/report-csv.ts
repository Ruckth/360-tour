import { toCsv } from "@/lib/admin/csv";
import { formatDateTime } from "@/shared/format";
import { heardFromLabel } from "../../heard-from";
import { slugPath, type Breakdown, type BreakdownRow, type Prepared, type Roas, type TotalRow } from "./report-model";

// The dashboard's CSV export, built in the browser from the same read. Amounts are plain numbers in
// baht, to the satang, so rows add up to their totals. Refunds are positive; net can be negative.

export type ExportKind = "summary" | "sales" | "drill";

const VIEW_LABEL = { source: "Source", campaign: "Campaign", link: "Link", coupon: "Coupon" } as const;

/** The `#` lines at the top of every export, so a file explains itself when it's forwarded. */
export function csvMeta(p: Prepared, propertyName: string, stale = false): string[][] {
  const { report, filters } = p, behind = report.health.updating + report.health.late.length;
  return [
    [`# Marketing report`],
    [`# Time zone: ${report.timeZone}`],
    [`# Currency: ${report.currency}`],
    [`# Attribution: ${report.model} (${filters.touch === "first" ? "first touch" : "last touch"})`],
    [`# Basis: ${report.basis === "cash" ? "Finance (cash date: money and coupon settlements dated in range)" : "Marketing (visit cohort: sales made in range, all their money to date)"}`],
    [`# Conversion: distinct consented sessions behind paid web stays / sessions started in range; breakdowns follow the session link and campaign`],
    [`# Dates: ${report.from} to ${report.to}`],
    [`# Property: ${propertyName}`],
    [`# As of: ${formatDateTime(report.asOf)} ${report.timeZone}`],
    ...(stale ? [[`# Stale: refresh failed; retained snapshot as of ${formatDateTime(report.asOf)}`]] : []),
    ...(report.truncated ? [[`# Incomplete: the read limit was reached, so figures are partial`]] : []),
    ...(behind ? [[`# Not up to date: the last change on ${behind} ${behind === 1 ? "sale" : "sales"} is not counted yet`]] : []),
    ...(report.excluded.nonThb ? [[`# Left out: ${report.excluded.nonThb} sales in another currency`]] : []),
  ];
}

const amount = (value: number) => value / 100;
const roasCells = (roas: Roas | undefined): [string, string | number] =>
  roas?.kind === "value" ? [roas.value.toFixed(2), amount(roas.spend)] : roas?.kind === "all_properties_only" ? ["all properties only", ""] : ["", ""];

export function summaryCsvModel(p: Prepared, propertyName: string, table: Breakdown, path: string, stale = false) {
  const header = [
    "Row",
    VIEW_LABEL[table.view],
    "Detail",
    ...(table.showSessions ? ["Sessions"] : []),
    p.cash ? "First-payment sales" : "Paid",
    "Other paid sales",
    ...(p.cash ? ["Coupon-only settlements"] : []),
    "Current-link paid stays",
    ...(table.showSessions ? ["Converted sessions", "Session conversion %"] : []),
    "Discounts",
    "Collected",
    "Refunds",
    "Net",
    ...(table.showRoas ? ["ROAS", "Spend in range"] : []),
  ];
  const line = (type: string, row: BreakdownRow | TotalRow, detail: string) => [
    type,
    row.name,
    detail,
    ...(table.showSessions ? [row.sessions === null ? "" : String(row.sessions)] : []),
    String(row.paid),
    String(row.paidOther),
    ...(p.cash ? [String(row.couponOnlySettlements)] : []),
    String(row.currentLinkPaidStays),
    ...(table.showSessions ? [String(row.convertedSessions), row.conv === null ? "" : (row.conv * 100).toFixed(2)] : []),
    amount(row.discount),
    amount(row.collected),
    amount(row.refunded),
    amount(row.net),
    ...(table.showRoas ? roasCells(row.roas) : []),
  ];
  const metadata = [
    ...csvMeta(p, propertyName, stale),
    [`# Table: ${VIEW_LABEL[table.view]}${path ? ` · ${path}` : ""}`],
    ...(table.view === "coupon" ? [[`# Coupons regroup the same sales: never add this table to the source table`]] : []),
  ];
  const rows = [
    ...table.rows.map((row) => line(row.kind === "told" ? "told staff" : "tracked", row, row.sub ?? "")),
    ...table.pinned.map((row) => line(row.kind === "none" ? "no coupon" : row.kind === "told" ? "told staff" : "not tracked", row, row.sub ?? "")),
    ...table.totals.map((row) => line("total", row, row.note ?? "")),
  ];
  return { metadata, header, rows };
}

export function summaryCsv(p: Prepared, propertyName: string, table: Breakdown, path: string) {
  return serializeExport(summaryCsvModel(p, propertyName, table, path));
}

export function salesCsvModel(p: Prepared, propertyName: string, { lines = p.lines, path, stale = false, identifiable = true }: { lines?: Prepared["lines"]; path?: string; stale?: boolean; identifiable?: boolean } = {}) {
  const properties = new Map(p.report.properties.map((x) => [x.id as string, x.name]));
  const header = [
    "Kind", ...(identifiable ? ["Id", "Reference", "Guest or customer"] : []), "Property", "Channel", "Tracking", "Evidence", "Source", "Medium", "Campaign",
    "Link", "Coupon", "Custom price", "Current-link only", "Created day", "Paid day", p.cash ? "First payment in range" : "Paid", ...(p.cash ? ["Settlement day", "Coupon-only settlement"] : []), "Collected", "Refunds", "Discount", "Net",
    // Last, so every existing column keeps its position: what the guest told staff (no tracked link).
    "Heard from",
  ];
  const rows = lines.map(({ sale, touch, group, paid, paidOther, couponOnlySettlements, collected, refunded, discount }) => [
    sale.kind,
    ...(identifiable ? [sale.id, sale.ref ?? "", sale.label] : []),
    sale.propertyId ? (properties.get(sale.propertyId) ?? "") : "",
    sale.channel,
    group,
    sale.evidence ?? "",
    touch?.source ?? "",
    touch?.medium ?? "",
    touch?.campaignName ?? "",
    touch ? slugPath(touch.slug) : "",
    sale.coupon?.code ?? "",
    sale.customPrice ? "yes" : "no",
    sale.evidence === "current_link" && !sale.session ? "yes" : "no",
    sale.createdDay,
    sale.paidDay ?? "",
    paid || paidOther ? "yes" : "no",
    ...(p.cash ? [sale.settlementDay ?? "", couponOnlySettlements ? "yes" : "no"] : []),
    amount(collected),
    amount(refunded),
    amount(discount),
    amount(collected - refunded),
    sale.heardFrom ? heardFromLabel(sale.heardFrom) : "",
  ]);
  const metadata = [...csvMeta(p, propertyName, stale), [`# Sales scope: ${path || "All filtered sales"}`], [`# Record detail: ${identifiable ? "Identifiers and guest/customer names" : "Operational fields only"}`]];
  return { metadata, header, rows };
}

export function salesCsv(p: Prepared, propertyName: string) {
  return serializeExport(salesCsvModel(p, propertyName));
}

export function serializeExport({ metadata, header, rows }: ReturnType<typeof salesCsvModel>) {
  return toCsv([...metadata, header, ...rows]);
}

export function csvFileName(p: Prepared, kind: ExportKind) {
  return `marketing-${kind}-${p.report.basis}-${p.report.from}-to-${p.report.to}.csv`;
}
