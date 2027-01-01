import { SelectField } from "@/components/ui/select-field";
import { Card } from "@/components/ui/card";

import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Plus } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { StatusBadge } from "../../StatusBadge";
import type { Tone } from "../../status-tones";
import { useMarketingAccess } from "../MarketingAccess";
import { formatMoney } from "@/shared/format";
import {
  buildBreakdown,
  DEFAULT_SORT,
  formatPercent,
  formatRoas,
  stepName,
  type Breakdown,
  type BreakdownRow,
  type BreakdownView,
  type DrillStep,
  type Prepared,
  type Roas,
  type Sort,
  type SortKey,
  type TotalRow,
} from "./report-model";

// The breakdown with Source / Campaign / Link / Coupon tabs and drill-down breadcrumbs: a table
// where the section is wide enough to show every column (TABLE / CARDS, a container query, since the
// admin sidebar takes 16rem of a laptop screen), cards everywhere else.

const VIEWS: { value: BreakdownView; label: string }[] = [
  { value: "source", label: "Source" },
  { value: "campaign", label: "Campaign" },
  { value: "link", label: "Link" },
  { value: "coupon", label: "Coupon" },
];

const NOTES: Record<BreakdownView, string> = {
  source: "Source is the link’s configured origin, not where it was opened.",
  campaign: "ROAS is net sales ÷ spend for these dates.",
  link: "Paused and ended links stay listed while they have results.",
  coupon: "The same sales grouped by coupon, so don’t add these to other tables.",
};

const STATUS_TONE: Record<string, Tone> = { draft: "neutral", paused: "muted", ended: "muted", archived: "muted", expired: "muted" };
const statusLabel = (status: string) => status.charAt(0).toUpperCase() + status.slice(1);

/** Opaque tint for the header, footers and row hover, so the sticky name column matches its row. */
const TINT = "bg-[color-mix(in_oklab,var(--muted)_40%,var(--card))]";
const HOVER_TINT = "hover:bg-[color-mix(in_oklab,var(--muted)_40%,var(--card))]";
const GROUP_HOVER_TINT = "group-hover/row:bg-[color-mix(in_oklab,var(--muted)_40%,var(--card))]";

const TABLE = "hidden max-w-full overflow-x-auto @[68rem]:block";
const CARDS = "@[68rem]:hidden";

const num = (value: number) => value.toLocaleString("en-US");
const Dash = ({ title }: { title?: string }) => (
  <span className="text-muted-foreground" title={title}>
    —
  </span>
);

type Column = { key: SortKey; label: string };

function columns(b: Breakdown, cash: boolean): Column[] {
  const label = VIEWS.find((v) => v.value === b.view)!.label;
  return [
    { key: "name", label: b.path.length ? drillColumn(b.path[b.path.length - 1]) : label },
    ...(b.showSessions ? [{ key: "sessions" as const, label: "Sessions" }] : []),
    { key: "paid", label: cash ? "First paid" : b.view === "coupon" ? "Paid uses" : "Paid" },
    ...(b.showSessions ? [{ key: "conv" as const, label: "Booked rate" }] : []),
    { key: "discount", label: "Discounts" },
    { key: "collected", label: "Collected" },
    { key: "refunded", label: "Refunds" },
    { key: "net", label: "Net" },
    ...(b.showRoas ? [{ key: "roas" as const, label: "ROAS" }] : []),
  ];
}

/** What the rows under a drill step are. */
function drillColumn(step: DrillStep) {
  return step.level === "source" ? "Campaign" : step.level === "told" ? "Heard from" : "Link";
}

function RoasCell({ roas, onAddSpend, tracked, eligible = [] }: { roas?: Roas; onAddSpend?: (ids: string[]) => void; tracked: boolean; eligible?: string[] }) {
  const { capabilities } = useMarketingAccess();
  if (!roas || !tracked) return <Dash />;
  if (roas.kind === "all_properties_only") return <span className="text-xs text-muted-foreground">All properties only</span>;
  if (roas.kind === "missing") {
    const addable = roas.campaignIds.filter((id) => eligible.includes(id));
    if (!capabilities.spend || !onAddSpend || !addable.length) return <Dash title="No spend entered for these dates" />;
    return (
      <button
        type="button"
        onClick={() => onAddSpend(addable)}
        className="relative z-10 inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
      >
        <Plus aria-hidden className="size-3.5" />
        Add spend
      </button>
    );
  }
  return (
    <>
      <span className="font-semibold text-foreground">{formatRoas(roas.value)}</span>
      <span className="block whitespace-nowrap text-xs text-muted-foreground">{formatMoney(Math.round(roas.spend))} spend</span>
    </>
  );
}

