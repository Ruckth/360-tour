import { useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Callout, EditorSheet, FieldError, NumberField, SheetForm } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoreMenu } from "@/components/ui/more-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { parseMoneyInput } from "@/lib/money-input";
import { MAX_MONEY } from "convex/shared/money";
import { normalizeBarcode } from "convex/shared/commerce/barcode";
import { BarcodeField } from "./scan/BarcodeField";
import { useScanTarget } from "./scan/use-scan-target";
import { useStockDirtyGuard } from "./StockFormGuard";
import { describePack, formatUnits, parsePackFields, unitName } from "./purchase-pack";
import { barcodeHolder, CATALOGUE_STATUS_META, parseStockError, STOCK_MAX_LINES } from "./stock-format";
import { useTranslations } from "use-intl";
import { RangePriceFields } from "@/components/pricing/RangePriceFields";
import { formatMoney } from "@/shared/format";
import { assertRangedPrice, type RangedPrice } from "convex/shared/rangedPrice";
import { reviewProductDraft, type ProductDraft, type VariantDraft } from "./stock-product-draft";
import type { CatalogueStatus } from "./stock-types";
import { RecordSteps } from "@/components/admin/RecordSteps";

type VatProfile = FunctionArgs<typeof api.commerce.stock.saveProduct>["vatProfile"];
type CategoryRow = FunctionReturnType<typeof api.commerce.stock.listCategories>[number];
type ProductDetail = FunctionReturnType<typeof api.commerce.stock.getProduct>;

let draftKeySeq = 0;
const nextDraftKey = () => `v-${++draftKeySeq}`;
/** The category the server gives a product saved without one (it makes it when there is none yet). */
const DEFAULT_CATEGORY = "General";

/** An unsaved product: its one variant has everything blank but the label it starts with. */
function blankDraft(categoryId: string, vatProfile: VatProfile): ProductDraft {
  return { name: "", categoryId, vatProfile, variants: [{ key: nextDraftKey(), label: "Standard", sku: "", barcode: "", priceBaht: "", status: "active" }] };
}

function productDraft(detail: NonNullable<ProductDetail>): ProductDraft {
  return {
    name: detail.product.name,
    categoryId: detail.product.categoryId ?? "",
    vatProfile: detail.product.vatProfile,
    variants: detail.variants.map((variant) => ({
      key: variant._id,
      variantId: variant._id,
      label: variant.label,
      sku: variant.sku ?? "",
      barcode: normalizeBarcode(variant.barcode),
      stockUnit: variant.stockUnit ?? "",
      packLabel: variant.purchasePack?.label ?? "",
      packSize: variant.purchasePack ? String(variant.purchasePack.size) : "",
      rangedPrice: variant.rangedPrice,
      priceBaht: (variant.price / 100).toString(),
      status: variant.status,
    })),
  };
}

