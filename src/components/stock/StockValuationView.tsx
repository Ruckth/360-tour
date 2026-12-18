import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Lock, Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout, EditorSheet, NoticeBar, NumberField, SheetForm, useNotice } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatMoney, formatNumber } from "@/shared/format";
import { formatResort, staffDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { formatPackQuantity, packOf, unitName, type PackLine } from "./purchase-pack";
import { createOperationKey, MOVEMENT_KIND_META, parseOptionalSatang, parseStockError, STOCK_PAGE_SIZE } from "./stock-format";

type Overview = Extract<FunctionReturnType<typeof api.commerce.stockValuation.overview>, { canRead: true }>;
type ItemRow = FunctionReturnType<typeof api.commerce.stockValuation.listItems>["page"][number];
type NeedsCostRow = FunctionReturnType<typeof api.commerce.stockValuation.listNeedsCost>["page"][number];
type Method = "fifo" | "average";
type Flag = "all" | "needsCost" | "belowZero";

const METHOD_LABEL: Record<Method, string> = { fifo: "FIFO", average: "Weighted average" };
const METHOD_HELP: Record<Method, string> = {
  fifo: "First in, first out. Units leave at the cost of the oldest stock still on hand.",
  average: "Moving weighted average. Each receipt updates one average unit cost per item and branch.",
};
const LOCK_WARNING = "The method locks for the whole company. Changing it later needs Revenue Department approval.";
const START_REASONS = ["Accountant confirmed the method", "Matches our tax return"] as const;
const COST_REASONS = ["Supplier invoice arrived", "Price confirmed by supplier", "Opening stock cost found"] as const;

const money = (satang: number) => formatMoney(satang, "THB", { decimals: "always" });
/** The method's dates always carry their year ("18 Dec 2026"): they matter across years for the books. */
const fullDate = (ms: number) => formatResort(ms, "d MMM yyyy");

/** "฿0.47 / ml · ฿473.33 per 1 L bottle": the average unit cost of what is on hand, per base unit and per pack. */
export function formatValuationUnitCost(value: number, quantity: number, line: PackLine) {
  if (quantity <= 0) return "—";
  const perUnit = `${money(Math.round(value / quantity))} / ${unitName(line)}`;
  const pack = packOf(line);
  return pack ? `${perUnit} · ${money(Math.round((value * pack.size) / quantity))} per ${pack.label}` : perUnit;
}

function CostFlags({ estimatedQty, missingQty, quantity }: { estimatedQty: number; missingQty: number; quantity: number }) {
  const flags = [
    quantity < 0 ? { label: "Below zero", tone: "bg-red-500/15 text-red-800 dark:text-red-300" } : null,
    missingQty > 0 ? { label: `No cost · ${formatNumber(missingQty)}`, tone: "bg-amber-500/15 text-amber-800 dark:text-amber-300" } : null,
    estimatedQty > 0 ? { label: `Estimated · ${formatNumber(estimatedQty)}`, tone: "bg-sky-500/15 text-sky-800 dark:text-sky-300" } : null,
  ].filter((flag) => flag !== null);
  if (!flags.length) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {flags.map((flag) => <span key={flag.label} className={cn("rounded px-1.5 py-0.5 text-xs font-medium", flag.tone)}>{flag.label}</span>)}
    </span>
  );
}