function Cell({ row, col, onAddSpend, eligible }: { row: BreakdownRow | TotalRow; col: SortKey; onAddSpend?: (ids: string[]) => void; eligible?: string[] }) {
  const kind = "kind" in row ? row.kind : "total";
  const untracked = kind === "unknown" || kind === "staff" || kind === "messaging" || kind === "told" || kind === "none";
  switch (col) {
    case "sessions":
      return row.sessions === null ? <Dash /> : <>{num(row.sessions)}</>;
    case "conv":
      if (untracked) return <span className="text-xs text-muted-foreground">Excluded</span>;
      return row.conv === null ? <Dash /> : <>{formatPercent(row.conv)}</>;
    case "paid":
      return (
        <>
          {num(row.paid)}
          {row.couponOnlySettlements ? <span className="block text-xs font-normal text-muted-foreground">+{num(row.couponOnlySettlements)} coupon-only</span> : null}
          {row.paidOther ? <span className="block whitespace-nowrap text-xs font-normal text-muted-foreground">+{num(row.paidOther)} {row.paidOther === 1 ? "order" : "orders"}</span> : null}
        </>
      );
    case "discount":
      return row.discount ? <>{formatMoney(row.discount)}</> : <Dash />;
    case "collected":
      return <>{formatMoney(row.collected)}</>;
    case "refunded":
      return row.refunded ? <span className="text-muted-foreground">{formatMoney(row.refunded)}</span> : <Dash />;
    case "net":
      return <span className="font-semibold text-foreground">{formatMoney(row.net)}</span>;
    case "roas":
      return <RoasCell roas={row.roas} onAddSpend={kind === "total" ? undefined : onAddSpend} tracked={!untracked} eligible={eligible} />;
    default:
      return null;
  }
}

function drillHint(row: BreakdownRow) {
  return row.drill.level === "sales" ? "Show sales" : row.drill.level === "source" ? "Show campaigns" : row.drill.level === "told" ? "Show answers" : "Show links";
}

function NameButton({ row, onOpen, card = false }: { row: BreakdownRow; onOpen: (row: BreakdownRow) => void; card?: boolean }) {
  return (
    <button
      type="button"
      data-drill-row={row.key}
      onClick={() => onOpen(row)}
      className={cn(
        "group flex w-full min-w-0 pointer-coarse:min-h-11 items-start gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        card && "after:absolute after:inset-0 after:content-['']",
      )}
    >
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn("min-w-0 font-medium text-foreground group-hover:underline group-hover:underline-offset-2", row.mono && "font-mono text-[13px]")}>{row.name}</span>
          {row.status ? <StatusBadge tone={STATUS_TONE[row.status] ?? "neutral"} label={statusLabel(row.status)} /> : null}
        </span>
        {row.sub ? <span className="text-xs text-muted-foreground">{row.sub}</span> : null}
        <span className="sr-only">. {drillHint(row)}</span>
      </span>
      {card ? null : <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-foreground" />}
    </button>
  );
}

function Divider({ view, noRate, colSpan }: { view: BreakdownView; noRate: boolean; colSpan?: number }) {
  const text =
    view === "coupon" ? (
      <>
        <span className="admin-eyebrow mr-2">No coupon</span>Sales without a coupon, so the column totals match the business total
      </>
    ) : (
      <>
        <span className="admin-eyebrow mr-2">Not tracked</span>Counted in business totals{noRate ? "" : " · direct visits with tracking consent can count in overall booked rate"}
      </>
    );
  return colSpan ? (
    <tr className="border-b border-border">
      <td colSpan={colSpan} className="bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
        {text}
      </td>
    </tr>
  ) : (
    <li className="px-4 py-2 text-xs text-muted-foreground [background:color-mix(in_oklab,var(--muted)_30%,var(--card))] md:col-span-2">{text}</li>
  );
}

/**
 * On a phone: the channels ranked by net, right under the total. A tap on one opens its figures in place (87), with the
 * way to its campaigns, which open in the breakdown below. They add up to the total above: under Finance's "Business net"
 * the last line is what came from no link.
 */
