import { usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { SERVICE_SUPPLY_LIMIT } from "convex/shared/commerce/stock";
import { Check, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { EmptyState, SearchBox, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatUnits, unitName } from "@/components/stock/purchase-pack";
import { formatNumber } from "@/shared/format";

type Item = FunctionReturnType<typeof api.commerce.stock.supplyItems>["page"][number];
type Line = Item & { quantity: string; active: boolean };
type UsedLine = FunctionReturnType<typeof api.services.admin.appointmentSupplies>[number];

const PAGE_SIZE = 20;
const QUANTITY_ERROR_ID = "sv-supplies-quantity-error";
const quantityId = (variantId: string) => `sv-supply-${variantId}`;
const validQuantity = (quantity: string) => Number.isSafeInteger(Number(quantity)) && Number(quantity) >= 1;
const itemName = (item: Pick<Item, "productName" | "label">) => [item.productName, item.label].filter(Boolean).join(" · ");

function shortageNote(line: UsedLine) {
  if (!line.shortage) return null;
  const { quantity, unpostedQuantity } = line.shortage;
  return unpostedQuantity > 0
    ? `${line.postedQuantity ? `Only ${formatNumber(line.postedQuantity)}` : "None"} of ${formatUnits(quantity, line, true)} deducted: not enough free stock. Flagged for recount.`
    : "Stock went below zero. Flagged for recount.";
}

/** What a completed visit took from stock, with any shortage, for the appointment sheet. */
export function SuppliesUsedList({ lines }: { lines: UsedLine[] }) {
  return (
    <ul className="grid gap-1.5">
      {lines.map((line) => (
        <li key={line.variantId}>
          <span className="flex items-start justify-between gap-3">
            <span className="min-w-0">{itemName(line)}</span>
            <span className="shrink-0 tabular-nums">{formatUnits(line.postedQuantity, line, true)}</span>
          </span>
          {line.shortage ? <span className="block text-xs text-amber-700 dark:text-amber-300">{shortageNote(line)}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function ItemText({ item }: { item: Item }) {
  const detail = [item.label, item.sku && `SKU ${item.sku}`].filter(Boolean).join(" · ");
  return (
    <>
      <span className="block font-medium wrap-anywhere text-foreground">{item.productName}</span>
      {detail ? <span className="block text-xs text-muted-foreground wrap-anywhere">{detail}</span> : null}
    </>
  );
}

export function useServiceSupplies(serviceId?: Id<"services">) {
  const saved = useQuery(api.services.admin.serviceSupplies, serviceId ? { serviceId } : "skip");
  const [draft, setDraft] = useState<Line[]>();
  const lines = draft ?? saved?.lines.map(line => ({ ...line, quantity: String(line.quantity) })) ?? [];
  return {
    lines, setDraft, invalid: lines.some(line => !validQuantity(line.quantity)), loading: Boolean(serviceId && !saved),
    payload: draft?.map(({ variantId, quantity }) => ({ variantId, quantity: Number(quantity) })),
  };
}

function SupplyPicker({ added, onPick, onClose, onCloseAutoFocus }: {
  added: ReadonlySet<string>; onPick: (item: Item) => void; onClose: () => void; onCloseAutoFocus: (event: Event) => void;
}) {
  const [search, setSearch] = useState("");
  const term = useDebounced(search.trim(), 200);
  const { results, status, loadMore } = usePaginatedQuery(api.commerce.stock.supplyItems, { search: term }, { initialNumItems: PAGE_SIZE });
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Add supply</DialogTitle>
          <DialogDescription>Choose an active stock item used in this service.</DialogDescription>
        </DialogHeader>
        <SearchBox label="Search items by name or SKU" value={search} onChange={setSearch} maxLength={100} />
        <div className="max-h-[45dvh] overflow-y-auto rounded-lg border border-border">
          {status === "LoadingFirstPage" ? (
            <SkeletonRows label="Loading stock items" rows={4} />
          ) : results.length === 0 ? (
            <EmptyState compact>{term ? `No active items match “${term}”.` : "No active stock items yet."}</EmptyState>
          ) : (
            <ul className="divide-y divide-border">
              {results.map(item => {
                const isAdded = added.has(item.variantId);
                return (
                  <li key={item.variantId}>
                    <button type="button" disabled={isAdded} onClick={() => onPick(item)}
                      className="flex min-h-12 w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-55">
                      <span className="min-w-0 flex-1"><ItemText item={item} /></span>
                      {isAdded ? (
                        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                          <Check aria-hidden className="size-4 text-emerald-600" />Added
                        </span>
                      ) : <Plus aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {status === "CanLoadMore" || status === "LoadingMore" ? (
          <Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={status === "LoadingMore"} onClick={() => loadMore(PAGE_SIZE)}>
            Load more items
          </Button>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function ServiceSuppliesEditor({ supplies, disabled }: { supplies: ReturnType<typeof useServiceSupplies>; disabled: boolean }) {
  const [picking, setPicking] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  // The picked item's quantity takes focus once the picker has closed; closing without a pick returns to Add.
  const picked = useRef<string | null>(null);
  const { lines, setDraft, invalid, loading } = supplies;
  const full = lines.length >= SERVICE_SUPPLY_LIMIT;
  return (
    <fieldset disabled={disabled || loading} className="grid min-w-0 gap-2">
      <legend className="mb-1 text-sm font-medium">Supplies used</legend>
      <p className="text-xs text-muted-foreground">
        {loading
          ? "Loading supplies…"
          : "Deducted from stock each time a visit is marked Completed, at the branch of its paid bill or else the primary branch. Correcting the visit’s status puts them back."}
      </p>
      {lines.length ? (
        <ul className="grid gap-2">
          {lines.map(line => {
            const valid = validQuantity(line.quantity);
            return (
              <li key={line.variantId} className="flex items-center gap-2 rounded-lg border border-border/60 p-2.5">
                <span className="min-w-0 flex-1 text-sm">
                  <ItemText item={line} />
                  {line.active ? null : <span className="block text-xs text-amber-700 dark:text-amber-300">Inactive item · still deducted until removed</span>}
                </span>
                <Input id={quantityId(line.variantId)} className="w-20 shrink-0 tabular-nums" type="number" required min={1} step={1} inputMode="numeric"
                  value={line.quantity} disabled={!line.active} aria-label={`Quantity for ${itemName(line)}`}
                  aria-invalid={!valid || undefined} aria-describedby={valid ? undefined : QUANTITY_ERROR_ID}
                  onChange={event => setDraft(lines.map(row => row === line ? { ...row, quantity: event.target.value } : row))} />
                <span className="w-10 shrink-0 truncate text-xs text-muted-foreground">{unitName(line)}</span>
                <Button type="button" size="icon" variant="ghost" className="size-9 shrink-0" aria-label={`Remove ${itemName(line)}`}
                  onClick={() => setDraft(lines.filter(row => row !== line))}>
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {invalid ? <p id={QUANTITY_ERROR_ID} role="alert" className="text-xs text-destructive">Enter a whole quantity of at least 1.</p> : null}
      {full ? (
        <p className="text-xs text-muted-foreground">A service can use up to {SERVICE_SUPPLY_LIMIT} supplies. Remove one to add another.</p>
      ) : (
        <Button ref={addButton} type="button" size="sm" className="justify-self-start" variant="outline" onClick={() => setPicking(true)}>
          <Plus aria-hidden className="size-4" />Add supply
        </Button>
      )}
      {picking ? (
        <SupplyPicker
          added={new Set(lines.map(line => line.variantId))}
          onClose={() => setPicking(false)}
          onPick={item => {
            picked.current = item.variantId;
            setDraft([...lines, { ...item, active: true, quantity: "1" }]);
            setPicking(false);
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            const input = picked.current ? document.getElementById(quantityId(picked.current)) : null;
            picked.current = null;
            (input ?? addButton.current)?.focus();
            if (input instanceof HTMLInputElement) input.select();
          }}
        />
      ) : null}
    </fieldset>
  );
}
