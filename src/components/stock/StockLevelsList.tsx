import { useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Check } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { COVER_DAYS, reorderPointFarOff, suggestReorderPoint, type ItemUse } from "convex/shared/commerce/reorderUse";
import { EmptyState, SearchBox, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Spinner } from "@/components/ui/spinner";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/shared/format";
import { PHONE_LIST } from "./phone-list";
import { formatPackQuantity } from "./purchase-pack";
import { useScanTarget } from "./scan/use-scan-target";
import { parseStockError, parseWholeQuantity, STOCK_PAGE_SIZE } from "./stock-format";

type Row = FunctionReturnType<typeof api.commerce.stock.listBalances>["page"][number];
const NO_USE: ItemUse = { used: 0, days: 0 };
/** With "Far off" on, pages load by themselves until this many show. */
const FILL = 10;

/** "used 42 in 30 days". No use is worth saying only of an item that has a reorder point. */
const usedText = ({ used, days }: ItemUse, point: number | undefined) => days === 0 ? "" : used > 0 ? `used ${formatNumber(used)} in ${days} ${days === 1 ? "day" : "days"}` : point && days >= 7 ? `not used in ${days} days` : "";

/**
 * Low stock › Set reorder points: every item with one box. A level saves as its box is left, and Next (Enter) goes to the box
 * below, so a whole shelf takes one pass. "Far off" lists the items whose level doesn't fit what they really use.
 */
export function StockLevelsList({ branchId, onClose }: { branchId: Id<"branches">; onClose: () => void }) {
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<"all" | "off">("all");
  const term = useDebounced(search.trim(), 200);
  const list = useRef<HTMLUListElement>(null);
  // No scan is taken here: a scanner's digits must not end up as a level.
  const scanGuard = useScanTarget({});
  const { results, status, loadMore } = usePaginatedQuery(api.commerce.stock.listBalances,
    { branchId, includeReorderPoint: true, includeUse: true, ...(term ? { search: term } : {}) }, { initialNumItems: STOCK_PAGE_SIZE });
  const isOff = (row: Row) => reorderPointFarOff(row.reorderPoint, row.use ?? NO_USE);
  // An item stays on the list it was found on after its level is set, so nothing moves under the finger.
  const [found, setFound] = useState<ReadonlySet<string>>(new Set());
  const fresh = show === "off" ? results.filter((row) => !found.has(row.variantId) && isOff(row)) : [];
  if (fresh.length) setFound(new Set([...found, ...fresh.map((row) => row.variantId)]));
  const rows = show === "off" ? results.filter((row) => found.has(row.variantId)) : results;
  const short = show === "off" && rows.length < FILL && status === "CanLoadMore";
  useEffect(() => { if (short) loadMore(STOCK_PAGE_SIZE); }, [short, loadMore]);

  /** Stays, on the first box, while a number in one isn't saved and can't be. */
  function finish() {
    const stuck = list.current?.querySelector<HTMLInputElement>("input[data-stuck]");
    if (stuck) stuck.focus();
    else onClose();
  }

  function goOn(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const boxes = [...list.current?.querySelectorAll<HTMLInputElement>("input[data-level]") ?? []];
    const next = boxes[boxes.indexOf(event.currentTarget) + 1];
    if (next) {
      next.focus();
      next.select();
    } else {
      event.currentTarget.blur();
      if (status === "CanLoadMore") loadMore(STOCK_PAGE_SIZE);
    }
  }

  return (
    <section aria-label="Set reorder points" className="grid max-w-3xl gap-3">
      {scanGuard.marker}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2">
        <h2 className="font-serif text-xl font-semibold text-foreground">Reorder points</h2>
        <Button type="button" variant="ghost" className="max-sm:min-h-11" onClick={finish}>Done</Button>
        <p className="col-span-2 text-sm text-muted-foreground">Low stock lists an item at or below this. Suggestions cover {COVER_DAYS} days of use.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox value={search} onChange={setSearch} label="Search items by name or SKU" placeholder="Name or SKU…" />
        <SegmentedTabs label="Which items" value={show} onValueChange={(value) => { setShow(value); setFound(new Set()); }}
          tabs={[{ value: "all", label: "All items" }, { value: "off", label: "Far from real use" }]} />
      </div>
      <Card className={cn("overflow-hidden", PHONE_LIST)}>
        {status === "LoadingFirstPage" || short || (rows.length === 0 && status === "LoadingMore") ? <SkeletonRows label="Loading items" rows={5} />
          : rows.length === 0 ? (
            <EmptyState compact>{term ? `No items match “${term}”.` : show === "off" ? "Every reorder point fits what its item uses." : "No items yet."}</EmptyState>
          ) : (
            <ul ref={list} className="divide-y divide-border">
              {rows.map((row) => <LevelRow key={row.variantId} branchId={branchId} row={row} onKeyDown={goOn} />)}
            </ul>
          )}
      </Card>
      {status === "CanLoadMore" && !short ? (
        <div className="flex justify-center"><Button type="button" variant="ghost" className="max-sm:min-h-11" onClick={() => loadMore(STOCK_PAGE_SIZE)}>Load more items</Button></div>
      ) : null}
    </section>
  );
}