export function ProductEditorSheet({
  branchId,
  productId,
  onClose,
  onCloseAutoFocus,
  onSaved,
  onAdded,
  nextId,
  previousId,
  onStep,
  onNext,
}: {
  branchId: Id<"branches">;
  productId?: Id<"products">;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onSaved: (productId: Id<"products">) => void;
  /** A product was created and the sheet stays open for the next one. */
  onAdded?: (productId: Id<"products">) => void;
  /** The product after this one in the list it was opened from: Save and next opens it here. */
  nextId?: Id<"products">;
  previousId?: Id<"products">;
  /** The arrows: another product of the list, nothing saved on the way. */
  onStep?: (productId: Id<"products">) => void;
  onNext?: (productId: Id<"products">) => void;
}) {
  // Read ahead, so the next product is there when this one is saved.
  useQuery(api.commerce.stock.getProduct, nextId ? { branchId, productId: nextId } : "skip");
  useQuery(api.commerce.stock.getProduct, previousId ? { branchId, productId: previousId } : "skip");
  const detail = useQuery(api.commerce.stock.getProduct, productId ? { branchId, productId } : "skip");
  const categories = useQuery(api.commerce.stock.listCategories, { branchId });

  // The form starts from both: a new product is put in the default category.
  if ((productId && detail === undefined) || categories === undefined) {
    return (
      <EditorSheet open wide onCloseAutoFocus={onCloseAutoFocus} onClose={onClose} header={<SheetTitle>{productId ? "Loading product…" : "New product"}</SheetTitle>}>
        <div className="p-6">
          <SkeletonRows label="Loading product" rows={4} />
        </div>
      </EditorSheet>
    );
  }

  return (
    <ProductEditorForm
      key={productId ? "edit" : "new"}
      branchId={branchId}
      detail={detail ?? null}
      categories={categories}
      onCloseAutoFocus={onCloseAutoFocus}
      onClose={onClose}
      onSaved={onSaved}
      onAdded={onAdded}
      onNext={nextId && onNext ? () => onNext(nextId) : undefined}
      steps={productId && onStep ? <RecordSteps what="product" onPrevious={previousId ? () => onStep(previousId) : undefined} onNext={nextId ? () => onStep(nextId) : undefined} /> : null}
    />
  );
}

