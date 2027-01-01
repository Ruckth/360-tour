import { usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Filter } from "lucide-react";
import { useTranslations } from "use-intl";
import { Fragment, useEffect, useMemo, useState } from "react";
import { EmptyState, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout, NoticeBar, useNotice } from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { resortDateTime, resortMidnight } from "convex/shared/time";
import { isCalendarDate } from "convex/shared/dates";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { staffCalendarHref } from "@/lib/staff-links";
import Link from "@/platform/link";
import { cn } from "@/lib/utils";
import { useAddress, useRecordInAddress } from "@/platform/address-state";
import { useViewInAddress } from "@/platform/view-in-address";
import { useSearchParams } from "@/platform/navigation";
import {
  formatSignedDelta,
  STOCK_ACTIVITY_REASONS,
  MOVEMENT_KIND_META,
  operationLabel,
  PROBLEM_STATUS_META,
  serviceUseAppointment,
  STOCK_PAGE_SIZE,
  stockReturnLabel,
} from "./stock-format";
import { PHONE_LIST } from "./phone-list";
import { sanitizeStockReturnTo } from "./stock-return";
import type { StockMovementKind, StockProblemStatus } from "./stock-types";
import { useResolvedStockVariants } from "./StockFormGuard";
import { StockVariantPickerDialog, type BalancePickerRow } from "./StockVariantPicker";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useMayReadStock } from "./use-may-read-stock";
import { MovementInspectSheet, nearby } from "./lazy-sheets";
import { useKeptPaginatedQuery, useKeptQuery } from "@/shared/convex/kept-queries";

type ProblemReportRow = FunctionReturnType<typeof api.commerce.stock.listReports>["page"][number];

const ALL_MOVEMENT_KINDS = Object.keys(MOVEMENT_KIND_META) as StockMovementKind[];

/** Steps a filtered list takes by itself with nothing new in them (50 movements each) before it offers "Keep looking". */
const AUTO_EMPTY_STEPS = 40;

/** Why a movement was posted: the words typed, else its reason code. With nothing typed the server stores the code as the reason. */
function movementReason(row: { reason?: string; reasonCode?: string }) {
  if (!row.reasonCode || (row.reason && row.reason !== row.reasonCode)) return row.reason;
  const labels: Partial<Record<string, string>> = STOCK_ACTIVITY_REASONS;
  return labels[row.reasonCode] ?? row.reasonCode.replaceAll("_", " ");
}

function deltaClass(delta: number) {
  return cn("font-mono font-semibold tabular-nums", delta > 0 && "text-emerald-700 dark:text-emerald-300", delta < 0 && "text-red-700 dark:text-red-300");
}

function sourceHeading(rows: { kind: StockMovementKind; sourceId?: string; sourceRef?: string; reasonCode?: string }[]) {
  const first = rows[0];
  const appointmentId = serviceUseAppointment(first);
  if (!appointmentId && rows.length === 1) return null;
  const count = rows.length > 1 ? ` · ${rows.length} movements` : null;
  if (!appointmentId) return <>{operationLabel(first)}{count}</>;
  return (
    <>
      <Link className="font-medium underline underline-offset-2" href={staffCalendarHref({ appointmentId })}>
        {[MOVEMENT_KIND_META.service_use.label, first.sourceRef].filter(Boolean).join(" · ")}
      </Link>
      {count}
    </>
  );
}

