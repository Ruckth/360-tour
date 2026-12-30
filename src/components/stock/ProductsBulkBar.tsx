import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { X } from "lucide-react";
import { useState } from "react";
import { pluralize } from "@/components/admin/admin-bulk";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import type { useToast } from "@/components/ui/toast";
import { barcodeHolder, parseStockError } from "./stock-format";
import type { CatalogueStatus } from "./stock-types";
import { useChangeUndo } from "./use-stock-undo";

type Product = FunctionReturnType<typeof api.commerce.stock.listProducts>["page"][number];
type Change = FunctionArgs<typeof api.commerce.stock.updateProducts>["change"];
/** The server takes this many products in one go. */
const PART = 10;
const parts = <Row,>(rows: readonly Row[], size: number) => Array.from({ length: Math.ceil(rows.length / size) }, (_, index) => rows.slice(index * size, (index + 1) * size));

/** One bar for the ticked products: move them to a category, archive them, put drafts on sale or bring them back. */
export function ProductsBulkBar({ branchId, branchName, status, products, allSelected, onToggleAll, show, fail, onDone, onClose }: {
  branchId: Id<"branches">; branchName: string; status: CatalogueStatus; products: readonly Product[];
  allSelected: boolean; onToggleAll: () => void;
  show: ReturnType<typeof useToast>["show"]; fail: (message: string) => void;
  /** The change is saved: nothing stays ticked. */
  onDone: () => void; onClose: () => void;
}) {
  const client = useConvex();
  const confirm = useConfirm();
  const undoChange = useChangeUndo();
  const update = useMutation(api.commerce.stock.updateProducts);
  const categories = useQuery(api.commerce.stock.listCategories, { branchId });
  const [busy, setBusy] = useState("");
  const none = products.length === 0 || busy !== "";

  /** Sends the change in parts; `saved` hears how many products are done after each. */
  async function send(rows: readonly { _id: Id<"products">; revision: number }[], change: Change, saved?: (count: number) => void) {
    for (const [index, part] of parts(rows, PART).entries()) {
      await update({ branchId, products: part.map((row) => ({ productId: row._id, expectedRevision: row.revision })), change });
      saved?.(index * PART + part.length);
    }
  }

  async function run(label: string, work: (saved: (count: number) => void) => Promise<void>) {
    if (busy) return;
    setBusy(label);
    let done = 0;
    try {
      await work((count) => { done = count; });
    } catch (cause) {
      const holder = barcodeHolder(cause);
      fail(`${done ? `${done} of ${products.length} are done. ` : ""}${holder ? `A barcode of one of them is now on ${holder}.` : parseStockError(cause, "Could not change these products. Try again.").message}`);
    } finally {
      setBusy("");
    }
  }

  /** What still uses a product, in words; empty when nothing does. */
  async function uses(product: Product) {
    const args = { branchId, productId: product._id };
    const [here, waiting, drafts] = await Promise.all([
      client.query(api.commerce.stock.productArchiveImpact, args),
      client.query(api.commerce.stock.productArchiveWaiting, args),
      client.query(api.commerce.stock.productArchiveUnissued, args),
    ]);
    const found = [
      here.hasStock ? `${here.onHand} on hand` : "",
      here.openOrders ? pluralize(here.openOrders, "open order") : "",
      here.hasReservations ? "held for customers" : "",
      waiting.heldDelivery ? "a held delivery" : "",
      waiting.requested ? "a purchase request" : "",
      waiting.counting ? "an open count" : "",
      drafts.unissued ? "an unsent order or transfer" : "",
    ].filter(Boolean);
    if (!found.length && (waiting.unchecked || drafts.unchecked || here.partialVariants)) return "too much history to check";
    return found.join(" · ") || (here.inUse || waiting.waiting ? "used at another branch" : "");
  }

  const archive = () => run("Checking", async (saved) => {
    const used: { name: string; use: string }[] = [];
    for (const part of parts(products, 5)) {
      for (const [index, use] of (await Promise.all(part.map(uses))).entries()) if (use) used.push({ name: part[index].name, use });
    }
    const free = products.length - used.length;
    const agreed = await confirm({
      title: `Archive ${pluralize(products.length, "product")}?`,
      description: used.length ? (
        <>
          <span className="block">{used.length === 1 ? "One is" : `${used.length} are`} still in use at {branchName} or elsewhere:</span>
          <span role="list" className="mt-2 grid max-h-60 gap-1.5 overflow-y-auto">
            {used.map((row) => (
              <span role="listitem" key={row.name + row.use} className="grid"><span className="font-medium text-foreground wrap-anywhere">{row.name}</span><span className="text-xs">{row.use}</span></span>
            ))}
          </span>
          {free ? <span className="mt-2 block">The other {free === 1 ? "one has" : `${free} have`} no stock or orders.</span> : null}
        </>
      ) : "None of them has stock or orders. They leave the sale lists and keep their history.",
      confirmLabel: used.length ? "Archive anyway" : `Archive ${products.length}`,
      destructive: true,
    });
    if (!agreed) return;
    await send(products, { kind: "archive" }, saved);
    // Restore puts a product on sale, so a draft's archive is not offered back that way.
    const undo = status === "active" ? undoChange(() => send(products.map((row) => ({ ...row, revision: row.revision + 1 })), { kind: "restore" })) : undefined;
    onDone();
    show(`Archived ${pluralize(products.length, "product")}.`, undo);
  });

  const move = (categoryId: Id<"productCategories">, name: string) => run("Moving", async (saved) => {
    const moved = products.filter((row) => row.categoryId !== categoryId);
    if (moved.length) await send(moved, { kind: "category", categoryId }, saved);
    onDone();
    show(`${pluralize(products.length, "product")} in ${name}.`, moved.length ? undoChange(async () => {
      for (const from of new Set(moved.map((row) => row.categoryId))) {
        await send(moved.filter((row) => row.categoryId === from).map((row) => ({ ...row, revision: row.revision + 1 })), { kind: "category", categoryId: from });
      }
    }) : undefined);
  });

  const putBack = (kind: "sell" | "restore") => run("Saving", async (saved) => {
    await send(products, { kind }, saved);
    onDone();
    show(kind === "sell" ? `${pluralize(products.length, "product")} on sale.` : `Restored ${pluralize(products.length, "product")}.`);
  });

  const button = "max-sm:min-h-11 pointer-coarse:min-h-11";
  return (
    <StickyActionBar role="toolbar" aria-label="Actions for selected products" className="gap-1 px-3 py-1.5 sm:bottom-2">
      <span role="status" className="text-sm font-medium max-sm:px-1">{busy ? `${busy}…` : `${products.length} selected`}</span>
      <Button type="button" variant="ghost" size="sm" className={button} disabled={busy !== ""} onClick={onToggleAll}>{allSelected ? "None" : "All"}</Button>
      <span className="ml-auto flex flex-wrap items-center justify-end gap-1">
        {status === "archived" ? null : (
          <Select value="" disabled={none || !categories?.length} onValueChange={(id) => {
            const category = categories?.find((row) => row._id === id);
            if (category) void move(category._id, category.name);
          }}>
            <SelectTrigger aria-label="Move to a category" className="min-h-11 w-auto border-0 bg-transparent font-medium shadow-none"><SelectValue placeholder="Category" /></SelectTrigger>
            <SelectContent>{categories?.map((row) => <SelectItem key={row._id} value={row._id}>{row.name}</SelectItem>)}</SelectContent>
          </Select>
        )}
        {status === "active" ? (
          <Button type="button" variant="ghost" size="sm" className={`${button} text-destructive`} disabled={none} onClick={() => void archive()}>Archive</Button>
        ) : status === "draft" ? (
          <>
            <Button type="button" variant="ghost" size="sm" className={button} disabled={none} onClick={() => void putBack("sell")}>Put on sale</Button>
            <MoreMenu label="More for the selected products" items={[{ label: "Archive", destructive: true, disabled: none, onSelect: () => void archive() }]} />
          </>
        ) : (
          <Button type="button" variant="ghost" size="sm" className={button} disabled={none} onClick={() => void putBack("restore")}>Restore</Button>
        )}
        <Button type="button" size="icon" variant="ghost" aria-label="Done selecting" title="Done selecting" className="size-11 shrink-0" onClick={onClose}><X aria-hidden className="size-4" /></Button>
      </span>
    </StickyActionBar>
  );
}