function ProductEditorForm({
  branchId,
  detail,
  categories,
  onClose,
  onCloseAutoFocus,
  onSaved,
  onAdded,
  onNext,
  steps,
}: {
  branchId: Id<"branches">;
  detail: ProductDetail;
  categories: readonly CategoryRow[];
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onSaved: (productId: Id<"products">) => void;
  onAdded?: (productId: Id<"products">) => void;
  onNext?: () => void;
  steps?: ReactNode;
}) {
  const t = useTranslations("Commerce.range");
  const productsT = useTranslations("Commerce.stock.products");
  const scanT = useTranslations("Commerce.stock.scan");
  // No scan is taken here but by a barcode box. This keeps a scanner's digits out of the price boxes and its Enter from saving.
  const scanGuard = useScanTarget({});
  const saveProduct = useMutation(api.commerce.stock.saveProduct);
  const [reviewed, setReviewed] = useState(() => ({
    revision: detail?.product.revision,
    draft: detail ? productDraft(detail) : blankDraft(categories.find(category => category.name === DEFAULT_CATEGORY)?._id ?? "", "standard"),
  }));
  const [name, setName] = useState(reviewed.draft.name);
  const [categoryId, setCategoryId] = useState<string>(reviewed.draft.categoryId);
  const [vatProfile, setVatProfile] = useState<VatProfile>(reviewed.draft.vatProfile);
  const confirm = useConfirm();
  // A new product with one variant asks for its name, SKU and price; everything else has a default and sits under More.
  const [moreOpen, setMoreOpen] = useState(false);
  const [variants, setVariants] = useState<VariantDraft[]>(reviewed.draft.variants);
  const [expandedVariants, setExpandedVariants] = useState<Set<string>>(() => new Set(detail && variants.length === 1 ? [variants[0].key] : []));
  const submitting = useRef(false);
  function toggleVariant(key: string) {
    setExpandedVariants(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  /** The name of the product just created, while the sheet waits for the next one. */
  const [added, setAdded] = useState("");
  /** The name of the product Save and next just saved. */
  const [passed, setPassed] = useState("");
  const [variantErrors, setVariantErrors] = useState<Record<string, string>>({});
  const [latestChoices, setLatestChoices] = useState<{ revision: number; keys: Set<string> }>();

  // Save and next moved the sheet to another product: the form starts again from that one.
  const [shownId, setShownId] = useState(detail?.product._id);
  if (detail && shownId !== detail.product._id) {
    const draft = productDraft(detail);
    setShownId(detail.product._id);
    setReviewed({ revision: detail.product.revision, draft });
    setName(draft.name);
    setCategoryId(draft.categoryId);
    setVatProfile(draft.vatProfile);
    setVariants(draft.variants);
    setExpandedVariants(new Set(draft.variants.length === 1 ? [draft.variants[0].key] : []));
    setVariantErrors({});
    setLatestChoices(undefined);
    setError("");
  }
  const focusedId = useRef(shownId);
  useEffect(() => {
    if (focusedId.current === shownId) return;
    focusedId.current = shownId;
    document.getElementById("prod-name")?.focus();
  }, [shownId]);

  const currentDraft: ProductDraft = { name, categoryId, vatProfile, variants };
  const isDraft = detail?.product.status === "draft";
  const isDirty = JSON.stringify(currentDraft) !== JSON.stringify(reviewed.draft);
  const { requestClose } = useStockDirtyGuard(isDirty, onClose, saving);

  const liveRevision = detail?.product.revision;
  const liveDraft = detail && liveRevision !== reviewed.revision ? productDraft(detail) : null;
  const useLatest = latestChoices && latestChoices.revision === liveRevision ? latestChoices.keys : new Set<string>();
  const review = liveDraft ? reviewProductDraft(reviewed.draft, liveDraft, currentDraft, useLatest, scanT("label")) : null;

  function applyReview(next: ProductDraft) {
    if (!liveDraft || liveRevision === undefined) return;
    setName(next.name);
    setCategoryId(next.categoryId);
    setVatProfile(next.vatProfile);
    setVariants(next.variants);
    setReviewed({ revision: liveRevision, draft: liveDraft });
    setLatestChoices(undefined);
    setVariantErrors({});
    setError("");
  }

  function updateVariant(index: number, patch: Partial<VariantDraft>) {
    const key = variants[index]?.key;
    setVariants((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
    // Editing the row answers its error; saving checks it again.
    setVariantErrors((current) => {
      if (!key || !current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function addVariant() {
    if (variants.length >= STOCK_MAX_LINES) return;
    setVariants((current) => [
      ...current,
      { key: nextDraftKey(), label: "", sku: "", barcode: "", priceBaht: "", status: "active" },
    ]);
  }

  function removeVariant(index: number) {
    setVariants((current) => current.filter((_, i) => i !== index));
  }

  function startNext() {
    const fresh = blankDraft(categoryId, vatProfile);
    setReviewed({ revision: undefined, draft: fresh });
    setName("");
    setVariants(fresh.variants);
    setVariantErrors({});
    setExpandedVariants(new Set());
    setAdded(name.trim());
    setSaving(false);
    requestAnimationFrame(() => document.getElementById("prod-name")?.focus());
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void save("close");
  }

  async function save(then: "close" | "another" | "next") {
    if (submitting.current) return;
    // Nothing typed here: on to the next one. A draft still goes on sale.
    if (then === "next" && !isDirty && !isDraft) {
      setPassed("");
      onNext?.();
      return;
    }
    setError("");
    const nextVariantErrors: Record<string, string> = {};

    if (!name.trim()) {
      setError("Enter a product name.");
      document.getElementById("prod-name")?.focus();
      return;
    }

    const payloadVariants: {
      variantId?: Id<"productVariants">;
      label: string;
      sku?: string;
      barcode?: string | null;
      stockUnit: string | null;
      purchasePack: { label: string; size: number } | null;
      price: number;
      rangedPrice?: RangedPrice;
      status?: CatalogueStatus;
    }[] = [];

    let firstInvalidId: string | undefined;
    for (const row of variants) {
      if (!row.label.trim()) {
        nextVariantErrors[row.key] = "Variant label is required.";
        firstInvalidId ??= `var-label-${row.key}`;
        continue;
      }
      if (row.rangedPrice) {
        try { assertRangedPrice(row.rangedPrice); }
        catch {
          nextVariantErrors[row.key] = t("invalidPrice");
          firstInvalidId ??= `var-label-${row.key}`;
          continue;
        }
      }
      const price = row.rangedPrice?.minimum ?? parseMoneyInput(row.priceBaht);
      if (!Number.isFinite(price) || price > MAX_MONEY) {
        nextVariantErrors[row.key] = price > MAX_MONEY
          ? `Amount cannot exceed ${formatMoney(MAX_MONEY)}.`
          : row.priceBaht.trim() ? "Enter a valid THB amount with up to 2 decimal places." : "Enter a selling price in THB.";
        firstInvalidId ??= `var-price-${row.key}`;
        continue;
      }
      const pack = parsePackFields(row.packLabel ?? "", row.packSize ?? "");
      if (!pack.ok) {
        nextVariantErrors[row.key] = pack.error;
        firstInvalidId ??= `var-pack-${pack.field}-${row.key}`;
        continue;
      }
      payloadVariants.push({
        stockUnit: row.stockUnit?.trim() || null,
        purchasePack: pack.pack,
        ...(row.variantId ? { variantId: row.variantId } : {}),
        label: row.label.trim(),
        ...(row.sku.trim() ? { sku: row.sku.trim() } : {}),
        // Sent only when changed here: a barcode saved untidy or shared long ago is left as it is.
        ...(normalizeBarcode(row.barcode) !== (reviewed.draft.variants.find(original => original.key === row.key)?.barcode ?? "")
          ? { barcode: normalizeBarcode(row.barcode) || null } : {}),
        price, rangedPrice: row.rangedPrice,
        status: row.status,
      });
    }

    setVariantErrors(nextVariantErrors);
    if (firstInvalidId) {
      setExpandedVariants(current => new Set([...current, ...Object.keys(nextVariantErrors)]));
      if (!firstInvalidId.startsWith("var-price-")) setMoreOpen(true);
      requestAnimationFrame(() => document.getElementById(firstInvalidId)?.focus());
      return;
    }
    if (payloadVariants.length > STOCK_MAX_LINES) {
      setError(`Keep at most ${STOCK_MAX_LINES} variants. Remove any extra variants added in this draft.`);
      return;
    }
    if (!payloadVariants.some((v) => v.status === "active")) {
      setError("Keep at least one active sellable variant or archive the product.");
      return;
    }
    if (liveDraft) {
      setError("This product changed elsewhere while editing. Review the updated revision above before saving.");
      return;
    }

    submitting.current = true;
    const archived = variants.filter(row => row.status === "archived" &&
      reviewed.draft.variants.find(original => original.key === row.key)?.status !== "archived");
    if (archived.length && !await confirm({
      title: "Archive these variants?",
      description: (
        <>
          <span className="block">Saving will archive these variants and remove them from new purchases.</span>
          <span className="mt-2 block">{archived.map(row => row.sku ? `${row.label} (${row.sku})` : row.label).join(", ")}</span>
        </>
      ),
      confirmLabel: "Archive variants and save",
      destructive: true,
    })) {
      submitting.current = false;
      return;
    }
    setSaving(true);
    try {
      const id = await saveProduct({
        branchId,
        ...(detail ? { productId: detail.product._id, expectedRevision: reviewed.revision ?? detail.product.revision } : {}),
        ...(categoryId ? { categoryId: categoryId as Id<"productCategories"> } : {}),
        name: name.trim(),
        vatProfile,
        variants: payloadVariants,
      });
      if (then === "another") {
        onAdded?.(id);
        startNext();
      } else if (then === "next" && onNext) {
        setPassed(name.trim());
        setSaving(false);
        onNext();
      } else onSaved(id);
    } catch (cause) {
      const holder = barcodeHolder(cause);
      setError(holder ? scanT("add.duplicate", { item: holder })
        : parseStockError(cause, "Could not save this product. Check the fields and try again.").message);
      setSaving(false);
    } finally {
      submitting.current = false;
    }
  }

  const single = !detail && variants.length === 1 && variants[0].status === "active" ? variants[0] : null;
  const categoryAndVat = (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor="prod-category">Category</Label>
        <Select value={categoryId} onValueChange={setCategoryId}>
          <SelectTrigger id="prod-category">
            <SelectValue placeholder={DEFAULT_CATEGORY} />
          </SelectTrigger>
          <SelectContent>
            {categories.map((cat) => (
              <SelectItem key={cat._id} value={cat._id}>
                {cat.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="prod-vat">VAT profile</Label>
        <Select value={vatProfile} onValueChange={(v) => setVatProfile(v as VatProfile)}>
          <SelectTrigger id="prod-vat">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="standard">Standard VAT</SelectItem>
            <SelectItem value="exempt">VAT exempt</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </>
  );

  return (
    <EditorSheet
      open
      wide
      onClose={requestClose}
      onCloseAutoFocus={onCloseAutoFocus}
      header={
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <SheetTitle>{detail ? `Edit ${detail.product.name}` : "New product"}</SheetTitle>
            <SheetDescription>
              Set product details, VAT profile, and sellable variants (up to {STOCK_MAX_LINES}).
            </SheetDescription>
          </div>
          {steps}
        </div>
      }
    >
      {/* No stock is posted here, so a typed Enter saves; a scanner's still doesn't. */}
      <div className="contents" data-enter-submits>
      <SheetForm
        onSubmit={handleSubmit}
        onCancel={requestClose}
        saving={saving}
        error={error}
        submitLabel={isDraft ? "Save and put on sale" : detail ? "Save product" : "Create product"}
        footerSummary={detail ? onNext && (
          <Button type="button" variant="ghost" disabled={saving} className="max-sm:min-h-11 pointer-coarse:h-11" onClick={() => void save("next")}>
            {isDraft ? "Put on sale and next" : "Save and next"}
          </Button>
        ) : (
          <Button type="button" variant="outline" disabled={saving} className="max-sm:min-h-11 pointer-coarse:h-11" onClick={() => void save("another")}>
            Create and add another
          </Button>
        )}
      >
        {scanGuard.marker}
        {added ? <p role="status" className="text-sm font-medium">Created “{added}”. Add the next one.</p> : null}
        {passed ? <p role="status" className="text-sm font-medium">Saved “{passed}”.</p> : null}
        {review && liveDraft && liveRevision !== undefined ? (
          <Callout tone="warning" title="Review changed fields">
            <p>Revision {reviewed.revision} → {liveRevision}. The review includes new saved values and keeps your draft edits.</p>
            {review.changes.length ? (
              <ul className="mt-2 grid gap-2 text-xs">
                {review.changes.map((change) => {
                  const formatValue = (value: string) => change.key === "category"
                    ? categories.find((category) => category._id === value)?.name ?? (value || DEFAULT_CATEGORY)
                    : value || "—";
                  return (
                    <li key={change.key}>
                      <strong>{change.label}</strong>
                      <p>Opened {formatValue(change.opened)} · Latest {formatValue(change.latest)} · Your draft {formatValue(change.draft)}</p>
                      {change.conflict ? (
                        <label className="mt-1 flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={useLatest.has(change.key)}
                            onChange={(event) => {
                              const keys = new Set(useLatest);
                              if (event.target.checked) keys.add(change.key);
                              else keys.delete(change.key);
                              setLatestChoices({ revision: liveRevision, keys });
                            }}
                          />
                          Use latest {change.label}
                        </label>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={() => applyReview(review.merged)}>Apply review</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => applyReview(liveDraft)}>Reload live values</Button>
            </div>
          </Callout>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="prod-name">Product name</Label>
            <Input
              id="prod-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Organic Massage Oil"
            />
          </div>

          {single ? (
            <SkuPriceFields row={single} error={variantErrors[single.key]} onChange={patch => updateVariant(0, patch)} />
          ) : categoryAndVat}
        </div>

        {single ? (
          <Disclosure label={productsT("more")} hint={productsT("moreHint")} open={moreOpen} onOpenChange={setMoreOpen} contentClassName="grid gap-4 pt-1">
            <div className="grid gap-4 sm:grid-cols-2">
              {categoryAndVat}
              <div className="grid gap-1.5">
                <Label htmlFor={`var-label-${single.key}`}>Variant label</Label>
                <Input id={`var-label-${single.key}`} value={single.label} onChange={event => updateVariant(0, { label: event.target.value })} />
              </div>
              <div className="sm:col-span-2 sm:max-w-sm">
                <BarcodeField id={`var-barcode-${single.key}`} value={single.barcode ?? ""} onChange={barcode => updateVariant(0, { barcode })} />
              </div>
            </div>
            <div>
              <PackFields row={single} error={variantErrors[single.key]} onChange={patch => updateVariant(0, patch)} />
              <RangePriceFields currency="THB" showPackageReferenceHint fixedAmount={parseMoneyInput(single.priceBaht)} value={single.rangedPrice}
                onChange={rangedPrice => updateVariant(0, { rangedPrice })} />
            </div>
            <Button type="button" variant="outline" size="sm" className="justify-self-start pointer-coarse:h-11" onClick={addVariant}>
              <Plus aria-hidden className="size-4" />
              Add variant
            </Button>
          </Disclosure>
        ) : <section aria-label="Variants" className="grid gap-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Sellable variants ({variants.length}/{STOCK_MAX_LINES})
              </h3>
              <p className="text-xs text-muted-foreground">
                {productsT("variantsHint")}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={variants.length >= STOCK_MAX_LINES}
              onClick={addVariant}
            >
              <Plus aria-hidden className="size-4" />
              Add variant
            </Button>
          </div>

          <table className="block w-full sm:table sm:table-fixed">
            <thead className="hidden text-left text-xs text-muted-foreground sm:table-header-group">
              <tr>
                <th scope="col" className="pb-1">Label</th>
                <th scope="col" className="pb-1">SKU</th>
                <th scope="col" className="w-24 pb-1">Price</th>
                <th scope="col" className="w-28 pb-1">Status</th>
                <th scope="col" className="w-12 pb-1"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="grid gap-2 sm:table-row-group">
              {variants.map((row, index) => {
                const label = [row.label || `Variant ${index + 1}`, row.sku].filter(Boolean).join(" · ");
                const expanded = expandedVariants.has(row.key);
                const archived = row.status === "archived";
                // The only variant is simply open: nothing to fold it away from.
                const alone = variants.length === 1 && !archived;
                const collapsible = !alone && (Boolean(row.variantId) || archived);
                const error = variantErrors[row.key];
                return (
                  <VariantEditorRows key={row.key} {...{ row, label, expanded, archived, collapsible, alone, error }}
                    canRemove={!row.variantId && variants.length > 1}
                    onToggle={() => toggleVariant(row.key)}
                    index={index}
                    onChange={patch => updateVariant(index, patch)}
                    onRemove={() => removeVariant(index)}
                  />
                );
              })}
            </tbody>
          </table>
        </section>}
      </SheetForm>
      </div>
    </EditorSheet>
  );
}

/** The SKU and price of a new product's one variant, beside its name. */
function SkuPriceFields({ row, error, onChange }: { row: VariantDraft; error: string | undefined; onChange: (patch: Partial<VariantDraft>) => void }) {
  const shown = error && !isPackError(row, error) ? error : undefined;
  return (
    <>
      <div className="grid content-start gap-1.5">
        <Label htmlFor={`var-sku-${row.key}`}>SKU (optional)</Label>
        <Input id={`var-sku-${row.key}`} value={row.sku} onChange={event => onChange({ sku: event.target.value })} />
      </div>
      <div className="grid content-start gap-1.5">
        <Label htmlFor={`var-price-${row.key}`}>Price (THB)</Label>
        {row.rangedPrice
          ? <span className="flex min-h-9 items-center tabular-nums">{formatMoney(row.rangedPrice.minimum)}–{formatMoney(row.rangedPrice.maximum)}</span>
          : <NumberField id={`var-price-${row.key}`} prefix="฿" inputMode="decimal" value={row.priceBaht}
              aria-invalid={shown ? true : undefined} aria-describedby={shown ? `var-err-${row.key}` : undefined}
              onChange={event => onChange({ priceBaht: event.target.value })} />}
      </div>
      {shown ? <div className="sm:col-span-2"><FieldError id={`var-err-${row.key}`}>{shown}</FieldError></div> : null}
    </>
  );
}

function VariantEditorRows({
  row, label, expanded, archived, collapsible, alone, error, canRemove, index, onToggle, onChange, onRemove,
}: {
  row: VariantDraft;
  label: string;
  expanded: boolean;
  alone: boolean;
  archived: boolean;
  collapsible: boolean;
  error: string | undefined;
  canRemove: boolean;
  index: number;
  onToggle: () => void;
  onChange: (patch: Partial<VariantDraft>) => void;
  onRemove: () => void;
}) {
  const cell = "grid min-w-0 gap-1 sm:table-cell sm:py-1 sm:pr-2";
  return (
    <>
      {collapsible ? (
        <tr className={cn("block", archived ? "text-muted-foreground sm:table-row" : "sm:hidden")}>
          <td colSpan={5} className="block sm:table-cell">
            <button type="button" aria-expanded={expanded} onClick={onToggle}
              className="min-h-11 w-full rounded border border-border px-3 text-left text-sm font-medium">
              {label} · {CATALOGUE_STATUS_META[row.status].label} · {row.rangedPrice ? `${formatMoney(row.rangedPrice.minimum)}–${formatMoney(row.rangedPrice.maximum)}` : row.priceBaht ? `฿${row.priceBaht}` : "No price"}
            </button>
          </td>
        </tr>
      ) : null}
      <tr className={cn(
        "grid gap-2 sm:border-0 sm:p-0",
        !alone && "rounded-lg border border-border p-3",
        collapsible && !expanded && "hidden",
        archived ? expanded && "sm:table-row" : "sm:table-row",
      )}>
        <td className={cell}>
          <Label className="sm:sr-only" htmlFor={`var-label-${row.key}`}>Variant label</Label>
          <Input id={`var-label-${row.key}`} value={row.label} onChange={event => onChange({ label: event.target.value })} />
        </td>
        <td className={cell}>
          <Label className="sm:sr-only" htmlFor={`var-sku-${row.key}`}>SKU (optional)</Label>
          <Input id={`var-sku-${row.key}`} value={row.sku} onChange={event => onChange({ sku: event.target.value })} />
        </td>
        <td className={cell}>
          <Label className="sm:sr-only" htmlFor={`var-price-${row.key}`}>Price (THB)</Label>
          {!row.rangedPrice && <NumberField id={`var-price-${row.key}`} prefix="฿" inputMode="decimal" value={row.priceBaht}
            onChange={event => onChange({ priceBaht: event.target.value })} />}
          {row.rangedPrice && <span className="tabular-nums">{formatMoney(row.rangedPrice.minimum)}–{formatMoney(row.rangedPrice.maximum)}</span>}
        </td>
        <td className={cell}>
          <Select value={row.status} onValueChange={value => onChange({ status: value as CatalogueStatus })}>
            <SelectTrigger aria-label={`Status for ${label}, row ${index + 1}`} className="min-h-11 w-full text-xs">
              <SelectValue>{CATALOGUE_STATUS_META[row.status].label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              {row.status === "draft" && <SelectItem value="draft" disabled>Draft</SelectItem>}
              <SelectItem value="archived">Archive variant</SelectItem>
            </SelectContent>
          </Select>
        </td>
        <td className={cell}>
          {canRemove ? <MoreMenu label={`Actions for ${label}`} items={[{ label: "Remove", onSelect: onRemove }]} /> : null}
        </td>
      </tr>
      <tr className={cn("block", collapsible && !expanded && "hidden", archived ? expanded && "sm:table-row" : "sm:table-row")}>
        <td colSpan={5} className="block py-2 sm:table-cell">
          <div className="mb-3 sm:max-w-sm">
            <BarcodeField id={`var-barcode-${row.key}`} value={row.barcode ?? ""} onChange={barcode => onChange({ barcode })} />
          </div>
          <PackFields row={row} error={error} onChange={onChange} />
          <RangePriceFields currency="THB" showPackageReferenceHint fixedAmount={parseMoneyInput(row.priceBaht)} value={row.rangedPrice}
            onChange={rangedPrice => onChange({ rangedPrice })} />
        </td>
      </tr>
      {error && !isPackError(row, error) ? <tr className="block sm:table-row"><td colSpan={5}><FieldError id={`var-err-${row.key}`}>{error}</FieldError></td></tr> : null}
    </>
  );
}

/** The save refused this row's pack fields; PackFields shows that error beside them. */
function isPackError(row: VariantDraft, error: string) {
  const pack = parsePackFields(row.packLabel ?? "", row.packSize ?? "");
  return !pack.ok && pack.error === error;
}

/** "Count in [ml] · Buy as [Bottle] of [500] ml", with a live example of what one order adds to stock. */
function PackFields({ row, error, onChange }: { row: VariantDraft; error: string | undefined; onChange: (patch: Partial<VariantDraft>) => void }) {
  const unit = { stockUnit: row.stockUnit?.trim() || undefined };
  const pack = parsePackFields(row.packLabel ?? "", row.packSize ?? "");
  const invalid = !pack.ok && pack.error === error ? pack : undefined;
  const hintId = `var-pack-hint-${row.key}`;
  const errorId = `var-pack-err-${row.key}`;
  const describedBy = invalid ? `${hintId} ${errorId}` : hintId;
  const word = "font-normal text-muted-foreground";
  return (
    <fieldset className="mb-3 grid min-w-0 gap-2">
      <legend className="mb-2 text-sm font-medium leading-none text-foreground">
        Stock unit and purchase pack <span className="font-normal text-muted-foreground">(optional)</span>
      </legend>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm">
        <Label htmlFor={`var-unit-${row.key}`} className={word}>Count in</Label>
        <Input id={`var-unit-${row.key}`} className="w-24" maxLength={24} placeholder="e.g. ml" value={row.stockUnit ?? ""}
          aria-describedby={hintId} onChange={event => onChange({ stockUnit: event.target.value })} />
        <span aria-hidden className="text-muted-foreground">·</span>
        <Label htmlFor={`var-pack-label-${row.key}`} className={word}>Buy as</Label>
        <Input id={`var-pack-label-${row.key}`} className="w-32" maxLength={40} placeholder="e.g. Bottle" value={row.packLabel ?? ""}
          aria-invalid={invalid?.field === "label" ? true : undefined} aria-describedby={describedBy}
          onChange={event => onChange({ packLabel: event.target.value })} />
        <span aria-hidden className="text-muted-foreground">of</span>
        <div className="w-24">
          <NumberField id={`var-pack-size-${row.key}`} aria-label="Stock units per pack" placeholder="e.g. 500" value={row.packSize ?? ""}
            aria-invalid={invalid?.field === "size" ? true : undefined} aria-describedby={describedBy}
            onChange={event => onChange({ packSize: event.target.value })} />
        </div>
        <span className="text-muted-foreground">{unitName(unit)}</span>
      </div>
      <p id={hintId} className="text-xs text-muted-foreground">
        {pack.ok && pack.pack
          ? `${describePack(pack.pack, { ...unit, pack: pack.pack })}, so ordering 3 × ${pack.pack.label} adds ${formatUnits(3 * pack.pack.size, { ...unit, pack: pack.pack })} to stock. Counts and sales stay in ${unitName(unit)}. Pack changes apply to new purchase lines only.`
          : `Counts and sales use ${unitName(unit)}. Add a pack when the supplier sells by the bottle or box.`}
      </p>
      <FieldError id={errorId}>{invalid ? error : undefined}</FieldError>
    </fieldset>
  );
}
