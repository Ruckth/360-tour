import type { Href } from "@/platform/href";
import { Card } from "@/components/ui/card";

import type { Id } from "convex/_generated/dataModel";
import type { ReportBasis, ReportData, SpendDraft } from "convex/shared/marketingReport";
import { BarChart3, CalendarRange, Check, ChevronDown, Download, Link2, Megaphone, RotateCw, SlidersHorizontal } from "lucide-react";
import { Fragment, useId, useMemo, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { MoreMenu } from "@/components/ui/more-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { InfoTip } from "@/components/ui/info-tip";
import { useIsMobile } from "@/hooks/use-mobile";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { EmptyState, pluralize } from "../../admin-bulk";
import { healthNotes, notReadyNote } from "../../report-health";
import { useMarketingAccess } from "../MarketingAccess";
import { Callout, FirstRunEmpty } from "../MarketingBits";
import { formatDateRange } from "@/shared/format";
import { staffDateTime } from "@/shared/format/dates";
import { SpendDialog } from "../SpendDialog";
import { ChannelBars, DashboardBreakdown } from "./DashboardBreakdown";
import { DashboardChart } from "./DashboardChart";
import { DashboardNotes, type DashboardNote } from "./DashboardNotes";
import { DefinitionsSheet, ExportDialog, SalesSheet, type SalesSheetTarget } from "./DashboardSheets";
import { DashboardTiles, type ComparedWith } from "./DashboardTiles";
import { MoneyByMethod } from "./MoneyByMethod";
import { comparisonWindow, headlineChanges, reportThrough } from "./period-change";
import { rememberRange, rememberedRange } from "./remembered-range";
import { SPIN_CLASSES } from "@/components/ui/spinner";
import {
  CHART_COLOR_VARS,
  DEFAULT_SORT,
  PRESETS,
  buildBreakdown,
  businessTotals,
  customRangeProblem,
  prepareReport,
  presetRange,
  stepName,
  type BreakdownRow,
  type BreakdownView,
  type DrillStep,
  type Prepared,
  type PresetId,
  type RangeChoice,
  type Sort,
  type Touch,
} from "./report-model";

// The marketing dashboard on one getReport read. Prop-driven: DashboardScreen wires it to Convex,
// the unit tests and the browser fixture render it with fixture data.

/**
 * With `breakdown` set the breakdown's tab, drill `path`, `sort` and open `link` live in the request
 * (the address bar); without it the view keeps them itself.
 */
export type ReportRequest = { range: RangeChoice; basis: ReportBasis; property?: string; touch?: Touch; breakdown?: BreakdownView; path?: DrillStep[]; sort?: Sort; link?: string };
export type ReportState =
  | { status: "loading" }
  | { status: "error"; message: string }
  /** `refreshError`: the last re-read of these dates failed, so the figures are the earlier ones. */
  | { status: "ready"; report: ReportData; refreshing?: boolean; refreshError?: string };

export type DashboardViewProps = {
  request: ReportRequest;
  onRequestChange: (request: ReportRequest) => void;
  state: ReportState;
  onRetry: () => void;
  /** Today in Asia/Bangkok (YYYY-MM-DD). */
  today: string;
  campaignsHref: Href;
  linksHref: Href;
  orderHref: (orderId: string) => Href;
  onOpenStay: (bookingId: string) => void;
  onSaveSpend: (draft: SpendDraft & { id?: Id<"marketingSpend"> }) => Promise<void>;
  /** Fixed clock for the spend dialog in tests. */
  now?: number;
  /** The same number of days just before, for each figure's change; undefined while it loads or if it failed. */
  previous?: ReportData;
  /** Nights and money by "Booked through", under the figures and for the same dates and property. */
  bookedThrough?: (scope: { from: string; to: string; property: string | null }) => ReactNode;
  /** Finance, all properties: what was given away in the dates. `asOf` changes when the figures are read again. */
  givenAway?: (scope: { from: string; to: string; asOf: number }) => ReactNode;
};

export const DEFAULT_REQUEST = (today: string): ReportRequest => ({ range: { preset: "last30", ...presetRange("last30", today) }, basis: "cohort" });

/** The first request on this device: the range it last chose, else the default. */
export const initialRequest = (today: string): ReportRequest => {
  const range = rememberedRange(today);
  return range ? { ...DEFAULT_REQUEST(today), range } : DEFAULT_REQUEST(today);
};

function RangePicker({ range, today, onChange, accounts, onAccounts, triggerRef }: {
  range: RangeChoice; today: string; onChange: (range: RangeChoice) => void; triggerRef: Ref<HTMLButtonElement>;
  /** Last month on cash dates, as the accounts are kept: whether it is chosen, and choosing it. */
  accounts: boolean; onAccounts: (range: RangeChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  const [problem, setProblem] = useState<string | null>(null);
  const label = range.preset === "custom" ? formatDateRange(range.from, range.to) : PRESETS.find((x) => x.id === range.preset)!.label;
  function apply(event: FormEvent) {
    event.preventDefault();
    const issue = customRangeProblem(from, to, today);
    setProblem(issue);
    if (issue) return;
    onChange({ preset: "custom", from, to });
    setOpen(false);
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setFrom(range.from);
          setTo(range.to);
          setProblem(null);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button ref={triggerRef} type="button" variant="outline" className="h-10 w-full min-w-0 justify-start gap-2 px-3 shadow-sm sm:h-10 pointer-coarse:h-12 sm:w-auto" aria-label={`Dates: ${label}, ${formatDateRange(range.from, range.to)}`}>
          <CalendarRange aria-hidden className="size-4 text-muted-foreground" />
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden className="ml-auto size-4 opacity-75" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))] p-1">
        <ul aria-label="Date range presets" className="grid">
          {PRESETS.map((preset) => {
            const r = presetRange(preset.id, today);
            const selected = range.preset === preset.id && !(accounts && preset.id === "lastmonth");
            const row = (
              <li key={preset.id}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    onChange({ preset: preset.id as PresetId, ...r });
                    setOpen(false);
                  }}
                  className="flex min-h-10 pointer-coarse:min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-foreground transition hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex size-4 items-center justify-center">{selected ? <Check aria-hidden className="size-4" /> : null}</span>
                  <span className={cn("flex-1", selected && "font-semibold")}>{preset.label}</span>
                  <span className="text-xs text-muted-foreground">{formatDateRange(r.from, r.to)}</span>
                </button>
              </li>
            );
            if (preset.id !== "lastmonth") return row;
            return (
              <Fragment key={preset.id}>
                {row}
                <li>
                  <button
                    type="button"
                    aria-pressed={accounts}
                    onClick={() => {
                      onAccounts({ preset: "lastmonth", ...r });
                      setOpen(false);
                    }}
                    className="flex min-h-10 pointer-coarse:min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-foreground transition hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex size-4 items-center justify-center">{accounts ? <Check aria-hidden className="size-4" /> : null}</span>
                    <span className={cn("flex-1", accounts && "font-semibold")}>Last month (accounts)</span>
                    <span className="text-xs text-muted-foreground">Cash dates</span>
                  </button>
                </li>
              </Fragment>
            );
          })}
        </ul>
        <form noValidate onSubmit={apply} className="mt-1 grid gap-2 border-t border-border p-2">
          <p className="text-xs font-semibold text-muted-foreground">Custom range</p>
          <div className="grid grid-cols-2 gap-2">
            <div className="grid min-w-0 gap-1">
              <label htmlFor="range-from" className="text-xs text-muted-foreground">
                From
              </label>
              <DatePicker id="range-from" value={from} onValueChange={setFrom} max={today} aria-label="From" className="w-full" />
            </div>
            <div className="grid min-w-0 gap-1">
              <label htmlFor="range-to" className="text-xs text-muted-foreground">
                To
              </label>
              <DatePicker id="range-to" value={to} onValueChange={setTo} max={today} aria-label="To" className="w-full" />
            </div>
          </div>
          {problem ? (
            <p role="alert" className="text-xs font-medium text-destructive">
              {problem}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">Up to 92 days at a time.</p>
          <Button type="submit" size="sm">
            Apply range
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** Rarely changed choices about how sales are credited, with what each one means. */
function ViewOptions({ touch, onTouch }: { touch: Touch; onTouch: (touch: Touch) => void }) {
  const id = useId();
  const label = touch === "first" ? "First touch" : "Last touch";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-10 pointer-coarse:h-12">
          <SlidersHorizontal aria-hidden className="size-4" />
          Attribution · {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="grid w-[min(22rem,calc(100vw-2rem))] gap-3 p-3">
        <div className="grid gap-2">
          <span id={id} className="text-sm font-medium text-foreground">
            Attribution
          </span>
          <ToggleGroup variant="segmented" tone="subtle" value={touch} onValueChange={onTouch} aria-labelledby={id} className="w-full">
            <ToggleGroupItem value="last" className="flex-1 py-1.5">
              Last touch
            </ToggleGroupItem>
            <ToggleGroupItem value="first" className="flex-1 py-1.5">
              First touch
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        {/* The attribution rule stands here and nowhere else (350). */}
        <p className="text-xs leading-5 text-muted-foreground">
          {touch === "first" ? "Credit: first link the guest opened." : "Credit: last link opened ≤ 30 days before booking."}
          {" "}Both split the same sales, so never add them together.
        </p>
      </PopoverContent>
    </Popover>
  );
}

function LoadingBody() {
  return (
    <div role="status" className="grid gap-4">
      <span className="sr-only">Loading marketing results</span>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
        <Skeleton className="col-span-2 h-52 rounded-xl md:h-auto" />
        <div className="col-span-2 grid grid-cols-1 max-sm:divide-y max-sm:divide-border max-sm:rounded-xl max-sm:border max-sm:border-border max-sm:bg-card max-sm:px-4 sm:grid-cols-2 sm:gap-4 md:col-span-3 lg:grid-cols-3 sm:[&>*:last-child]:col-span-2">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="max-sm:py-3">
              <Skeleton className="h-[72px] rounded-lg sm:h-[132px] sm:rounded-xl" />
            </div>
          ))}
        </div>
      </div>
      <Card>
        <div className="border-b border-border px-4 py-3">
          <Skeleton className="h-4 w-40" />
        </div>
        <div className="flex h-60 items-end gap-2 px-6 pb-6 pt-8">
          {[40, 62, 35, 70, 55, 80, 48, 66, 90, 58, 72, 44].map((h, i) => (
            <div key={i} aria-hidden className="flex-1 animate-pulse rounded-t-[4px] bg-muted" style={{ height: `${h}%` }} />
          ))}
        </div>
      </Card>
    </div>
  );
}