export function StockValuationView() {
  const { current: branch } = useAdminBranch();
  const overview = useQuery(api.commerce.stockValuation.overview, branch ? { branchId: branch.id } : "skip");
  const { notice, show, clear } = useNotice();

  if (!branch) return null;
  if (overview === undefined) return <SkeletonRows label="Loading stock valuation" rows={4} />;
  if (!overview.canRead) {
    return (
      <Callout tone="warning" title="Cost access required">
        Stock costs at {branch.name} are for the owner, buyers and stock leads. Ask an owner if you need them.
      </Callout>
    );
  }

  return (
    <div className="grid gap-5">
      <NoticeBar notice={notice} onClose={clear} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h2 className="font-serif text-xl font-semibold text-foreground">Valuation</h2>
          {overview.method && overview.since !== null ? (
            <p className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
              <Lock aria-hidden className="size-3.5 shrink-0" />
              <span>{METHOD_LABEL[overview.method]} · since {fullDate(overview.since)}</span>
            </p>
          ) : null}
        </div>
      </div>
      {overview.method ? (
        <StartedValuation overview={overview} branchId={branch.id} branchName={branch.name} onSaved={(message) => show(message, "success")} />
      ) : (
        <NotStarted overview={overview} onStarted={(message) => show(message, "success")} />
      )}
    </div>
  );
}

function NotStarted({ overview, onStarted }: { overview: Overview; onStarted: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Card className="grid gap-4 p-5">
      <div className="grid gap-2 text-sm">
        <p>Valuation gives every unit in stock a cost, so you can see what your stock is worth at each branch and what each sale or service used.</p>
        <p>The company uses one cost method for every branch and item. Ask your accountant which one your books use.</p>
        <ul className="grid gap-1 text-muted-foreground">
          {(["fifo", "average"] as const).map((method) => (
            <li key={method}><span className="font-medium text-foreground">{METHOD_LABEL[method]}.</span> {METHOD_HELP[method]}</li>
          ))}
        </ul>
      </div>
      {overview.isOwner ? (
        <div>
          <Button type="button" onClick={() => setOpen(true)}>Start valuation…</Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Valuation has not started. The owner starts it.</p>
      )}
      {open ? <StartSheet settingsRevision={overview.settingsRevision} onClose={() => setOpen(false)} onStarted={onStarted} /> : null}
    </Card>
  );
}

function StartSheet({ settingsRevision, onClose, onStarted }: { settingsRevision: number; onClose: () => void; onStarted: (message: string) => void }) {
  const start = useMutation(api.commerce.stockValuation.start);
  const [key] = useState(() => createOperationKey("valuation-start"));
  // FIFO is the suggestion when the books have never reported stock; the owner still chooses.
  const [method, setMethod] = useState<Method>("fifo");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) {
      setError("Enter a reason, for example who confirmed the method.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await start({ method, reason: reason.trim(), settingsRevision, key });
      onStarted(`Valuation started with ${METHOD_LABEL[method]}. Existing stock is being valued.`);
      onClose();
    } catch (cause) {
      setError(parseStockError(cause, "Could not start valuation. Try again.").message);
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={onClose}
      header={
        <>
          <SheetTitle>Start valuation</SheetTitle>
          <SheetDescription>Choose the company&apos;s cost method.</SheetDescription>
        </>
      }
    >
      <SheetForm onSubmit={submit} onCancel={onClose} saving={saving} error={error} submitLabel={`Start with ${METHOD_LABEL[method]}`}>
        <div className="grid gap-2">
          <Label id="valuation-method-label">Cost method</Label>
          <ToggleGroup<Method> aria-labelledby="valuation-method-label" value={method} onValueChange={setMethod} sizing="fit">
            <ToggleGroupItem value="fifo" className="min-h-10 text-sm">FIFO (suggested)</ToggleGroupItem>
            <ToggleGroupItem value="average" className="min-h-10 text-sm">Weighted average</ToggleGroupItem>
          </ToggleGroup>
          <p className="text-sm text-muted-foreground">{METHOD_HELP[method]}</p>
        </div>
        <Callout tone="warning" title="This choice locks">{LOCK_WARNING}</Callout>
        <ReasonField id="valuation-start-reason" value={reason} onChange={setReason} chips={START_REASONS} maxLength={500} />
      </SheetForm>
    </EditorSheet>
  );
}