function LevelRow({ branchId, row, onKeyDown }: { branchId: Id<"branches">; row: Row; onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void }) {
  const save = useMutation(api.commerce.stock.setReorderPoint);
  const revision = row.reorderPointRevision ?? 0;
  /** What is typed and the level it was typed over; null while the box follows the saved level. */
  const [draft, setDraft] = useState<{ text: string; revision: number } | null>(null);
  const [state, setState] = useState<{ kind: "idle" | "saving" | "saved" } | { kind: "error"; message: string }>({ kind: "idle" });
  const busy = useRef(false);
  /** Typed and left while an earlier number was still being saved: goes next. */
  const waiting = useRef<string | null>(null);
  /** The saved level now, also for a number sent from an earlier draw of this row. */
  const saved = useRef(row.reorderPoint);
  useEffect(() => { saved.current = row.reorderPoint; }, [row.reorderPoint]);
  const name = row.label === "Standard" ? row.productName : `${row.productName} · ${row.label}`;
  const text = draft?.text ?? row.reorderPoint?.toString() ?? "";
  const changedElsewhere = draft !== null && state.kind !== "saving" && draft.revision !== revision;
  const use = row.use ?? NO_USE;
  const suggested = suggestReorderPoint(use);
  const offered = suggested !== null && suggested !== row.reorderPoint && reorderPointFarOff(row.reorderPoint, use) ? suggested : null;
  const errorId = `level-error-${row.variantId}`;
  const parse = (value: string) => parseWholeQuantity(value, { allowBlank: true, allowZero: true, label: "Reorder point" });
  /** Only the person can say what this box should hold: leaving the page asks. */
  const stuck = draft !== null && (state.kind === "error" || changedElsewhere || !parse(draft.text).ok);
  useUnsavedGuard(stuck);
  const unsaved = draft !== null && draft.text !== (row.reorderPoint?.toString() ?? "");
  // Reload or closing the tab: the browser asks, as nothing sent then is sure to arrive.
  useEffect(() => {
    if (!unsaved) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [unsaved]);
  // Back or a link leaves the box too, but without a blur: the number is saved all the same.
  const leave = useRef(() => {});
  useEffect(() => { leave.current = () => { if (draft && !stuck) void write(draft.text, draft.revision); }; });
  useEffect(() => () => leave.current(), []);

  async function write(value: string, over: number) {
    if (busy.current) {
      waiting.current = value;
      return;
    }
    const parsed = parse(value);
    if (!parsed.ok) {
      setState({ kind: "error", message: parsed.error });
      return;
    }
    if (parsed.value === saved.current) {
      setDraft(null);
      setState({ kind: "idle" });
      return;
    }
    busy.current = true;
    setState({ kind: "saving" });
    /** The revision a number typed meanwhile goes over: the one just written. */
    let next = over;
    try {
      next = await save({ branchId, variantId: row.variantId, quantity: parsed.value ?? null, expectedRevision: over }) ?? over;
      saved.current = parsed.value;
      setDraft((current) => !current || current.text === value ? null : { ...current, revision: next });
      setState({ kind: "saved" });
    } catch (cause) {
      const { message, payload } = parseStockError(cause, "Couldn’t save this reorder point. Try again.");
      // A colleague's level is shown below with a way to replace it.
      setState(payload?.code === "STALE_REORDER_POINT" ? { kind: "idle" } : { kind: "error", message });
    } finally {
      busy.current = false;
      const typed = waiting.current;
      waiting.current = null;
      if (typed !== null && typed !== value) void write(typed, next);
    }
  }

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-1.5">
      <div className="min-w-0">
        <label htmlFor={`level-${row.variantId}`} className="block text-sm font-medium wrap-anywhere">{name}</label>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span className="tabular-nums">{[`${formatPackQuantity(row.onHand, row)} on hand`, usedText(use, row.reorderPoint)].filter(Boolean).join(" · ")}</span>
          {offered !== null ? (
            <button type="button" className="min-h-8 font-medium text-foreground underline underline-offset-4 pointer-coarse:min-h-11" aria-label={`Set ${name} to ${offered}`}
              onClick={() => { setDraft({ text: String(offered), revision }); void write(String(offered), revision); }}>
              Suggest {formatNumber(offered)}
            </button>
          ) : null}
        </span>
      </div>
      <div className="flex items-center gap-1">
        <span className="flex w-5 justify-center" role="status">
          {state.kind === "saving" ? <Spinner label="Saving" className="size-3.5" /> : state.kind === "saved" ? <Check aria-label="Saved" className="size-4 text-emerald-700 dark:text-emerald-300" /> : null}
        </span>
        <Input id={`level-${row.variantId}`} data-level="" data-stuck={stuck ? "" : undefined} inputMode="numeric" enterKeyHint="next" autoComplete="off" placeholder="None" className="h-11 w-20 text-right text-base tabular-nums"
          value={text} aria-invalid={state.kind === "error" || undefined} aria-describedby={state.kind === "error" || changedElsewhere ? errorId : undefined}
          onChange={(event) => { setDraft({ text: event.target.value, revision: draft?.revision ?? revision }); if (!busy.current) setState({ kind: "idle" }); }}
          onKeyDown={onKeyDown} onBlur={() => { if (draft && !changedElsewhere) void write(draft.text, draft.revision); }} />
      </div>
      {state.kind === "error" ? <p id={errorId} role="alert" className="col-span-2 text-xs font-medium text-destructive">{state.message}</p>
        : changedElsewhere ? (
          <p id={errorId} role="alert" className="col-span-2 flex flex-wrap items-center gap-x-3 text-xs font-medium text-amber-800 dark:text-amber-200">
            Someone set this to {row.reorderPoint === undefined ? "none" : formatNumber(row.reorderPoint)} meanwhile.
            <button type="button" className="underline underline-offset-4 pointer-coarse:min-h-11" onClick={() => setDraft(null)}>Keep theirs</button>
            <button type="button" className="underline underline-offset-4 pointer-coarse:min-h-11" onClick={() => void write(text, revision)}>Use mine</button>
          </p>
        ) : null}
    </li>
  );
}