export function DashboardView({
  request,
  onRequestChange,
  state,
  onRetry,
  today,
  campaignsHref,
  linksHref,
  orderHref,
  onOpenStay,
  onSaveSpend,
  now,
  previous,
  bookedThrough,
  givenAway,
}: DashboardViewProps) {
  const [localProperty, setLocalProperty] = useState("all");
  const [localTouch, setLocalTouch] = useState<Touch>("last");
  /** The figures on screen are still the dates before: `request` is what is loading. Everything beside the toolbar says and does what the figures are for. */
  const older = state.status === "ready" && !!state.refreshing && (state.report.from !== request.range.from || state.report.to !== request.range.to || state.report.basis !== request.basis);
  const shown = older ? state.report : { from: request.range.from, to: request.range.to, basis: request.basis };
  const { property = localProperty, touch = localTouch } = request;
  const setProperty = (next: string) => request.property === undefined ? setLocalProperty(next) : onRequestChange({ ...request, property: next });
  const setTouch = (next: Touch) => request.touch === undefined ? setLocalTouch(next) : onRequestChange({ ...request, touch: next });
  // The breakdown's tab, drill, sort and open link: from the request when it carries them, else kept here.
  type Scope = { view: BreakdownView; path: DrillStep[]; sort: Sort; link?: string };
  const [localScope, setLocalScope] = useState<Scope>({ view: "source", path: [], sort: DEFAULT_SORT });
  const urlScope = request.breakdown !== undefined;
  const scope: Scope = urlScope ? { view: request.breakdown!, path: request.path ?? [], sort: request.sort ?? DEFAULT_SORT, link: request.link } : localScope;
  const { view, path, sort } = scope;
  const changeScope = (next: Partial<Scope>) => {
    const merged = { ...scope, ...next };
    if (urlScope) onRequestChange({ ...request, breakdown: merged.view, path: merged.path, sort: merged.sort, link: merged.link });
    else setLocalScope(merged);
  };
  const [drillNotice, setDrillNotice] = useState("");
  const [sheet, setSheet] = useState<(SalesSheetTarget & { snapshot: Prepared }) | null>(null);
  const [definitions, setDefinitions] = useState(false);
  const definitionsTrigger = useRef<HTMLButtonElement>(null);
  const isPhone = useIsMobile(640);
  const rangeTrigger = useRef<HTMLButtonElement>(null);
  const [exporting, setExporting] = useState(false);
  const [spendFor, setSpendFor] = useState<string[] | null>(null);

  const { capabilities } = useMarketingAccess();
  const report = state.status === "ready" ? state.report : null;
  // A property that isn't in this read (it was removed) falls back to All properties.
  const propertyFilter = report?.properties.some((x) => x.id === property) ? property : "all";
  const p = useMemo(() => (report?.health.ready ? prepareReport(report, { property: propertyFilter, touch }) : null), [report, propertyFilter, touch]);
  const totals = useMemo(() => (p ? businessTotals(p) : null), [p]);
  // Each figure against the same number of days just before (headline figures only: a second full read).
  // A range reaching today compares both periods through yesterday, so no part day meets a whole one.
  const compared = useMemo(() => (report ? comparisonWindow(report.from, report.to, today) : null), [report, today]);
  const prior = previous && report && compared && previous.basis === report.basis && previous.from === compared.previous.from && previous.to === compared.previous.to ? previous : undefined;
  const comparable = !!prior && !!report && !report.truncated && !prior.truncated && prior.health.ready;
  const changes = useMemo(() => {
    if (!comparable || !report || !compared || !prior || !p || !totals) return undefined;
    const filters = { property: propertyFilter, touch };
    const now = compared.throughYesterday ? businessTotals(prepareReport(reportThrough(report, compared.latest.to), filters)) : totals;
    return headlineChanges(now, businessTotals(prepareReport(prior, filters)), p.cash);
  }, [comparable, report, compared, prior, p, totals, propertyFilter, touch]);
  const comparedWith: ComparedWith | undefined = !report ? undefined
    : !compared ? { state: "today" }
      : prior ? (comparable ? { state: "shown", ...compared } : { state: "incomplete" })
        : undefined;
  const breakdown = useMemo(() => (p ? buildBreakdown(p, view, path, sort) : null), [p, view, path, sort]);
  const OUTSIDE = "The selected drill is outside this report scope. Showing the nearest available level.";
  // A drill the read can't show falls back to the nearest level. Kept here, the path is trimmed; from
  // the address it stays as asked, so changing the dates back shows it again.
  const trimmed = !!breakdown && breakdown.path.length !== path.length;
  if (trimmed && !urlScope) {
    setLocalScope((current) => ({ ...current, path: breakdown.path }));
    setDrillNotice(OUTSIDE);
  }
  if (breakdown && !urlScope && sort.key !== breakdown.sort.key) setLocalScope((current) => ({ ...current, sort: breakdown.sort }));
  // ?link= opens that link's sales, as a click on its row would.
  const linkRow = urlScope && view === "link" && scope.link && breakdown ? breakdown.rows.find((row) => row.key === `link:${scope.link}`) ?? null : null;
  const linkSheet = linkRow && p ? { snapshot: p, title: linkRow.name, sub: linkRow.sub, lines: linkRow.lines, campaignId: linkRow.lines[0]?.touch?.campaignId } : null;
  const shownSheet = sheet ?? linkSheet;
  const notice = drillNotice || (trimmed && urlScope ? OUTSIDE : urlScope && view === "link" && scope.link && breakdown && !linkRow ? "That link has no results in these dates." : "");
  const propertyName = report?.properties.find((x) => x.id === propertyFilter)?.name ?? "All properties";
  const pathLabel = p ? (breakdown?.path ?? []).map((step) => stepName(p, step)).join(" › ") : "";

  // Marketing set-up and business activity are separate questions. Activity is read from the whole
  // answer, not the property filter: any sale (refund-only, coupon-only and zero-net ones too), money
  // event, visit or spend. A cut-short read is unknown, never empty.
  const noSetup = !!report && report.campaigns.length === 0 && report.links.length === 0;
  const activity = !!report && (report.sales.length > 0 || report.events.length > 0 || report.sessions.some((row) => row.count > 0) || report.spend.length > 0);
  const emptyWithoutSetup = !!p && noSetup && !activity && !report?.truncated;
  // Spend with no sales yet is a result too (ROAS 0×), not an empty range.
  const emptyRange = !!p && !emptyWithoutSetup && p.lines.length === 0 && p.sessions.tracked === 0 && p.spend.size === 0;
  const spendCampaigns = (spendFor ?? [])
    .map((id) => report?.campaigns.find((c) => c.id === id))
    .filter((c): c is ReportData["campaigns"][number] => !!c && c.status === "active")
    .map((c) => ({ id: c.id, name: c.name }));

  function openRow(row: BreakdownRow) {
    if (row.drill.level === "sales") {
      const campaignId = row.lines[0]?.touch?.campaignId;
      if (!p) return;
      setSheet({ snapshot: p, title: row.name, sub: row.sub, lines: row.lines, campaignId: row.key.startsWith("link:") ? campaignId : undefined });
      if (scope.link) changeScope({ link: undefined });
    } else {
      changeScope({ path: [...(breakdown?.path ?? path), row.drill], link: undefined });
    }
  }

  /** From the bars on a phone, whatever the breakdown below shows now: it opens there, and the page goes to it. */
  function openFromBars(row: BreakdownRow) {
    if (row.drill.level === "sales") return openRow(row);
    changeScope({ view: "source", path: [row.drill], link: undefined });
    document.getElementById("marketing-breakdown")?.focus();
  }

  function addSpend(campaignIds: string[]) {
    if (campaignIds.some((id) => report?.campaigns.some((c) => c.id === id && c.status === "active"))) setSpendFor(campaignIds);
  }

  const busy = state.status === "loading" || (state.status === "ready" && !!state.refreshing);
  // Every range change is remembered on this device, so the dashboard opens on it next time.
  const changeRange = (range: RangeChoice) => {
    rememberRange(range);
    onRequestChange({ ...request, range });
  };
  const toolbar = (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
      <div className="min-w-0">
        <RangePicker range={request.range} today={today} onChange={changeRange} triggerRef={rangeTrigger}
          accounts={request.basis === "cash" && request.range.preset === "lastmonth"}
          onAccounts={(range) => {
            rememberRange(range);
            onRequestChange({ ...request, range, basis: "cash" });
          }} />
      </div>
      <div className="min-w-0">
        <Select value={propertyFilter} onValueChange={setProperty} disabled={!report}>
          <SelectTrigger aria-label="Property" className="h-10 w-full border-border shadow-none sm:h-10 pointer-coarse:h-12 sm:w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All properties</SelectItem>
            {(report?.properties ?? []).map((x) => (
              <SelectItem key={x.id} value={x.id}>
                {x.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="min-w-0 max-sm:col-span-2 max-sm:col-start-1 max-sm:row-start-2 max-sm:mr-14">
        <ToggleGroup variant="segmented" tone="subtle" value={request.basis} onValueChange={(basis) => onRequestChange({ ...request, basis })} aria-label="View" className="w-full">
          <ToggleGroupItem value="cohort" className="flex-1 py-1 sm:flex-none">
            <span>Marketing<small className="block font-normal">Sale dates</small></span>
          </ToggleGroupItem>
          <ToggleGroupItem value="cash" className="flex-1 py-1 sm:flex-none">
            <span>Finance<small className="block font-normal">Cash dates</small></span>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="flex justify-end gap-2 max-sm:col-start-2 max-sm:row-start-2 max-sm:justify-self-end sm:ml-auto">
        {/* The phone menu keeps secondary report actions out of the filter controls. */}
        <Button type="button" variant="outline" size="sm" className="h-10 flex-1 max-sm:hidden sm:h-10 pointer-coarse:h-12 sm:flex-none" disabled={!p || emptyWithoutSetup || older} onClick={() => setExporting(true)}>
          <Download aria-hidden className="size-4" />
          Export CSV
        </Button>
        <MoreMenu
          label="More dashboard actions"
          className="size-10 pointer-coarse:size-12 border border-border sm:hidden"
          items={[
            { label: busy ? "Updating…" : "Refresh", disabled: busy, onSelect: onRetry },
            { label: "Export CSV", disabled: !p || emptyWithoutSetup || older, onSelect: () => setExporting(true) },
          ]}
        />
      </div>
    </div>
  );

  const viewName = (basis: ReportBasis) => (basis === "cash" ? "Finance" : "Marketing");
  const loadingOther = shown.from !== request.range.from || shown.to !== request.range.to
    ? `Loading ${formatDateRange(request.range.from, request.range.to)}. These figures are for ${formatDateRange(shown.from, shown.to)}.`
    : `Loading the ${viewName(request.basis)} view. These figures are the ${viewName(shown.basis)} view.`;
  const context = report ? (
    <div className="grid gap-1 text-xs leading-5 text-muted-foreground">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span role="status" className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <span aria-hidden className={cn("size-1.5 rounded-full", busy ? "motion-safe:animate-pulse bg-amber-500" : "bg-emerald-500")} />
          {older ? loadingOther : busy ? `Updating… · showing figures from ${staffDateTime(report.asOf)}` : `Updated ${staffDateTime(report.asOf)}`}
        </span>
        {/* The day a sale counts on here, since Profitability and Staff pay can put it in another month. */}
        <span>{report.basis === "cash" ? "Money by day paid" : "Stays by day booked, other sales by day paid"}</span>
        {report.health.checkedAt !== undefined ? <span title="Compared with the receipts, stays and visits of the last 35 days">Checked {staffDateTime(report.health.checkedAt)}</span> : null}
        {propertyFilter !== "all" ? (
          <>
            <span>{propertyName}</span>
          </>
        ) : null}
        <button type="button" onClick={onRetry} disabled={busy} className="inline-flex items-center gap-1 rounded font-semibold text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-sm:hidden pointer-coarse:min-h-11">
          <RotateCw aria-hidden className={cn("size-3.5", busy && SPIN_CLASSES)} />
          {busy ? "Updating" : "Refresh"}
        </button>
      </p>

    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      {state.status === "loading" && <p role="status" className="text-xs text-muted-foreground">Updating…</p>}
    </div>
  );

  let body;
  if (state.status === "loading") body = <LoadingBody />;
  else if (state.status === "error")
    body = (
      <Card className="p-4 sm:p-6">
        <Callout
          tone="danger"
          role="alert"
          title="Couldn’t load marketing results"
          action={
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              <RotateCw aria-hidden className="size-4" />
              Try again
            </Button>
          }
        >
          {state.message} Bookings and payments aren’t affected; only this report failed to load.
        </Callout>
      </Card>
    );
  else if (report && !p)
    body = (
      <Card>
        <EmptyState action={<Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={busy}>Check again</Button>}><strong className="font-medium text-foreground">{notReadyNote().title}.</strong> {notReadyNote().text}</EmptyState>
      </Card>
    );
  else if (emptyWithoutSetup)
    body = (
      <Card>
        <FirstRunEmpty
          icon={BarChart3}
          title="No marketing activity in the selected dates"
          description={capabilities.draft ? "No campaigns or links are configured. Create a campaign and a link or QR code to measure future bookings." : "No campaigns or links are configured. Ask a manager to set them up to measure future bookings."}
        >
          <Button type="button" variant="outline" size="sm" onClick={() => rangeTrigger.current?.click()}>Choose different dates</Button>
          {capabilities.draft && <div className="flex flex-wrap justify-center gap-2">
            <ButtonLink href={campaignsHref} size="sm">
              <Megaphone aria-hidden className="size-4" />
              Create a campaign
            </ButtonLink>
            <ButtonLink href={linksHref} size="sm" variant="outline">
              <Link2 aria-hidden className="size-4" />
              Make a link
            </ButtonLink>
          </div>}
        </FirstRunEmpty>
      </Card>
    );
  else if (emptyRange && report?.truncated)
    body = (
      <Card>
        <EmptyState>Nothing was counted before this read reached its limit, so these dates may still have sales. Choose fewer days to see the figures.</EmptyState>
      </Card>
    );
  else if (emptyRange)
    body = (
      <Card>
        <EmptyState
          action={
            request.range.preset !== "last90" ? (
              <Button type="button" variant="outline" size="sm" onClick={() => changeRange({ preset: "last90", ...presetRange("last90", today) })}>
                Show the last 90 days
              </Button>
            ) : <Button type="button" variant="outline" size="sm" onClick={() => rangeTrigger.current?.click()}>Choose different dates</Button>
          }
        >
          {report?.basis === "cash"
            ? `No payments or refunds${propertyFilter !== "all" ? ` for ${propertyName}` : ""} in these dates.`
            : propertyFilter !== "all"
              ? `No sales for ${propertyName} in these dates.`
              : "No sales or tracked visits in these dates."}
        </EmptyState>
      </Card>
    );
  else if (p && totals && breakdown)
    body = (
      <>
        <DashboardTiles p={p} totals={totals} changes={changes} comparedWith={comparedWith} onAddSpend={addSpend} definitionsAction={<Button ref={definitionsTrigger} type="button" variant="outline" size="sm" onClick={() => setDefinitions(true)}>Metric definitions</Button>} campaignsHref={campaignsHref}
          afterTotal={isPhone ? <><ChannelBars p={p} onAddSpend={addSpend} onOpen={openFromBars} /><DashboardChart p={p} /></> : null} />
        {p.cash ? <MoneyByMethod report={p.report} everywhere={propertyFilter === "all"} /> : null}
        {p.cash && propertyFilter === "all" ? givenAway?.({ from: shown.from, to: shown.to, asOf: p.report.asOf }) : null}
        {isPhone ? null : <DashboardChart p={p} />}
        <DashboardBreakdown
          p={p}
          b={breakdown}
          sort={breakdown.sort}
          onSort={(next) => changeScope({ sort: next })}
          onView={(next) => {
            changeScope({ view: next, path: [], link: undefined });
            setDrillNotice("");
          }}
          onPath={(next) => { changeScope({ path: next }); setDrillNotice(""); }}
          onOpen={openRow}
          onAddSpend={addSpend}
          barsAbove={isPhone}
        />
      </>
    );

  const trackingSetup = noSetup && !emptyWithoutSetup ? (
    <Callout
      role="status"
      title="No campaigns or links yet"
      action={capabilities.draft ? (
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <ButtonLink href={campaignsHref} size="sm" className="flex-1 sm:flex-none">
            <Megaphone aria-hidden className="size-4" />
            Create a campaign
          </ButtonLink>
          <ButtonLink href={linksHref} size="sm" variant="outline" className="flex-1 sm:flex-none">
            <Link2 aria-hidden className="size-4" />
            Make a link
          </ButtonLink>
        </div>
      ) : undefined}
    >
      {capabilities.draft
        ? "Until then, every sale counts as not tracked. Create a campaign and a link or QR code for each place you share it."
        : "Until then, every sale counts as not tracked. Ask a manager to set up campaigns and links."}
    </Callout>
  ) : null;

  // Notes about the figures, most important first; two or more fold into one line.
  const nonThb = report?.excluded.nonThb ?? 0;
  const notes: DashboardNote[] = [
    ...(report?.truncated ? [{
      key: "truncated", title: "These figures are incomplete", warning: true,
      node: <Callout tone="warning" role="status" title="These figures are incomplete">This range has more sales than one read can cover, so some are missing. Choose fewer days to see complete figures.</Callout>,
    }] : []),
    ...(report ? healthNotes(report.health) : []).map(({ key, title, text, lines, warning }) => ({
      key, title, warning,
      node: (
        <Callout tone={warning ? "warning" : "info"} role="status" title={title}>
          {text}
          {lines ? <ul className="mt-1 grid gap-0.5 tabular-nums">{lines.map((line, index) => <li key={index}>{line}</li>)}</ul> : null}
        </Callout>
      ),
    })),
    ...(trackingSetup && shown.basis !== "cash" ? [{ key: "setup", title: "No campaigns or links yet", node: trackingSetup }] : []),
    ...(nonThb ? [{
      key: "currency", title: `${pluralize(nonThb, "sale")} in another currency left out`,
      node: <Callout role="status">{nonThb === 1 ? "1 sale" : `${nonThb} sales`} in another currency {nonThb === 1 ? "is" : "are"} left out. Figures are THB only.</Callout>,
    }] : []),
    ...(propertyFilter !== "all" ? [{
      key: "property", title: `${propertyName} only`,
      node: (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          <span>Sales for {propertyName} only.</span>
          <InfoTip label="About one property">Visits, booked rate and ROAS need All properties: visits and spend aren’t split by property.</InfoTip>
          <button type="button" className="inline-flex items-center underline pointer-coarse:min-h-11 pointer-coarse:min-w-11" onClick={() => setProperty("all")}>Show all properties</button>
        </p>
      ),
    }] : []),
    ...(report && emptyRange && !noSetup && capabilities.spend && !report.campaigns.some((campaign) => campaign.status === "active") ? [{
      key: "spend", title: "Add spend is available for active campaigns",
      node: <Callout action={<ButtonLink href={campaignsHref} size="sm" variant="outline">Review campaigns</ButtonLink>}>Add spend is available for active campaigns.</Callout>,
    }] : []),
  ];

  return (
    <div className={cn("mx-auto grid w-full min-w-0 max-w-7xl gap-4 px-4 py-4 sm:px-6", CHART_COLOR_VARS)}>
      <h2 className="text-base font-semibold">Marketing dashboard</h2>
      {toolbar}
      <section aria-label="Report scope" className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <p><strong>{formatDateRange(shown.from, shown.to)}</strong> · Bangkok · {shown.basis === "cash" ? "Payments, refunds & coupon settlements in range" : "Sales in range · cash to date"}</p>
        <ViewOptions touch={touch} onTouch={setTouch} />
        {p && !emptyRange && !emptyWithoutSetup ? <a href="#marketing-breakdown" onClick={(event) => { event.preventDefault(); document.getElementById("marketing-breakdown")?.focus(); }} className="inline-flex items-center rounded underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11">Jump to breakdown</a> : null}
        {context}
      </section>
      <p role="status" className={notice ? "text-xs text-muted-foreground" : "sr-only"}>{notice}</p>
      {state.status === "ready" && state.refreshError ? (
        <Callout
          tone="warning"
          role="alert"
          title="Couldn’t update the figures"
          action={
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
              <RotateCw aria-hidden className="size-4" />
              Try again
            </Button>
          }
        >
          {state.refreshError} These are the figures as of {staffDateTime(state.report.asOf)}.
        </Callout>
      ) : null}
      <DashboardNotes key={`${shown.from}|${shown.to}|${shown.basis}`} notes={notes} />
      <div role="region" aria-label="Report results" aria-busy={busy} className={cn("grid min-w-0 gap-4 transition-opacity", state.status === "ready" && state.refreshing && "opacity-60")}>
        {body}
        {p && !emptyWithoutSetup ? bookedThrough?.({ from: shown.from, to: shown.to, property: propertyFilter === "all" ? null : propertyFilter }) : null}
      </div>
      {shown.basis === "cash" ? trackingSetup : null}

      {shownSheet ? <SalesSheet target={shownSheet} p={shownSheet.snapshot} onClose={() => (sheet ? setSheet(null) : changeScope({ link: undefined }))} onOpenStay={onOpenStay} orderHref={orderHref} /> : null}
      {p && breakdown ? <ExportDialog open={exporting} onOpenChange={setExporting} p={p} breakdown={breakdown} pathLabel={pathLabel} propertyName={propertyName} stale={state.status === "ready" && !!state.refreshError} /> : null}
      <DefinitionsSheet open={definitions} onClose={() => setDefinitions(false)} onCloseAutoFocus={(event) => { event.preventDefault(); definitionsTrigger.current?.focus(); }} />
      <SpendDialog
        open={!!spendFor && spendCampaigns.length > 0}
        onOpenChange={(open) => !open && setSpendFor(null)}
        campaigns={spendCampaigns}
        reportScope={report ? { from: report.from, to: report.to, campaignsHref, entries: report.spend } : undefined}
        defaults={spendCampaigns[0] && report ? { campaignId: spendCampaigns[0].id, from: report.from, to: report.to } : undefined}
        onSave={async (draft) => {
          await onSaveSpend(draft);
        }}
        now={now}
      />
    </div>
  );
}