export function ChannelBars({ p, onAddSpend, onOpen }: { p: Prepared; onAddSpend: (campaignIds: string[]) => void; onOpen: (row: BreakdownRow) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const b = buildBreakdown(p, "source", [], DEFAULT_SORT);
  if (!b.rows.length) return null;
  const figures = columns(b, p.cash).filter((column) => column.key !== "name" && column.key !== "net");
  const eligible = p.report.campaigns.filter((campaign) => campaign.status === "active").map((campaign) => campaign.id);
  const most = Math.max(1, ...b.rows.map((row) => row.net));
  const net = (key: string) => b.totals.find((row) => row.key === key)?.net ?? 0;
  return (
    <section aria-labelledby="channel-bars-title" data-testid="channel-bars" className="grid min-w-0 gap-1">
      <h2 id="channel-bars-title" className="text-base font-semibold text-foreground">Channels by net</h2>
      <ul className="divide-y divide-border">
        {b.rows.map((row) => (
          <li key={row.key}>
            <button type="button" aria-expanded={open === row.key} onClick={() => setOpen(open === row.key ? null : row.key)}
              className="grid min-h-11 w-full gap-1.5 rounded-md py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="flex items-baseline justify-between gap-3 text-sm">
                <span data-slot="channel" className="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">{row.name}</span>
                <span className="money shrink-0 font-semibold text-foreground">{formatMoney(row.net)}</span>
              </span>
              <span aria-hidden className="block h-2 rounded-full bg-muted">
                <span className="block h-2 rounded-full bg-primary" style={{ width: `${Math.max(0, (row.net / most) * 100)}%` }} />
              </span>
            </button>
            {open === row.key ? <>
              <dl className="grid grid-cols-3 gap-x-3 gap-y-2 pb-1 text-xs">
                {figures.map((column) => (
                  <div key={column.key} className="min-w-0">
                    <dt className="text-muted-foreground">{column.label}</dt>
                    <dd className="wrap-anywhere font-medium font-sans tabular-nums text-foreground">
                      <Cell row={row} col={column.key} onAddSpend={onAddSpend} eligible={eligible} />
                    </dd>
                  </div>
                ))}
              </dl>
              <button type="button" onClick={() => onOpen(row)} className="inline-flex min-h-11 items-center gap-1 rounded text-sm font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {drillHint(row)}<ChevronRight aria-hidden className="size-4" />
              </button>
            </> : null}
          </li>
        ))}
        {p.cash && b.pinned.length ? (
          <li className="flex min-h-11 items-center justify-between gap-3 text-sm text-muted-foreground">
            <span className="min-w-0">Not from a link</span>
            <span className="money shrink-0 font-semibold">{formatMoney(net("business") - net("tracked"))}</span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

export function DashboardBreakdown({
  p,
  b,
  sort,
  onSort,
  onView,
  onPath,
  onOpen,
  onAddSpend,
  barsAbove = false,
}: {
  p: Prepared;
  b: Breakdown;
  /** The channels stand in ChannelBars already: their cards are left out here. */
  barsAbove?: boolean;
  sort: Sort;
  onSort: (sort: Sort) => void;
  onView: (view: BreakdownView) => void;
  onPath: (path: DrillStep[]) => void;
  onOpen: (row: BreakdownRow) => void;
  onAddSpend: (campaignIds: string[]) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focus = useRef<"heading" | string | null>(null);
  const pathKey = b.path.map((step) => `${step.level}:${step.id}`).join("/");
  useLayoutEffect(() => {
    if (focus.current === null) return;
    const restore = focus.current === "heading" ? null : Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("[data-drill-row]") ?? []).find((button) => button.dataset.drillRow === focus.current && button.getClientRects().length);
    (restore ?? heading.current)?.focus();
    focus.current = null;
  }, [pathKey]);

  function openRow(row: BreakdownRow) {
    if (row.drill.level !== "sales") focus.current = "heading";
    onOpen(row);
  }
  function backTo(path: DrillStep[]) {
    const returning = b.path[path.length];
    focus.current = returning ? `${returning.level}:${returning.id}` : "heading";
    onPath(path);
  }

  const eligible = p.report.campaigns.filter((campaign) => campaign.status === "active").map((campaign) => campaign.id);
  const cols = columns(b, p.cash);
  const sortable = cols.filter((column) => column.key !== "roas" || b.canSortRoas);
  const empty = !b.rows.length && !b.pinned.length;
  const toggleSort = (key: SortKey) => onSort(sort.key === key ? { key, dir: sort.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" ? "asc" : "desc" });

  const th = (col: Column) => {
    const active = sort.key === col.key;
    const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th
        key={col.key}
        scope="col"
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
        className={cn("py-3 font-semibold", col.key === "name" ? cn("sticky left-0 z-10 min-w-52 px-4 text-left", TINT) : "px-2.5 text-right")}
      >
        {col.key === "roas" && !b.canSortRoas ? col.label : <button type="button" onClick={() => toggleSort(col.key)} className={cn("inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 items-center gap-1 rounded uppercase tracking-[0.1em] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", active && "text-foreground")}>
          {col.label}
          <Icon aria-hidden className={cn("size-3.5", !active && "opacity-50")} />
        </button>}
      </th>
    );
  };

  const tr = (row: BreakdownRow) => (
    <tr key={row.key} className={cn("group/row border-b border-border transition-colors", HOVER_TINT)}>
      {cols.map((col) =>
        col.key === "name" ? (
          <td key={col.key} className={cn("sticky left-0 z-10 bg-card px-4 py-3 align-top transition-colors", GROUP_HOVER_TINT)}>
            <NameButton row={row} onOpen={openRow} />
          </td>
        ) : (
          <td key={col.key} className="whitespace-nowrap px-2.5 py-3 text-right align-top font-sans tabular-nums">
            <Cell row={row} col={col.key} onAddSpend={onAddSpend} eligible={eligible} />
          </td>
        ),
      )}
    </tr>
  );

  const footRow = (row: TotalRow) => (
    <tr key={row.key} className={cn("border-b border-border last:border-b-0", TINT)}>
      {cols.map((col) =>
        col.key === "name" ? (
          <th key={col.key} scope="row" className={cn("sticky left-0 z-10 px-4 py-3 text-left text-sm font-semibold text-foreground", TINT)}>
            {row.name}
            {row.note ? <span className="block text-xs font-normal text-muted-foreground">{row.note}</span> : null}
          </th>
        ) : (
          <td key={col.key} className="whitespace-nowrap px-2.5 py-3 text-right font-semibold font-sans tabular-nums">
            {col.key === "roas" && !row.roas ? null : <Cell row={row} col={col.key} />}
          </td>
        ),
      )}
    </tr>
  );

  const rankedBy = cols.find((column) => column.key === sort.key && sort.key !== "name" && sort.key !== "net");
  const metricCols = cols.filter((c) => c.key !== "name" && c.key !== "net" && c.key !== rankedBy?.key);
  const card = (row: BreakdownRow) => (
    <li key={row.key} className="relative bg-card transition-colors active:bg-muted/40">
      <div className="grid gap-3 px-4 py-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <NameButton row={row} onOpen={openRow} card />
          </div>
          <div className="shrink-0 text-right">
            <p className="text-base font-semibold font-sans tabular-nums text-foreground">{formatMoney(row.net)}</p>
            <p className="text-xs text-muted-foreground">Net</p>
            {rankedBy ? <div className="mt-1 text-xs">{rankedBy.label} <Cell row={row} col={rankedBy.key} onAddSpend={onAddSpend} eligible={eligible} /></div> : null}
          </div>
          <ChevronRight aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
        </div>
        {/* Four metrics per row once a card is wide enough (390px phones and up), so a full row of
            source metrics fits in two lines; ROAS keeps two columns for its spend caption. */}
        <dl className="grid grid-cols-3 gap-x-3 gap-y-2 text-xs @[22rem]:grid-cols-4">
          {metricCols.map((col) => (
            <div key={col.key} className={cn("min-w-0", col.key === "roas" && "col-span-3 @[22rem]:col-span-2")}>
              <dt className="text-muted-foreground">{col.label}</dt>
              <dd className="wrap-anywhere font-medium font-sans tabular-nums text-foreground">
                <Cell row={row} col={col.key} onAddSpend={onAddSpend} eligible={eligible} />
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </li>
  );

  const inBars = barsAbove && b.view === "source" && !b.path.length && b.rows.length > 0;
  const crumbs = b.path.length ? (
    <nav aria-label="Drill-down" className="flex flex-wrap items-center gap-1 border-b border-border bg-muted/20 px-4 py-2 text-sm">
      <button type="button" onClick={() => backTo([])} className="rounded px-1 font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11">
        All {b.view === "source" ? "sources" : b.view === "link" ? "links" : "campaigns"}
      </button>
      {b.path.map((step, i) => (
        <span key={`${step.level}:${step.id}`} className="inline-flex items-center gap-1">
          <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />
          {i === b.path.length - 1 ? (
            <span aria-current="page" className="px-1 font-semibold text-foreground">
              {stepName(p, step)}
            </span>
          ) : (
            <button type="button" onClick={() => backTo(b.path.slice(0, i + 1))} className="rounded px-1 font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11">
              {stepName(p, step)}
            </button>
          )}
        </span>
      ))}
    </nav>
  ) : null;

  const sortLabel = sort.key === "name" ? (sort.dir === "asc" ? "A to Z" : "Z to A") : sort.dir === "asc" ? "Low to high" : "High to low";
  let body: ReactNode;
  if (empty) {
    body = <p className="px-4 py-10 text-center text-sm text-muted-foreground">Nothing in these dates for this filter.</p>;
  } else {
    body = (
      <>
        <div className={TABLE}>
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className={cn("admin-eyebrow border-b border-border", TINT)}>
              <tr>{cols.map(th)}</tr>
            </thead>
            <tbody>
              {b.rows.map(tr)}
              {b.pinned.length ? <Divider view={b.view} noRate={p.cash || !p.allProperties} colSpan={cols.length} /> : null}
              {b.pinned.map(tr)}
            </tbody>
            <tfoot className="border-t-2 border-border">{b.totals.map(footRow)}</tfoot>
          </table>
        </div>
        <div className={CARDS}>
          {inBars ? <p className="px-4 py-2.5 text-sm text-muted-foreground">Channels are in the bars above.</p> : <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
            <label htmlFor="breakdown-sort" className="whitespace-nowrap text-xs font-medium text-muted-foreground">
              Sort by
            </label>
            <SelectField
              id="breakdown-sort"
              value={sort.key}
              onValueChange={chosen => onSort({ key: chosen as SortKey, dir: chosen === "name" ? "asc" : "desc" })}
              className="w-auto font-semibold"
              options={sortable.map(col => ({ value: col.key, label: col.key === "name" ? "Name" : col.label }))}
            />
            <button
              type="button"
              onClick={() => onSort({ ...sort, dir: sort.dir === "asc" ? "desc" : "asc" })}
              className="inline-flex h-10 pointer-coarse:min-h-11 items-center gap-2 rounded-lg px-2.5 text-xs font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {sort.dir === "asc" ? <ArrowUp aria-hidden className="size-4" /> : <ArrowDown aria-hidden className="size-4" />}
              {sortLabel}
            </button>
          </div>}
          <ul className="grid gap-px bg-border md:grid-cols-2">
            {inBars ? null : b.rows.map(card)}
            {!inBars && b.rows.length % 2 ? <li aria-hidden className="hidden bg-card md:block" /> : null}
            {b.pinned.length ? <Divider view={b.view} noRate={p.cash || !p.allProperties} /> : null}
            {b.pinned.map(card)}
            {b.pinned.length % 2 ? <li aria-hidden className="hidden bg-card md:block" /> : null}
          </ul>
          <dl className="grid gap-2 border-t-2 border-border bg-muted/30 px-4 py-3 text-sm md:grid-cols-2 md:gap-x-8">
            {b.totals.map((row) => (
              <div key={row.key} className="flex items-baseline justify-between gap-3">
                <dt className="font-semibold text-foreground">{row.name}</dt>
                <dd className="text-right font-sans tabular-nums">
                  <span className="font-semibold text-foreground">{formatMoney(row.net)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {num(row.paid)} {p.cash ? "first paid" : "paid"}
                    {row.couponOnlySettlements ? ` + ${num(row.couponOnlySettlements)} coupon-only` : ""}
                    {row.paidOther ? ` + ${num(row.paidOther)} orders` : ""}
                    {row.sessions !== null && b.showSessions ? ` · ${num(row.sessions)} sessions · ${formatPercent(row.conv)}` : ""}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </>
    );
  }

  return (
    <Card role="region" id="breakdown" aria-labelledby="marketing-breakdown" className="@container min-w-0 max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-sm:shadow-none">
      <div className="grid gap-3 border-b border-border px-4 pt-3">
        <div className="min-w-0">
          <h2 ref={heading} id="marketing-breakdown" tabIndex={-1} className="text-base font-semibold text-foreground">
            Breakdown{b.path.length ? ` · ${{ source: "Campaigns", campaign: "Links", told: "Answers" }[b.path[b.path.length - 1].level]} for ${stepName(p, b.path[b.path.length - 1])}` : ""}
          </h2>
        </div>
        <SegmentedTabs tabs={VIEWS} value={b.view} onValueChange={onView} label="Breakdown by" id="breakdown" className="-mb-px shadow-none" />
      </div>
      {crumbs}
      <div ref={panel} {...tabPanelProps("breakdown", b.view)}>{body}</div>
      <p className="border-t border-border px-4 py-2.5 text-xs leading-5 text-muted-foreground">
        {NOTES[b.view]}
        {p.cash && b.view !== "coupon" ? " Finance hides sessions and conversion." : ""}
      </p>
    </Card>
  );
}