export function StockActivityView() {
  const t = useTranslations("Commerce.stock.activity");
  const { current: branch } = useAdminBranch();
  const searchParams = useSearchParams();
  const record = useRecordInAddress("movementId");
  const initialVariantId = searchParams.get("variantId") as Id<"productVariants"> | null;
  const movementId = record.id as Id<"stockMovements"> | null;
  const returnTo = sanitizeStockReturnTo(searchParams.get("returnTo"));

  // The tab and filters stay in the address. Never the typed staff name.
  const [view, setView] = useViewInAddress<"" | "needs-review">("view", "", (value) => value === "needs-review");
  const selectedTab = view ? "reports" : "movements";
  const setTab = (next: "movements" | "reports") => setView(next === "reports" ? "needs-review" : "");
  const [fromDate, setFromDate] = useViewInAddress<string>("from", "", isCalendarDate);
  const [toDate, setToDate] = useViewInAddress<string>("to", "", isCalendarDate);
  const [rawSelectedVariant, setRawVariant] = useState<{ id: Id<"productVariants">; label: string } | null>(
    initialVariantId ? { id: initialVariantId, label: "Selected item" } : null,
  );
  const address = useAddress();
  const setSelectedVariant = (next: { id: Id<"productVariants">; label: string } | null) => {
    setRawVariant(next);
    address.write({ variantId: next?.id });
  };
  const [kindFilter, setKindFilter] = useViewInAddress<StockMovementKind | "all">("type", "all", (value) => (ALL_MOVEMENT_KINDS as readonly string[]).includes(value));
  const [actorFilter, setActorFilter] = useState("");
  const [reasonCodeFilter, setReasonCodeFilter] = useViewInAddress<string>("reason", "", (value) => value in STOCK_ACTIVITY_REASONS);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [reportStatus, setReportStatus] = useState<StockProblemStatus>("open");
  const [correcting, setCorrecting] = useState(false);
  const [activeReportContext, setActiveReportContext] = useState<ProblemReportRow | null>(null);

  const { notice, show, clear } = useNotice();

  const access = useKeptQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  const branchId = branch?.id;
  const mayRead = useMayReadStock(branchId, access);
  // The same read the sheet makes. A link to a movement that is gone, or of another branch, gets one sentence.
  const opened = useQueryStatus(api.commerce.stock.getMovement, branchId && mayRead && movementId ? { branchId, movementId } : "skip");
  const linkRefused = Boolean(movementId) && opened.status === "error";
  const activeMovementId = linkRefused || (record.byLink && !opened.data) ? null : movementId;
  const movementParams = new URLSearchParams(searchParams);
  if (activeMovementId) movementParams.set("movementId", activeMovementId);

  const tab = access?.lead ? selectedTab : "movements";

  const initialVariantIds = useMemo(
    () => (initialVariantId ? [initialVariantId] : []),
    [initialVariantId],
  );
  const { items: resolvedInitialVariants } = useResolvedStockVariants(
    branch?.id ?? null,
    initialVariantIds,
    { enabled: Boolean(branch && access?.read && rawSelectedVariant?.id === initialVariantId && rawSelectedVariant?.label === "Selected item") },
  );

  const selectedVariant = useMemo(() => {
    const resolved = resolvedInitialVariants[0];
    if (rawSelectedVariant && rawSelectedVariant.label === "Selected item" && resolved?.variantId === rawSelectedVariant.id) {
      return {
        id: resolved.variantId,
        label: `${resolved.productName} · ${resolved.label}${resolved.sku ? ` (${resolved.sku})` : ""}`,
      };
    }
    return rawSelectedVariant;
  }, [rawSelectedVariant, resolvedInitialVariants]);

  const staff = useDebounced(actorFilter.trim());
  // A name typed but not searched yet: an empty list says nothing about it.
  const staffAhead = actorFilter.trim() !== staff;
  const queryArgs = useMemo(() => {
    if (!branch || !mayRead) return "skip" as const;
    const from = fromDate ? resortMidnight(fromDate) : undefined;
    const to = toDate ? resortDateTime(toDate, "23:59") + 59_999 : undefined;
    if (from !== undefined && to !== undefined && to < from) return "skip" as const;
    return {
      branchId: branch.id,
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      ...(selectedVariant ? { variantId: selectedVariant.id } : {}),
      ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
      ...(staff ? { actor: staff } : {}),
      ...(reasonCodeFilter ? { reasonCode: reasonCodeFilter.trim() } : {}),
    };
  }, [branch, mayRead, fromDate, toDate, selectedVariant, kindFilter, staff, reasonCodeFilter]);

  const dateRangeInvalid = Boolean(fromDate && toDate && toDate < fromDate);

  const {
    results: movements,
    status: movementStatus,
    loadMore: loadMoreMovements,
  } = useKeptPaginatedQuery(api.commerce.stock.listActivity, queryArgs, { initialNumItems: STOCK_PAGE_SIZE });

  // Staff, and any two of item, type and reason, are matched row by row on the server, a bounded number of rows a step. The list
  // keeps stepping until its page is full or it ends; many steps in a row with nothing new stop it at "Keep looking".
  const narrowed = [selectedVariant, kindFilter !== "all", reasonCodeFilter].filter(Boolean).length;
  const matched = Boolean(staff) || narrowed > 1;
  const search = JSON.stringify(queryArgs);
  const newSearch = { search, wanted: STOCK_PAGE_SIZE, size: movements.length, status: movementStatus, empty: 0 };
  const [steps, setSteps] = useState(newSearch);
  if (steps.search !== search) setSteps(newSearch);
  else if (steps.status !== movementStatus || steps.size !== movements.length) {
    const grew = movements.length > steps.size;
    const landed = steps.status === "LoadingMore" && movementStatus === "CanLoadMore";
    setSteps({ ...steps, size: movements.length, status: movementStatus, empty: grew ? 0 : steps.empty + (landed ? 1 : 0) });
  }
  const unfilled = matched && movementStatus === "CanLoadMore" && movements.length < steps.wanted;
  const stalled = unfilled && steps.empty >= AUTO_EMPTY_STEPS;
  const looking = matched && !stalled && (unfilled || movementStatus === "LoadingMore");
  useEffect(() => {
    if (unfilled && !stalled) loadMoreMovements(STOCK_PAGE_SIZE);
  }, [unfilled, stalled, steps.empty, movements.length, loadMoreMovements]);
  function loadOlder() {
    setSteps({ ...steps, wanted: stalled ? steps.wanted : movements.length + STOCK_PAGE_SIZE, empty: 0 });
    if (!stalled) loadMoreMovements(STOCK_PAGE_SIZE);
  }

  const {
    results: reports,
    status: reportQueryStatus,
    loadMore: loadMoreReports,
  } = usePaginatedQuery(
    api.commerce.stock.listReports,
    branch && access?.lead && tab === "reports" ? { branchId: branch.id, status: reportStatus } : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );

  // Asked with the lists, before the role is known; it answers null to anyone but a stock lead.
  const openCount = useKeptQuery(api.commerce.stock.openReportCount, branch && mayRead && access?.lead !== false ? { branchId: branch.id } : "skip");
  const hasFilters = Boolean(fromDate || toDate || selectedVariant || kindFilter !== "all" || actorFilter || reasonCodeFilter);
  const groups = new Map<string, typeof movements>();
  for (const row of movements) {
    const key = row.sourceId || row._id;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  if (!branch) return null;

  if (access === undefined) {
    return <SkeletonRows label="Loading stock activity" rows={5} />;
  }

  if (!access.read) {
    return (
      <Callout tone="warning" title="Stock access required">
        You do not have a stock role for {branch.name}. Ask an owner to grant branch stock access.
      </Callout>
    );
  }

  const activityGroups = [...groups].map(([key, rows]) => ({ key, rows, heading: sourceHeading(rows) }));

  function openMovement(id: Id<"stockMovements">, correct = false) {
    setActiveReportContext(null);
    setCorrecting(correct);
    record.open(id);
  }

  function clearFilters() {
    setFromDate("");
    setToDate("");
    setKindFilter("all");
    setSelectedVariant(null);
    setActorFilter("");
    setReasonCodeFilter("");
  }

  const tabs = [
    { value: "movements" as const, label: "All activity" },
    ...(access.lead ? [{ value: "reports" as const, label: <>Needs review{openCount ? <span className="ml-1 rounded-full bg-muted px-2 text-xs">{openCount > 100 ? "100+" : openCount}</span> : null}</> }] : []),
  ];

  return (
    <div className="grid gap-5">
      <NoticeBar notice={notice} onClose={clear} />
      {record.byLink && movementId && opened.status === "pending" ? <SkeletonRows label="Loading linked stock movement" rows={1} /> : null}
      {linkRefused ? (
        <Callout tone="warning" title="Movement unavailable">
          The linked movement is unavailable at {branch.name}. Check the selected branch or browse recent activity below.
        </Callout>
      ) : null}

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-xl font-semibold text-foreground">Activity</h2>
        </div>
        {returnTo ? <ButtonLink href={returnTo} variant="ghost" size="sm">
          Back to {stockReturnLabel(returnTo, "Balances")}
        </ButtonLink> : null}
      </div>

      {tabs.length > 1 ? (
        <SegmentedTabs
          id="stock-activity"
          label="Activity views"
          value={tab}
          onValueChange={setTab}
          tabs={tabs}
        />
      ) : null}

      {tab === "movements" ? (
        <div {...tabPanelProps("stock-activity", "movements")} className="grid gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" className="max-w-56" onClick={() => setPickerOpen(true)}>
              <Filter aria-hidden className="size-4 shrink-0" />
              <span className="truncate">{selectedVariant?.label ?? "Item / SKU"}</span>
            </Button>
            {selectedVariant ? <Button variant="ghost" size="sm" onClick={() => setSelectedVariant(null)}>Clear item</Button> : null}
            <Select value={kindFilter} onValueChange={(value) => setKindFilter(value as StockMovementKind | "all")}>
              <SelectTrigger aria-label="Movement type"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All types</SelectItem>
                {ALL_MOVEMENT_KINDS.map(kind => <SelectItem key={kind} value={kind}>{MOVEMENT_KIND_META[kind].label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={reasonCodeFilter || "all"} onValueChange={value => setReasonCodeFilter(value === "all" ? "" : value)}>
              <SelectTrigger aria-label="Reason"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All reasons</SelectItem>
                {Object.entries(STOCK_ACTIVITY_REASONS).map(([code, label]) => <SelectItem key={code} value={code}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Popover>
              <PopoverTrigger asChild><Button variant="secondary" className="max-w-40"><span className="min-w-0 truncate">{actorFilter || "Staff"}</span></Button></PopoverTrigger>
              <PopoverContent><Input aria-label="Staff name or email" placeholder={t("staffPlaceholder")} value={actorFilter} onChange={event => setActorFilter(event.target.value)} /></PopoverContent>
            </Popover>
            <Popover>
              <PopoverTrigger asChild><Button variant="secondary">{fromDate || toDate ? "Date range set" : "Date"}</Button></PopoverTrigger>
              <PopoverContent className="grid gap-2">
                <DatePicker id="activity-from" value={fromDate} onValueChange={setFromDate} clearable placeholder="Any start date" />
                <DatePicker id="activity-to" value={toDate} onValueChange={setToDate} clearable placeholder="Any end date" />
              </PopoverContent>
            </Popover>
            {hasFilters ? <Button variant="ghost" size="sm" onClick={clearFilters}>Reset filters</Button> : null}
          </div>
          {dateRangeInvalid ? <p role="alert" className="text-sm text-destructive">End date must be on or after the start date.</p> : null}

          <Card className={cn("overflow-hidden", PHONE_LIST)}>
            {dateRangeInvalid ? (
              <EmptyState compact>Adjust the date range to load movements.</EmptyState>
            ) : movementStatus === "LoadingFirstPage" ? (
              <SkeletonRows label="Loading stock movements" rows={6} />
            ) : movements.length === 0 && (looking || staffAhead) ? (
              <SkeletonRows label={t("looking")} rows={3} />
            ) : movements.length === 0 ? (
              <EmptyState compact
                action={
                  stalled ? (
                    <Button type="button" variant="ghost" size="sm" onClick={loadOlder}>{t("keepLooking")}</Button>
                  ) : hasFilters ? (
                    <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  ) : null
                }
              >
                {stalled ? t("notYet") : hasFilters ? "No movements match these filters." : "No stock movements yet."}
              </EmptyState>
            ) : (
              <>
                <div className="divide-y divide-border lg:hidden">
                  {activityGroups.map(({ key, rows, heading }) => (
                    <div key={key} className="divide-y divide-border">
                      {heading ? <p className="bg-muted/40 px-3 py-1 text-xs">{heading}</p> : null}
                      {rows.map(row => (
                        <div key={row._id} className="flex flex-wrap items-center justify-end hover:bg-muted/40">
                          <button type="button" className="grid min-h-12 min-w-0 flex-1 basis-56 grid-cols-[minmax(0,1fr)_auto] gap-x-2 px-3 py-2 text-left" {...nearby(MovementInspectSheet)} onClick={() => openMovement(row._id)}>
                            <span className="text-sm font-medium break-words">{row.itemLabel}</span>
                            <span className={cn("text-right", deltaClass(row.delta))}>{formatSignedDelta(row.delta)}</span>
                            <span className="text-xs text-muted-foreground">{MOVEMENT_KIND_META[row.kind].label} · {staffDateTime(row.createdAt)}{row.postedAt ? ` · ${t("posted", { date: staffDate(row.postedAt) })}` : ""}</span>
                            <span className="whitespace-nowrap font-mono text-xs text-muted-foreground">{row.before} → {row.after}</span>
                            <span className="col-span-2 line-clamp-2 text-xs text-muted-foreground wrap-anywhere">{[row.actorLabel, movementReason(row)].filter(Boolean).join(" · ")}</span>
                          </button>
                          {row.reversibleQuantity ? (
                            <Button type="button" variant="ghost" size="sm" className="mr-3 h-11" aria-label={t("correctRow", { item: row.itemLabel })} {...nearby(MovementInspectSheet)} onClick={() => openMovement(row._id, true)}>{t("correct")}</Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
                <table className="hidden w-full table-fixed text-left text-sm lg:table">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      {["Time", "Item", "Type & Qty", "Before → After", "Staff", "Reason"].map((label, index) =>
                        <th key={label} scope="col" className={cn("whitespace-nowrap px-3 py-2", ["w-[16%]", "w-[27%]", "w-[16%]", "w-[12%]", "w-[15%]", "w-[14%]"][index])}>{label}</th>
                      )}
                      {access.lead ? <th scope="col" className="w-24 px-3 py-2"><span className="sr-only">{t("correct")}</span></th> : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {activityGroups.map(({ key, rows, heading }) => (
                      <Fragment key={key}>
                        {heading ? <tr><th colSpan={access.lead ? 7 : 6} className="bg-muted/40 px-3 py-1 text-xs font-medium">{heading}</th></tr> : null}
                        {rows.map(row => (
                          <tr key={row._id} className="cursor-pointer hover:bg-muted/40" {...nearby(MovementInspectSheet)} onClick={() => openMovement(row._id)}>
                            <td className="px-3 py-2 text-xs text-muted-foreground">
                              <span className="block truncate">{staffDateTime(row.createdAt)}</span>
                              {row.postedAt ? <span className="block truncate">{t("posted", { date: staffDate(row.postedAt) })}</span> : null}
                            </td>
                            <td className="px-3 py-2">
                              <button type="button" className="block w-full truncate text-left font-medium" title={row.itemLabel} onClick={event => { event.stopPropagation(); openMovement(row._id); }}>{row.itemLabel}</button>
                              {row.sku ? <span className="block truncate whitespace-nowrap font-mono text-xs text-muted-foreground" title={row.sku}>{row.sku}</span> : null}
                            </td>
                            <td className="px-3 py-2">
                              <span className="block truncate text-xs">{MOVEMENT_KIND_META[row.kind].label}</span>
                              <span className={deltaClass(row.delta)}>{formatSignedDelta(row.delta)}</span>
                            </td>
                            <td className="truncate whitespace-nowrap px-3 py-2 font-mono text-xs">{row.before} → {row.after}</td>
                            <td className="truncate px-3 py-2 text-xs text-muted-foreground" title={row.actorLabel}>{row.actorLabel}</td>
                            <td className="px-3 py-2 text-xs text-muted-foreground"><span className="line-clamp-2 wrap-anywhere">{movementReason(row) ?? "—"}</span></td>
                            {access.lead ? (
                              <td className="px-3 py-2 text-right">
                                {row.reversibleQuantity ? (
                                  <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" aria-label={t("correctRow", { item: row.itemLabel })} {...nearby(MovementInspectSheet)} onClick={event => { event.stopPropagation(); openMovement(row._id, true); }}>{t("correct")}</Button>
                                ) : null}
                              </td>
                            ) : null}
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </Card>

          {movements.length > 0 && looking ? <p role="status" className="text-center text-sm text-muted-foreground">{t("looking")}</p> : null}
          {movementStatus === "CanLoadMore" && !looking && !(stalled && movements.length === 0) ? (
            <div className="flex justify-center">
              <Button type="button" variant="ghost" onClick={loadOlder}>
                {stalled ? t("keepLooking") : "Load older movements"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <div {...tabPanelProps("stock-activity", "reports")} className="grid gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">{t("reportsIntro")}</p>
            <Select value={reportStatus} onValueChange={(v) => setReportStatus(v as StockProblemStatus)}>
              <SelectTrigger aria-label="Report status filter" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="open">Needs review</SelectItem>
                <SelectItem value="resolved">Resolved</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Card className={cn("overflow-hidden", PHONE_LIST)}>
            {reportQueryStatus === "LoadingFirstPage" ? (
              <SkeletonRows label="Loading problem reports" rows={4} />
            ) : reports.length === 0 ? (
              <EmptyState compact>
                {reportStatus === "open"
                  ? "No open stock reports waiting for review in this branch."
                  : "No resolved reports yet."}
              </EmptyState>
            ) : (
              <ul className="divide-y divide-border">
                {reports.map((report) => (
                  <li key={report._id} className="flex flex-wrap items-start justify-between gap-4 p-4">
                    <div className="grid min-w-0 flex-1 gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge {...PROBLEM_STATUS_META[report.status]} />
                        <span className="max-w-full truncate text-xs text-muted-foreground" title={report.actorLabel}>
                          {report.actorLabel} · {staffDateTime(report.createdAt)}
                        </span>
                        {report.requestedQuantity !== undefined ? (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                            Reconciliation qty: {report.requestedQuantity}
                          </span>
                        ) : null}
                      </div>
                      {report.movement ? (
                        <p className="truncate text-sm font-medium">
                          {report.movement.itemLabel} · {MOVEMENT_KIND_META[report.movement.kind].label} · {formatSignedDelta(report.movement.delta)}
                        </p>
                      ) : <p className="text-sm text-muted-foreground">Movement unavailable</p>}
                      <p className="text-sm text-foreground">{report.reason}</p>
                      {report.resolution ? (
                        <p className="text-xs text-muted-foreground">
                          Resolution: {report.resolution}
                          {report.resolvedAt ? ` · ${staffDateTime(report.resolvedAt)}` : ""}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        {...nearby(MovementInspectSheet)}
                        onClick={() => {
                          setCorrecting(false);
                          setActiveReportContext(report);
                          record.open(report.movementId);
                        }}
                      >
                        Review movement
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {reportQueryStatus === "CanLoadMore" ? (
            <div className="flex justify-center">
              <Button type="button" variant="ghost" onClick={() => loadMoreReports(STOCK_PAGE_SIZE)}>
                Load more reports
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <StockVariantPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        branchId={branch.id}
        selectedIds={selectedVariant ? [selectedVariant.id] : []}
        title="Filter activity by item"
        onSelect={(item: BalancePickerRow) => {
          setSelectedVariant({
            id: item.variantId,
            label: `${item.productName} · ${item.label}${item.sku ? ` (${item.sku})` : ""}`,
          });
        }}
      />

      {activeMovementId ? (
        <MovementInspectSheet
          key={`${branch.id}:${activeMovementId}:${activeReportContext?._id ?? ""}:${correcting}`}
          initialMode={correcting ? "correct" : "view"}
          branchId={branch.id}
          movementId={activeMovementId}
          access={access}
          reportContext={activeReportContext}
          returnTo={`/admin/stock/activity?${movementParams}`}
          onClose={() => {
            setCorrecting(false);
            setActiveReportContext(null);
            // The sheet asked before closing.
            record.close();
          }}
          onSuccess={(message) => show(message, "success")}
        />
      ) : null}
    </div>
  );
}
