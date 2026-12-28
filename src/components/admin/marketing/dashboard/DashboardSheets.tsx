import type { Href } from "@/platform/href";
import { LazyBookingSheet } from "../../lazy-booking-sheet";
import { Disclosure } from "@/components/ui/disclosure";
import { Download, ExternalLink, Undo2 } from "lucide-react";
import { canReadMarketingPersonalData } from "convex/shared/marketingPrivacy";
import { staffCalendarHref } from "@/lib/staff-links";
import Link from "@/platform/link";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { pluralize } from "../../admin-bulk";
import { StatusBadge } from "../../StatusBadge";
import { ChoiceGroup, CouponChip, EditorSheet, FactList } from "../MarketingBits";
import { useMarketingAccess } from "../MarketingAccess";
import { formatDate, formatDateTime, formatMoney } from "@/shared/format";
import { staffDateTime } from "@/shared/format/dates";
import { csvFileName, salesCsvModel, serializeExport, summaryCsvModel, type ExportKind } from "./report-csv";
import { formatRoas, roasFor, sheetLines, slugPath, sumLines, type Breakdown, type Prepared, type SaleLine } from "./report-model";

// The sales list a row drills into, the metric definitions, and the CSV export.

export type SalesSheetTarget = { title: string; sub?: string; lines: SaleLine[]; campaignId?: string };

const KIND_LABEL = { stay: "Stay", order: "Checkout order", appointment: "Desk payment" } as const;
const CHANNEL_LABEL = { web: "Website", web_chat: "Website chat", messaging: "Messaging", admin: "Admin booking", pos: "Checkout", desk: "Desk" } as const;
const SHEET_LIMIT = 25;