function StartedValuation({ overview, branchId, branchName, onSaved }: {
  overview: Overview; branchId: Id<"branches">; branchName: string; onSaved: (message: string) => void;
}) {
  const [allBranches, setAllBranches] = useState(false);
  const [tab, setTab] = useState<"items" | "needsCost">("items");
  const scope = { branchId, ...(allBranches && overview.isOwner ? { allBranches: true } : {}) };
  const totals = useQuery(api.commerce.stockValuation.totals, scope);
  const backfill = overview.backfill;

  return (
    <div className="grid gap-4">
      {backfill && backfill.state !== "done" ? (
        <Callout tone="info" title="Valuing existing stock">
          {formatNumber(backfill.variantsDone)} items valued so far. Totals fill in as it runs.
        </Callout>
      ) : null}
      {backfill?.oversized ? (
        <Callout tone="info" title="Some items start without a cost">
          {formatNumber(backfill.oversized)} items could not be valued from their history (too long, or it doesn&apos;t add up to on hand). Their stock starts under Needs a cost.
        </Callout>
      ) : null}
      {overview.pendingChange ? (
        <Callout tone="info" title="Method change approved">
          Changes to {METHOD_LABEL[overview.pendingChange.to]} on {fullDate(overview.pendingChange.effectiveAt)}.
        </Callout>
      ) : null}

      {overview.isOwner ? (
        <SegmentedTabs
          id="valuation-scope"
          label="Branches"
          value={allBranches ? "all" : "branch"}
          onValueChange={(value) => setAllBranches(value === "all")}
          tabs={[{ value: "branch" as const, label: branchName }, { value: "all" as const, label: "All branches" }]}
        />
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Total label="Stock value" value={totals ? money(totals.value) : undefined} />
        <Total label="Units" value={totals ? formatNumber(totals.units) : undefined} />
        {allBranches && overview.isOwner ? <Total label="In transit" value={totals ? money(totals.inTransit?.value ?? 0) : undefined} /> : null}
        <Total label="Needs a cost" value={totals ? formatNumber(totals.needsCost) : undefined} tone={totals?.needsCost ? "warning" : undefined} />
        <Total label="Below zero" value={totals ? formatNumber(totals.belowZero) : undefined} tone={totals?.belowZero ? "danger" : undefined} />
      </div>
      {totals?.partial ? <p className="text-xs text-muted-foreground">Totals cover the first items only. Filter by branch for an exact total.</p> : null}

      <SegmentedTabs
        id="valuation-view"
        label="Valuation views"
        value={tab}
        onValueChange={setTab}
        tabs={[{ value: "items" as const, label: "Items" }, { value: "needsCost" as const, label: "Needs a cost" }]}
      />
      {tab === "items"
        ? <ItemList key={JSON.stringify(scope)} scope={scope} showBranch={Boolean(scope.allBranches)} />
        : <NeedsCostList key={JSON.stringify(scope)} scope={scope} showBranch={Boolean(scope.allBranches)} onSaved={onSaved} />}
    </div>
  );
}

function Total({ label, value, tone }: { label: string; value?: string; tone?: "warning" | "danger" }) {
  return (
    <Card className="grid min-w-0 gap-1 p-3">
      <span className="truncate text-xs text-muted-foreground">{label}</span>
      <span className={cn("truncate font-mono text-lg font-semibold tabular-nums", tone === "warning" && "text-amber-700 dark:text-amber-300", tone === "danger" && "text-red-700 dark:text-red-300")}>
        {value ?? "…"}
      </span>
    </Card>
  );
}

type Scope = { branchId: Id<"branches">; allBranches?: boolean };

function ItemList({ scope, showBranch }: { scope: Scope; showBranch: boolean }) {
  const [search, setSearch] = useState("");
  const [flag, setFlag] = useState<Flag>("all");
  const term = search.trim();
  const { results, status, loadMore } = usePaginatedQuery(
    api.commerce.stockValuation.listItems,
    { ...scope, ...(term ? { search: term } : {}), ...(flag !== "all" ? { flag } : {}) },
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const filtered = Boolean(term || flag !== "all");

  return (
    <div {...tabPanelProps("valuation-view", "items")} className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-72">
          <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search items" placeholder="Item or SKU" className="pl-8" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <Select value={flag} onValueChange={(value) => setFlag(value as Flag)}>
          <SelectTrigger aria-label="Show"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All items</SelectItem>
            <SelectItem value="needsCost">Needs a cost</SelectItem>
            <SelectItem value="belowZero">Below zero</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Card className="overflow-hidden">
        {status === "LoadingFirstPage" ? (
          <SkeletonRows label="Loading valued items" rows={5} />
        ) : results.length === 0 ? (
          <EmptyState compact>
            {status === "CanLoadMore" ? "No matches on this page. Load more to keep looking." : filtered ? "No items match." : "No valued stock yet."}
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y lg:hidden">
              {results.map((row) => (
                <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-3 py-2">
                  <span className="truncate text-sm font-medium" title={row.itemLabel}>{row.itemLabel}</span>
                  <span className="text-right font-mono text-sm font-semibold tabular-nums">{money(row.value)}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {[showBranch ? row.branchName : null, formatPackQuantity(row.quantity, row)].filter(Boolean).join(" · ")}
                  </span>
                  <span className="text-right text-xs text-muted-foreground">{formatValuationUnitCost(row.value, row.quantity, row)}</span>
                  <span className="col-span-2"><CostFlags {...row} /></span>
                </li>
              ))}
            </ul>
            <table className="hidden w-full table-fixed text-left text-sm lg:table">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  {["Item", ...(showBranch ? ["Branch"] : []), "On hand", "Value", "Unit cost", "Flags"].map((label) => (
                    <th key={label} scope="col" className={cn("whitespace-nowrap px-3 py-2", label === "Item" && "w-[28%]", label === "Value" && "text-right")}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {results.map((row) => <ItemTableRow key={row.id} row={row} showBranch={showBranch} />)}
              </tbody>
            </table>
          </>
        )}
      </Card>
      {status === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button type="button" variant="outline" onClick={() => loadMore(STOCK_PAGE_SIZE)}>Load more items</Button>
        </div>
      ) : null}
    </div>
  );
}

function ItemTableRow({ row, showBranch }: { row: ItemRow; showBranch: boolean }) {
  return (
    <tr>
      <td className="px-3 py-2">
        <span className="block truncate font-medium" title={row.itemLabel}>{row.itemLabel}</span>
        {row.sku ? <span className="block truncate font-mono text-xs text-muted-foreground">{row.sku}</span> : null}
      </td>
      {showBranch ? <td className="truncate px-3 py-2 text-xs text-muted-foreground">{row.branchName}</td> : null}
      <td className="px-3 py-2 text-xs"><span className="line-clamp-2 wrap-anywhere">{formatPackQuantity(row.quantity, row)}</span></td>
      <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums">{money(row.value)}</td>
      <td className="px-3 py-2 text-xs text-muted-foreground"><span className="line-clamp-2 wrap-anywhere">{formatValuationUnitCost(row.value, row.quantity, row)}</span></td>
      <td className="px-3 py-2"><CostFlags {...row} /></td>
    </tr>
  );
}

function NeedsCostList({ scope, showBranch, onSaved }: { scope: Scope; showBranch: boolean; onSaved: (message: string) => void }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.commerce.stockValuation.listNeedsCost, scope, { initialNumItems: STOCK_PAGE_SIZE },
  );
  const [active, setActive] = useState<NeedsCostRow | null>(null);

  return (
    <div {...tabPanelProps("valuation-view", "needsCost")} className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        Units still in stock with an estimated or missing cost. Enter what they cost; units already sold keep the cost they left at.
      </p>
      <Card className="overflow-hidden">
        {status === "LoadingFirstPage" ? (
          <SkeletonRows label="Loading costs to enter" rows={4} />
        ) : results.length === 0 ? (
          <EmptyState compact>{status === "CanLoadMore" ? "Nothing on this page. Load more to keep looking." : "Every unit in stock has a cost."}</EmptyState>
        ) : (
          <ul className="divide-y">
            {results.map((row) => (
              <li key={row.layerId} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-3 py-3">
                <div className="grid min-w-0 gap-0.5">
                  <span className="truncate text-sm font-medium" title={row.itemLabel}>{row.itemLabel}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {[showBranch ? row.branchName : null, MOVEMENT_KIND_META[row.kind].label, row.sourceRef, staffDate(row.createdAt)].filter(Boolean).join(" · ")}
                  </span>
                  <span className="text-xs">
                    {formatPackQuantity(row.remainingQty, row)} · {row.cost === "missing" ? "No cost" : `Estimated ${money(row.remainingValue)}`}
                  </span>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={() => setActive(row)}>Enter cost</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {status === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button type="button" variant="outline" onClick={() => loadMore(STOCK_PAGE_SIZE)}>Load more</Button>
        </div>
      ) : null}
      {active ? <EnterCostSheet row={active} onClose={() => setActive(null)} onSaved={onSaved} /> : null}
    </div>
  );
}

function EnterCostSheet({ row, onClose, onSaved }: { row: NeedsCostRow; onClose: () => void; onSaved: (message: string) => void }) {
  const enterCost = useMutation(api.commerce.stockValuation.enterCost);
  const pack = packOf(row);
  const [per, setPer] = useState<"unit" | "pack">(pack ? "pack" : "unit");
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const parsed = parseOptionalSatang(price);
  const perLabel = per === "pack" && pack ? pack.label : unitName(row);
  const preview = parsed.ok && parsed.value !== undefined
    ? per === "pack" && pack ? Math.round((row.remainingQty * parsed.value) / pack.size) : row.remainingQty * parsed.value
    : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!parsed.ok || parsed.value === undefined) {
      setError(parsed.ok ? "Enter the price." : parsed.error);
      return;
    }
    if (!reason.trim()) {
      setError("Enter where the cost comes from.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const result = await enterCost({ branchId: row.branchId, layerId: row.layerId, unitCost: parsed.value, per, reason: reason.trim() });
      onSaved(`Cost entered for ${formatPackQuantity(result.units, row)} of ${row.itemLabel}.`);
      onClose();
    } catch (cause) {
      setError(parseStockError(cause, "Could not save the cost. Try again.").message);
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={onClose}
      header={
        <>
          <SheetTitle>Enter cost</SheetTitle>
          <SheetDescription>{row.itemLabel} · {formatPackQuantity(row.remainingQty, row)} in stock</SheetDescription>
        </>
      }
    >
      <SheetForm onSubmit={submit} onCancel={onClose} saving={saving} error={error} submitLabel="Save cost"
        footerSummary={preview !== null ? <span className="text-sm">New value {money(preview)}</span> : undefined}>
        {pack ? (
          <div className="grid gap-2">
            <Label id="enter-cost-per-label">Price per</Label>
            <ToggleGroup<"unit" | "pack"> aria-labelledby="enter-cost-per-label" value={per} onValueChange={setPer} sizing="fit">
              <ToggleGroupItem value="pack" className="min-h-10 text-sm">{pack.label}</ToggleGroupItem>
              <ToggleGroupItem value="unit" className="min-h-10 text-sm">{unitName(row)}</ToggleGroupItem>
            </ToggleGroup>
          </div>
        ) : null}
        <div className="grid gap-1">
          <Label htmlFor="enter-cost-price">Price per {perLabel} (THB)</Label>
          <NumberField id="enter-cost-price" prefix="฿" inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
        </div>
        <p className="text-sm text-muted-foreground">
          Only units still in stock change value. Units that already left keep the cost they left at, marked {row.cost === "missing" ? "No cost" : "Estimated"}.
        </p>
        <ReasonField id="enter-cost-reason" value={reason} onChange={setReason} chips={COST_REASONS} maxLength={500} />
      </SheetForm>
    </EditorSheet>
  );
}
