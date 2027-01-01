import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { useDebounced } from "@/components/admin/admin-bulk";
import { EditorSheet, SheetForm } from "@/components/admin/marketing/MarketingBits";
import { Label } from "@/components/ui/label";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney, formatNumber } from "@/shared/format";
import { readPastedProducts } from "./product-paste";
import { barcodeHolder, createOperationKey, parseStockError, STOCK_MAX_LINES } from "./stock-format";
import { useStockDirtyGuard } from "./StockFormGuard";

/** Lines drawn: a list of thousands would only slow the page. */
const LINES_SHOWN = 200;
const keyOf = ({ name, barcode }: { name: string; barcode: string }) => `${name.toLowerCase()}\n${barcode}`;
const EXAMPLE = "Lemongrass balm\t290\tSpa\t8850123456789\nBeach towel\t450\tLinen";

/**
 * Products › Paste list: rows copied from a spreadsheet become drafts, which stay off sale until somebody puts them
 * on sale. A row that can't be added says why and stays in the list after the others are added, to fix or to leave.
 */
export function PasteProductsSheet({ branchId, onClose, onCloseAutoFocus, onAdded }: { branchId: Id<"branches">; onClose: () => void; onCloseAutoFocus: (event: Event) => void; 
  /** This many are added; `left` lines are still in the list, which stays open for them. */
  onAdded: (count: number, left: number) => void;
}) {
  const add = useMutation(api.commerce.stock.addProductDrafts);
  const categories = useQuery(api.commerce.stock.listCategories, { branchId });
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const settled = useDebounced(text, 250);
  const list = useMemo(() => readPastedProducts(settled), [settled]);
  const rows = list.products;
  /** Lines the shop already has, with what is in the way. The next ones take their place, so a long list goes in part by part. */
  const [had, setHad] = useState<ReadonlyMap<string, string>>(new Map());
  const taken = rows.filter((row) => !row.problem && !had.has(keyOf(row))).slice(0, STOCK_MAX_LINES);
  const known = useQuery(api.commerce.stock.pastedProducts, taken.length
    ? { branchId, rows: taken.map(({ name, barcode }) => ({ name, ...(barcode ? { barcode } : {}) })) } : "skip");
  const found = taken.flatMap((row, index): [string, string][] => {
    const answer = known?.[index];
    return answer?.nameTaken ? [[keyOf(row), "Already in Products"]] : answer?.barcodeOn ? [[keyOf(row), `Barcode is on ${answer.barcodeOn}`]] : [];
  });
  // Not while saving: what is being added is in Products a moment before the answer.
  if (found.length && !saving) setHad(new Map([...had, ...found]));
  const now = new Set(taken);
  const checked = rows.map((row) => ({ ...row, problem: row.problem ?? had.get(keyOf(row)) ?? (now.has(row) ? undefined : `Goes in after the first ${STOCK_MAX_LINES}`) }));
  const ready = checked.filter((row) => !row.problem);
  const leftOut = checked.length - ready.length;
  const checking = settled !== text || (taken.length > 0 && known === undefined) || categories === undefined;
  const isNew = (category: string) => category !== "" && categories !== undefined && !categories.some((row) => row.name.trim().toLowerCase() === category.toLowerCase());
  const { requestClose } = useStockDirtyGuard(text.trim() !== "", onClose, saving);
  // The same list sent again after a lost answer adds nothing twice.
  const sent = useRef({ list: "", key: "" });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || checking || !ready.length) return;
    const drafts = ready.map(({ name, price, category, barcode }) => ({ name, price, ...(category ? { category } : {}), ...(barcode ? { barcode } : {}) }));
    const fingerprint = JSON.stringify(drafts);
    if (sent.current.list !== fingerprint) sent.current = { list: fingerprint, key: createOperationKey("product-drafts") };
    setSaving(true);
    setError("");
    try {
      await add({ branchId, operationKey: sent.current.key, rows: drafts });
      if (leftOut) {
        setText(list.without(new Set(ready.map((row) => row.line))));
        setSaving(false);
      }
      onAdded(drafts.length, leftOut);
    } catch (cause) {
      const holder = barcodeHolder(cause);
      setError(holder ? `A barcode in this list is now on ${holder}.` : parseStockError(cause, "Could not add these products. Try again: nothing is added twice.").message);
      setSaving(false);
    }
  }

  return (
    <EditorSheet open wide onClose={requestClose} onCloseAutoFocus={onCloseAutoFocus} header={<>
      <SheetTitle>Paste a product list</SheetTitle>
      <SheetDescription>Copy the rows in your spreadsheet: name, price, category, barcode.</SheetDescription>
    </>}>
      <SheetForm onSubmit={submit} onCancel={requestClose} saving={saving} error={error} submitDisabled={checking || !ready.length}
        submitLabel={ready.length ? `Add ${ready.length} ${ready.length === 1 ? "draft" : "drafts"}` : "Add drafts"}
        footerSummary={leftOut ? <span role="status" className="text-sm">{leftOut} not ready</span> : undefined}>
        <div className="grid gap-1.5">
          <Label htmlFor="paste-products">Product list</Label>
          <Textarea id="paste-products" value={text} onChange={(event) => { setText(event.target.value); setError(""); }} rows={rows.length ? 4 : 8}
            placeholder={EXAMPLE} spellCheck={false} className="font-mono text-base sm:text-sm" />
        </div>
        {checked.length ? (
          <ul aria-label="Products in this list" className="divide-y divide-border border-y border-border text-sm">
            {checked.slice(0, LINES_SHOWN).map((row) => (
              <li key={row.line} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-2">
                <span className={row.problem ? "text-muted-foreground wrap-anywhere" : "font-medium wrap-anywhere"}>{row.name || `Line ${row.line}`}</span>
                <span className="text-right tabular-nums">{Number.isFinite(row.price) ? formatMoney(row.price) : "—"}</span>
                {row.problem ? <span className="col-span-2 text-xs font-medium text-destructive">{row.problem}</span> : (
                  <span className="col-span-2 text-xs text-muted-foreground wrap-anywhere">
                    {[row.category || "General", isNew(row.category) ? "new category" : "", row.barcode].filter(Boolean).join(" · ")}
                  </span>
                )}
              </li>
            ))}
            {checked.length > LINES_SHOWN ? <li className="py-2 text-muted-foreground">and {formatNumber(checked.length - LINES_SHOWN)} more lines</li> : null}
          </ul>
        ) : null}
        {ready.length ? <p className="text-xs text-muted-foreground">Drafts are not on sale yet. Check them under Draft, then put them on sale.</p> : null}
      </SheetForm>
    </EditorSheet>
  );
}