function SaleItem({ line, p, onOpenStay, orderHref }: { line: SaleLine; p: Prepared; onOpenStay: (id: string) => void; orderHref: (id: string) => Href }) {
  const { sale, touch } = line;
  const { role } = useMarketingAccess();
  const property = sale.propertyId ? p.report.properties.find((x) => x.id === sale.propertyId)?.name : undefined;
  const refundedAll = sale.refunded > 0 && sale.refunded >= sale.collected;
  const otherFirst = p.filters.touch === "last" && sale.first && sale.last && sale.first.linkId !== sale.last.linkId ? sale.first : null;
  const net = line.collected - line.refunded;
  const action = role !== "admin" ? null :
    sale.kind === "stay" ? (
      <div className="flex flex-wrap gap-x-3">
        <Button type="button" variant="link" onPointerEnter={LazyBookingSheet.preload} onFocus={LazyBookingSheet.preload} onTouchStart={LazyBookingSheet.preload} onClick={() => onOpenStay(sale.id)} className="h-auto w-fit rounded p-0 text-xs underline-offset-2 pointer-coarse:min-h-11">Open booking</Button>
        <Link href={`/admin/hotel?booking=${encodeURIComponent(sale.id)}`} className="inline-flex w-fit items-center gap-1 rounded text-xs font-semibold underline-offset-2 hover:underline pointer-coarse:min-h-11">Open in Hotel bookings <ExternalLink aria-hidden className="size-3.5" /></Link>
      </div>
    ) : sale.kind === "order" ? (
      <Link href={orderHref(sale.id)} className="inline-flex w-fit items-center gap-1 rounded text-xs font-semibold text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">
        Open order
        <ExternalLink aria-hidden className="size-3.5" />
      </Link>
    ) : (
      <Link href={staffCalendarHref({ appointmentId: sale.id })} className="inline-flex w-fit items-center text-xs font-semibold underline pointer-coarse:min-h-11 pointer-coarse:min-w-11">Open in Staff bookings</Link>
    );
  return (
    <li className="grid gap-2 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">{sale.label}</p>
          <p className="text-xs text-muted-foreground">
            {[KIND_LABEL[sale.kind], sale.ref, property, CHANNEL_LABEL[sale.channel]].filter(Boolean).join(" · ")}
          </p>
          {touch ? (
            <p className="text-xs text-muted-foreground">
              Via <span className="font-mono text-foreground">{slugPath(touch.slug)}</span> · {touch.campaignName}
              {sale.evidence === "scanned" ? " · scanned at checkout" : sale.evidence === "current_link" ? " · link as it is now" : ""}
            </p>
          ) : null}
          {otherFirst ? <p className="text-xs text-muted-foreground">First touch {slugPath(otherFirst.slug)}</p> : null}
        </div>
        <div className="shrink-0 text-right">
          <p className="text-sm font-semibold tabular-nums text-foreground">{formatMoney(line.collected)}</p>
          {line.refunded ? <p className="text-xs tabular-nums text-muted-foreground">−{formatMoney(line.refunded)}</p> : null}
          {line.refunded ? <p className="text-xs font-medium tabular-nums text-foreground">{formatMoney(net)} net</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {!sale.refunded ? (
          <StatusBadge tone="success" label={sale.kind === "order" && sale.collected === 0 && sale.discount > 0 ? "Coupon-only settlement" : sale.kind === "stay" ? "Payment received" : "Paid"} />
        ) : (
          <StatusBadge tone="neutral" label={refundedAll ? "Refunded" : "Partly refunded"} />
        )}
        {sale.customPrice ? <StatusBadge tone="neutral" label="Custom price" /> : null}
        {sale.coupon ? <CouponChip code={sale.coupon.code} /> : null}
        {line.discount ? <span className="text-muted-foreground">{formatMoney(line.discount)} off</span> : null}
        <span className="text-muted-foreground">
          {sale.kind === "stay" ? "Booked" : "Sold"} {formatDate(sale.createdDay)}
          {sale.paidDay ? ` · first payment ${formatDate(sale.paidDay)}` : ""}
          {sale.settlementDay && !sale.paidDay ? ` · coupon settlement ${formatDate(sale.settlementDay)}` : ""}
        </span>
      </div>
      {action}
    </li>
  );
}

export function SalesSheet({
  target,
  p,
  onClose,
  onOpenStay,
  orderHref,
}: {
  target: SalesSheetTarget | null;
  p: Prepared;
  onClose: () => void;
  onOpenStay: (id: string) => void;
  orderHref: (id: string) => Href;
}) {
  const [limit, setLimit] = useState(SHEET_LIMIT);
  const { role } = useMarketingAccess();
  const lines = useMemo(() => (target ? sheetLines(target.lines) : []), [target]);
  const money = sumLines(lines);
  const refunded = lines.filter((line) => line.refunded > 0);
  // Spend is entered per campaign, so a link's list shows its whole campaign's ROAS, never the link's net over that spend.
  const roas = target?.campaignId ? roasFor(p, [target.campaignId]) : null;
  const shown = lines.slice(0, limit);
  return (
    <EditorSheet
      open={!!target}
      onClose={() => {
        setLimit(SHEET_LIMIT);
        onClose();
      }}
      header={
        <>
          <SheetTitle>{target?.title}</SheetTitle>
          <SheetDescription>
            {target?.sub ? `${target.sub} · ` : ""}
            {p.cash ? "Payments, refunds or coupon settlements" : "Sales made"} {formatDate(p.report.from)}–{formatDate(p.report.to)} · {p.filters.touch === "first" ? "first touch" : "last touch"}
            {` · Snapshot ${formatDateTime(p.report.asOf)}`}
          </SheetDescription>
        </>
      }
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        <div className="grid gap-5">
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border text-sm sm:grid-cols-4">
            {[
              [p.cash ? "First-payment sales" : "Paid", `${money.paid}${money.paidOther ? ` + ${money.paidOther} orders` : ""}${money.couponOnlySettlements ? ` + ${money.couponOnlySettlements} coupon-only settlements` : ""}`],
              ["Collected", formatMoney(money.collected)],
              ["Refunds", money.refunded ? formatMoney(money.refunded) : "—"],
              ["Net", formatMoney(money.net)],
            ].map(([term, value]) => (
              <div key={term} className="bg-card p-3">
                <dt className="text-xs text-muted-foreground">{term}</dt>
                <dd className="font-semibold tabular-nums text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
          {roas?.kind === "value" ? (
            <p className="text-xs text-muted-foreground">
              Whole campaign ROAS {formatRoas(roas.value)} · {formatMoney(Math.round(roas.net))} net ÷ {formatMoney(Math.round(roas.spend))} spend. Spend isn’t split by link.
            </p>
          ) : null}
          {refunded.length ? (
            <div className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm">
              <Undo2 aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <p className="min-w-0 text-muted-foreground">
                <span className="font-medium text-foreground">
                  {pluralize(refunded.length, "sale")} with refunds reduced net by {formatMoney(money.refunded)}.
                </span>{" "}
                Sales with money received still count as first paid; refunds don’t give coupon uses back.
              </p>
            </div>
          ) : null}
          <section aria-labelledby="sales-list" className="grid gap-1">
            <h3 id="sales-list" className="admin-eyebrow">
              Sales · refunded first, then newest
            </h3>
            {role !== "admin" ? <p className="text-xs text-muted-foreground">Read-only sale details. Booking and receipt screens require system administrator access.</p> : null}
            {lines.length ? (
              <>
                <ul className="divide-y divide-border border-y border-border">
                  {shown.map((line) => (
                    <SaleItem key={line.sale.id} line={line} p={p} onOpenStay={onOpenStay} orderHref={orderHref} />
                  ))}
                </ul>
                <p role="status" className="py-2 text-xs text-muted-foreground">Showing {shown.length} of {lines.length} sales</p>
                {lines.length > SHEET_LIMIT ? <Button type="button" variant="outline" size="sm" className="mt-1 w-full" aria-disabled={shown.length === lines.length} onClick={() => { if (shown.length < lines.length) setLimit(limit + SHEET_LIMIT); }}>
                  {shown.length < lines.length ? `Show next ${Math.min(SHEET_LIMIT, lines.length - shown.length)} sales` : "All sales shown"}
                </Button> : null}
              </>
            ) : (
              <p className="py-6 text-center text-sm text-muted-foreground">No sales in these dates.</p>
            )}
          </section>
        </div>
      </div>
    </EditorSheet>
  );
}

const DEFINITIONS: [string, string][] = [
  ["Consented session", "A visit recorded after the guest allowed measurement, including direct arrivals. Sessions are visits, not people: one guest can make several, and guests who decline aren’t counted, so sessions undercount."],
  ["Paid booking", "A stay with at least one recorded payment. A later refund keeps it paid but lowers net. Checkout orders and desk payments are in the money figures but not in this count."],
  ["Booked rate", "Distinct consented sessions behind paid web stays ÷ sessions started in the range. Several stays from one session count once; sessions outside the range are excluded. Breakdown rates follow the session’s recorded link and campaign, independently of first/last sales attribution. Current-link paid stays without a session are counted separately."],
  ["Collected and net", "Collected is money actually received, after discounts. Net is collected minus refunds. Net is not profit: costs, commissions and taxes aren’t taken off."],
  ["First-payment sales", "Finance counts sales receiving their first actual payment in range. A partial stay payment counts; this does not mean the stay is fully settled. Coupon-only checkout settlements are counted separately."],
  ["Coupon-only checkout settlements", "Checkout orders with a positive coupon discount and no own cash received, dated by settlement. A mixed stay and service checkout counts stay cash once on the stay and fully covered services once here."],
  ["Discounts granted", "Coupon discounts dated by first payment for stays and desk sales, or checkout settlement for orders. Includes fully coupon-covered orders. Custom-price stays retain coupon usage and attribution but report zero coupon discount and show a Custom price flag. The direct-booking offer isn’t included. A real void or refund keeps the use; voiding money never received releases it."],
  ["Return on ad spend", "Net of a campaign’s sales ÷ the spend entered for the same dates (spread evenly over each entry’s days). A source’s ROAS covers its campaigns that have spend. No spend means no ROAS, never ฿0. ROAS shows what came back, not that the ad caused the sale."],
  ["Last touch and first touch", "Last touch credits the last tracked link the guest opened within 30 days before booking; first touch credits the first. Both split the same sales, so never add them together. Scanned and current-link sales have one touch, used for both."],
  ["Marketing view and Finance view", "Marketing (visit cohort) shows sales made in the dates with all their money to date. Finance (cash date) counts each payment and refund on its business date, including money for older sales. It also includes coupon discounts on checkout settlements in range, without adding a cash payment."],
  ["Not tracked, staff-entered and messaging", "Not tracked: website bookings with no tracked link (typed address, declined measurement, another device). Staff-entered: admin bookings, checkout orders and desk payments. Messaging: stays booked through LINE, WhatsApp, Messenger or Instagram. All count in business totals. Paid web stays with a consented session started in range also count in conversion."],
  ["Told staff", "Stays with no tracked link where staff recorded what the guest said (Heard from). Its own row, split by answer; never in tracked figures or ROAS."],
  ["Coupon table", "Regroups the same sales by the coupon used, tracked or not. It overlaps the other tables, so never add it to the Source table."],
  ["Property filter", "Keeps sales for that property. Sales without one, such as checkout orders, show only under All properties. Sessions, conversion and ROAS are for All properties only."],
  ["Time zone and currency", "Days are Bangkok days (Asia/Bangkok). Money is THB; sales in another currency are left out and counted in a note."],
];

export function DefinitionsSheet({ open, onClose, onCloseAutoFocus }: { open: boolean; onClose: () => void; onCloseAutoFocus?: (event: Event) => void }) {
  return (
    <EditorSheet
      open={open}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
      header={
        <>
          <SheetTitle>Metric definitions</SheetTitle>
          <SheetDescription>What each number counts, and what it doesn’t.</SheetDescription>
        </>
      }
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        <dl className="divide-y divide-border border-y border-border text-sm">
          {DEFINITIONS.map(([term, text]) => (
            <div key={term} className="grid gap-1 py-3">
              <dt className="font-semibold text-foreground">{term}</dt>
              <dd className="text-muted-foreground">{text}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-xs text-muted-foreground">Numbers may differ from Google Analytics or ad platforms, which use their own identity and attribution rules.</p>
      </div>
    </EditorSheet>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function ExportDialog({
  open,
  onOpenChange,
  p,
  breakdown,
  pathLabel,
  propertyName,
  stale,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  p: Prepared;
  breakdown: Breakdown;
  pathLabel: string;
  propertyName: string;
  stale: boolean;
}) {
  const identifiable = canReadMarketingPersonalData(useMarketingAccess());
  const behind = p.report.health.updating + p.report.health.late.length;
  const [selectedKind, setKind] = useState<ExportKind>("summary");
  const canExportDrill = Boolean(pathLabel && breakdown.scopedLines.length);
  const kind = selectedKind === "drill" && !canExportDrill ? "summary" : selectedKind;
  const model = useMemo(() => {
    if (!open) return null;
    if (kind === "summary") return summaryCsvModel(p, propertyName, breakdown, pathLabel, stale);
    return salesCsvModel(p, propertyName, kind === "drill" ? { lines: breakdown.scopedLines, path: pathLabel, stale, identifiable } : { stale, identifiable });
  }, [open, kind, p, propertyName, breakdown, pathLabel, stale, identifiable]);
  const tab = { source: "Source", campaign: "Campaign", link: "Link", coupon: "Coupon" }[breakdown.view];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export CSV</DialogTitle>
          <DialogDescription>Built from the figures on screen. The first lines say how they were counted.</DialogDescription>
        </DialogHeader>
        <ChoiceGroup<ExportKind>
          name="export-kind"
          label="What to export"
          value={kind}
          onChange={setKind}
          columns="grid-cols-1"
          options={[
            { value: "summary", label: "Current breakdown table", hint: `${tab}${pathLabel ? ` · ${pathLabel}` : ""}, with its totals` },
            { value: "sales", label: "All filtered sales", hint: pluralize(p.lines.length, "sale") },
            ...(canExportDrill ? [{ value: "drill" as const, label: "Sales in this drill", hint: `${pathLabel} · ${pluralize(breakdown.scopedLines.length, "sale")}` }] : []),
          ]}
        />
        {kind !== "summary" ? <p className="text-xs text-muted-foreground">{identifiable ? "This export includes sale identifiers, references and guest or customer names." : "This export contains operational fields only."}</p> : null}
        <FactList
          className="rounded-lg border border-border p-3"
          rows={[
            ["Dates", `${formatDate(p.report.from)}–${formatDate(p.report.to)}`],
            ["Basis", p.cash ? "Finance (cash date)" : "Marketing (visit cohort)"],
            ["Attribution", `${p.report.model} · ${p.filters.touch === "first" ? "first touch" : "last touch"}`],
            ["Property", propertyName],
            ["As of", `${staffDateTime(p.report.asOf)} · Asia/Bangkok · THB`],
          ]}
        />
        <div className="grid min-w-0 gap-2">
          <p className="admin-eyebrow">Data preview</p>
          {model ? <>
            <div data-testid="csv-preview" role="region" aria-label="First data rows of the CSV" tabIndex={0} className="max-h-44 overflow-auto rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <table className="text-left text-xs">
                <thead><tr>{model.header.map((column) => <th scope="col" key={column} className="whitespace-nowrap border-b px-3 py-2">{column}</th>)}</tr></thead>
                <tbody>{model.rows.slice(0, model.rows.length <= 4 ? 4 : 3).map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column} className="min-w-20 whitespace-pre-wrap border-b px-3 py-2">{cell}</td>)}</tr>)}</tbody>
              </table>
            </div>
            <Disclosure label="File metadata" className="text-xs text-muted-foreground">
              <ul className="mt-2 grid gap-1">{model.metadata.map(([line]) => <li key={line}>{line}</li>)}</ul>
            </Disclosure>
          </> : null}
        </div>
        {stale || p.report.truncated || behind ? <p role="status" className="text-sm text-amber-700 dark:text-amber-300">{stale ? "Refresh failed. This download uses the retained snapshot. " : ""}{p.report.truncated ? "The read limit was reached. The exported figures are partial. " : ""}{behind ? `${pluralize(behind, "sale")} changed and ${behind === 1 ? "isn’t" : "aren’t"} counted yet.` : ""}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => {
              if (!model) return;
              download(csvFileName(p, kind), serializeExport(model));
              onOpenChange(false);
            }}
          >
            <Download aria-hidden className="size-4" />
            Download CSV
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
