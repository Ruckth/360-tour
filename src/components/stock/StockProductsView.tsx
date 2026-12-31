import { useTranslations } from "use-intl";
import { useConvex, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ArrowRight, PackagePlus, Plus } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { EmptyState, pluralize, SearchBox, SkeletonRows, useDebounced, useSelection } from "@/components/admin/admin-bulk";
import list from "./StockRecordList.module.css";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Callout, EditorSheet, NoticeBar, useNotice } from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Button, ButtonLink } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { Toast, useToast } from "@/components/ui/toast";
import { Card } from "@/components/ui/card";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { formatMoney, formatMoneyRange } from "@/shared/format";
import {
  barcodeHolder,
  CATALOGUE_STATUS_META,
  parseStockError,
  STOCK_PAGE_SIZE,
} from "./stock-format";
import { extendQueue, nextInQueue } from "./needs-cost-queue";
import { PHONE_LIST } from "./phone-list";
import { ProductsBulkBar } from "./ProductsBulkBar";
import { formatPackQuantity } from "./purchase-pack";
import { useChangeUndo } from "./use-stock-undo";
import type { CatalogueStatus } from "./stock-types";
import { useMayReadStock } from "./use-may-read-stock";
import { useAddress, useRecordInAddress } from "@/platform/address-state";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { nearby, PasteProductsSheet, ProductEditorSheet, whenOpened } from "./lazy-sheets";
import { useKeptPaginatedQuery, useKeptQuery } from "@/shared/convex/kept-queries";
import { opensInPlace } from "@/platform/href";
import { useSearchShortcut } from "@/components/admin/use-search-shortcut";
import { useTabTitle } from "@/lib/react/use-tab-title";

type ProductRow = FunctionReturnType<typeof api.commerce.stock.listProducts>["page"][number];
type ProductDetail = FunctionReturnType<typeof api.commerce.stock.getProduct>;

export function StockProductsView() {
  const t = useTranslations("Commerce.stock.products");
  const scanT = useTranslations("Commerce.stock.scan");
  const { current: branch } = useAdminBranch();
  const confirm = useConfirm();
  const client = useConvex();
  const archiveToast = useToast(10_000);
  const undoChange = useChangeUndo();
  const screen = useRef<HTMLDivElement>(null);
  const sheetOpener = useRef<HTMLElement | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  useSearchShortcut(searchBox);
  const sheetClosing = useRef(false);
  const undoProductId = useRef<Id<"products"> | null>(null);
  const [expandedProduct, setExpandedProduct] = useState<Id<"products"> | null>(null);
  const [pending, setPending] = useState(false);
  const { notice, show, clear } = useNotice();

  // The search, tab and open product are also kept in the URL, so Back and a refresh find them again.
  const address = useAddress();
  const { params } = address;
  const [search, setTyped] = useState(() => params.get("q") ?? "");
  const debounced = useDebounced(search.trim(), 200);
  const [statusFilter, setTab] = useState<CatalogueStatus>(() => {
    const tab = params.get("tab");
    return tab === "archived" || tab === "draft" ? tab : "active";
  });
  function writePlace(q: string, tab: CatalogueStatus) {
    address.write({ q, tab: tab === "active" ? null : tab });
  }
  function setSearch(q: string) {
    setTyped(q);
    writePlace(q, statusFilter);
  }
  function setStatusFilter(tab: CatalogueStatus) {
    setTab(tab);
    selection.clear();
    writePlace(search, tab);
  }
  const record = useRecordInAddress("product");
  const [adding, setAdding] = useState(false);
  const openedProductId = record.id as Id<"products"> | null;
  /** The list's order when a product was opened: Save and next follows it, wherever a save moves the rows. */
  const [order, setOrder] = useState<readonly string[]>([]);
  const [pasting, setPasting] = useState(false);
  /** The open list has added drafts. */
  const pasted = useRef(false);
  const [selecting, setSelecting] = useState(false);
  const [historyProduct, setHistoryProduct] = useState<ProductRow | null>(null);
  const [savedProductId, setSavedProductId] = useState<Id<"products"> | null>(null);

  const access = useKeptQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  const mayRead = useMayReadStock(branch?.id, access);
  const { results: products, status, loadMore } = useKeptPaginatedQuery(
    api.commerce.stock.listProducts,
    branch && mayRead
      ? {
          branchId: branch.id,
          status: statusFilter,
          ...(debounced ? { search: debounced } : {}),
        }
      : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const savedDetail = useQuery(
    api.commerce.stock.getProduct,
    branch && access?.read && savedProductId ? { branchId: branch.id, productId: savedProductId } : "skip",
  );
  const archiveProduct = useMutation(api.commerce.stock.archiveProduct);

  const restoreProduct = useMutation(api.commerce.stock.restoreProduct);
  const selection = useSelection(products.map((product) => product._id));
  // The same read the editor makes. A link to a product that is gone, archived or not this person's to edit gets one sentence.
  const opened = useQueryStatus(api.commerce.stock.getProduct,
    branch && mayRead && openedProductId ? { branchId: branch.id, productId: openedProductId } : "skip");
  // Asked once, as the link arrives: from then on the editor answers a colleague's change itself, with the typed work in it.
  const [letIn, setLetIn] = useState<string | null>(null);
  const linkMayOpen = Boolean(opened.data) && Boolean(access?.canManageProducts) && opened.data?.product.status !== "archived";
  if (letIn !== openedProductId && (letIn || (record.byLink && linkMayOpen))) setLetIn(record.byLink && linkMayOpen ? openedProductId : null);
  const asking = record.byLink && letIn !== openedProductId && !linkMayOpen;
  const linkRefused = Boolean(openedProductId) && (opened.status === "error" || opened.data === null || (asking && Boolean(opened.data)));
  const editingProductId = adding ? "new" as const : linkRefused || asking ? null : openedProductId;
  useTabTitle(editingProductId && editingProductId !== "new" ? opened.data?.product.name : null);
  // A linked draft is listed under Drafts.
  const linkedStatus = record.byLink && opened.data && !linkRefused ? opened.data.product : null;
  const [wentTo, setWentTo] = useState<{ id: Id<"products">; tab: CatalogueStatus }>();
  if (linkedStatus && wentTo?.id !== linkedStatus._id) {
    setWentTo({ id: linkedStatus._id, tab: linkedStatus.status });
    setTab(linkedStatus.status);
  }
  const { write } = address;
  useEffect(() => { if (wentTo) write({ tab: wentTo.tab === "active" ? null : wentTo.tab }); }, [wentTo, write]);

  const listed = products.map((product) => ({ layerId: product._id }));
  const extended = editingProductId && editingProductId !== "new" ? extendQueue(order, listed) : order;
  if (extended !== order) setOrder(extended);
  const next = editingProductId && editingProductId !== "new" ? nextInQueue(extended, listed, editingProductId).next : null;
  // The arrows' previous: the nearest one before it that the list still shows.
  const shownIds = new Set<string>(listed.map((row) => row.layerId));
  const previous = editingProductId && editingProductId !== "new" ? extended.slice(0, extended.indexOf(editingProductId)).findLast((id) => shownIds.has(id)) : undefined;
  const nextToLoad = editingProductId !== null && editingProductId !== "new" && !next && status === "CanLoadMore";
  useEffect(() => { if (nextToLoad) loadMore(STOCK_PAGE_SIZE); }, [nextToLoad, loadMore]);

  if (!branch) return null;
  if (access === undefined) return <SkeletonRows label="Loading products" rows={5} />;
  if (!access.read) {
    return (
      <Callout tone="warning" title="Stock access required">
        You do not have a stock role for {branch.name}. Ask an owner to grant branch stock access.
      </Callout>
    );
  }

  function fallbackFocus() {
    return screen.current?.querySelector<HTMLElement>('[id^="stock-product-status-tab-"][aria-selected="true"]')
      ?? null;
  }

  function restoreSheetFocus(event: Event) {
    event.preventDefault();
    if (!sheetClosing.current) return;
    sheetClosing.current = false;
    const opener = sheetOpener.current;
    sheetOpener.current = null;
    (opener?.isConnected ? opener : fallbackFocus())?.focus();
  }

  function openEditor(id: Id<"products"> | "new", opener: HTMLElement) {
    sheetClosing.current = false;
    sheetOpener.current = opener;
    setOrder(products.map((product) => product._id));
    setAdding(id === "new");
    if (id !== "new") record.open(id);
  }

  function closeEditor() {
    sheetClosing.current = true;
    if (adding) setAdding(false);
    else record.close();
  }

  function rowMenu(product: ProductRow) {
    return document.getElementById(`stock-product-actions-${product._id}`)?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]') ?? null;
  }

  function focusAfterRowRemoval(opener: Element | null, nextStatus?: CatalogueStatus) {
    if (document.activeElement === opener || document.activeElement === document.body) {
      const target = nextStatus && document.getElementById(`stock-product-status-tab-${nextStatus}`);
      (target || fallbackFocus())?.focus();
    }
  }

  async function handleArchive(product: ProductRow) {
    if (!branch || pending) return;
    setPending(true);
    const opener = rowMenu(product);
    let archived = false;
    try {
      const args = { branchId: branch.id, productId: product._id };
      // Stock and open orders, then deliveries, requests and counts still waiting, then unissued drafts: each is its own read.
      const check = async () => {
        const [impact, waiting, drafts] = await Promise.all([
          client.query(api.commerce.stock.productArchiveImpact, args),
          client.query(api.commerce.stock.productArchiveWaiting, args),
          client.query(api.commerce.stock.productArchiveUnissued, args),
        ]);
        return { ...impact, ...waiting, unissued: drafts.unissued, unchecked: waiting.unchecked || drafts.unchecked };
      };
      let ask = await check();
      if (ask.inUse === false && ask.waiting === false && ask.unissued === false && ask.unchecked === false) {
        try {
          await archiveProduct({ ...args, expectedRevision: product.revision, onlyUnused: true });
          archived = true;
        } catch (cause) {
          // Stock, a hold or an order arrived since: ask as for any product in use.
          if (parseStockError(cause, "").payload?.code !== "STOCK_PRODUCT_IN_USE") throw cause;
          ask = await check();
        }
      }
      if (!archived) {
        const usedHere = ask.hasStock || ask.onOrder !== 0 || ask.openOrders > 0 || ask.hasReservations || ask.partialVariants;
        const confirmed = await confirm({
          title: `Archive “${product.name}”?`,
          description: (
            <>
              <span className="block">{t("archiveBody")}</span>
              <span className="mt-2 block font-medium">
                {ask.partialVariants && "First 50 variants: "}
                {ask.onHand} on hand at {branch.name} · {ask.onOrder} on order
                {" "}({ask.partialOrders ? "at least " : ""}{ask.openOrders} open {ask.openOrders === 1 ? "order" : "orders"}) · {ask.variantCount} variants
              </span>
              {ask.hasReservations ? <span className="mt-1 block font-medium">{t("archiveHeld")}</span> : null}
              {ask.heldDelivery ? <span className="mt-1 block font-medium">{t("archiveDeliveryHeld")}</span> : null}
              {ask.requested ? <span className="mt-1 block font-medium">{t("archiveRequested")}</span> : null}
              {ask.unissued ? <span className="mt-1 block font-medium">{t("archiveUnissued")}</span> : null}
              {ask.counting ? <span className="mt-1 block font-medium">{t("archiveCounting")}</span> : null}
              {ask.unchecked ? <span className="mt-1 block font-medium">{t("archiveUnchecked")}</span> : null}
              {ask.inUse && !usedHere && !ask.heldDelivery && !ask.requested && !ask.unissued && !ask.unchecked
                ? <span className="mt-1 block font-medium">{t("archiveElsewhere")}</span> : null}
              {ask.hasStock || ask.partialVariants ? (
                <ButtonLink href="/admin/stock/balances" variant="link" className="mt-1 px-0">View balances</ButtonLink>
              ) : null}
            </>
          ),
          confirmLabel: ask.hasStock || ask.partialVariants ? "Archive anyway" : "Archive product",
          destructive: true,
          returnFocusTo: () => !archived && opener?.isConnected ? opener : fallbackFocus(),
        });
        if (!confirmed) return;
        await archiveProduct({ ...args, expectedRevision: product.revision });
        archived = true;
      }
      focusAfterRowRemoval(opener);
      clear();
      undoProductId.current = product._id;
      const undo = undoChange(
        () => restoreProduct({ ...args, expectedRevision: product.revision + 1 }),
        async () => (await client.query(api.commerce.stock.getProduct, args))?.product.status === "active",
      );
      archiveToast.show(`Archived ${product.name}.`, {
        label: undo.label,
        get retryOnError() { return undo.retryOnError; },
        run: async () => {
          const undoTrigger = document.activeElement;
          try {
            await undo.run();
            setStatusFilter("active");
            focusAfterRowRemoval(undoTrigger, "active");
          } catch (cause) {
            // Still archived: show it where Restore is.
            setStatusFilter("archived");
            throw cause;
          }
        },
      });
    } catch (cause) {
      show(parseStockError(cause, "Could not archive this product.").message, "danger");
    } finally {
      setPending(false);
    }
  }

  async function handleRestore(product: ProductRow, opener: HTMLElement) {
    if (!branch || pending) return;
    setPending(true);
    try {
      await restoreProduct({ branchId: branch.id, productId: product._id, expectedRevision: product.revision });
      focusAfterRowRemoval(opener, "active");
      if (undoProductId.current === product._id) archiveToast.dismiss();
      setStatusFilter("active");
      show(`Restored ${product.name}.`, "success");
    } catch (cause) {
      const holder = barcodeHolder(cause);
      show(holder ? scanT("add.duplicate", { item: holder }) : parseStockError(cause, "Could not restore this product.").message, "danger");
    } finally {
      setPending(false);
    }
  }

  /** Closes the pasted list; once it added something, its drafts show. The page's address changes only after the sheet is gone, or its text would hold the page. */
  function closePaste() {
    sheetClosing.current = true;
    flushSync(() => setPasting(false));
    if (!pasted.current) return;
    pasted.current = false;
    setTyped("");
    setTab("draft");
    writePlace("", "draft");
    selection.clear();
  }

  return (
    <div ref={screen} className="grid gap-3 sm:gap-4">
      <NoticeBar notice={archiveToast.current && notice?.tone === "success" ? null : notice} onClose={clear} />
      {linkRefused ? <p role="status" className="text-sm text-muted-foreground">That product can’t be opened. It may have been removed.</p> : null}
      <Toast {...archiveToast} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-serif text-xl font-semibold text-foreground">Products</h2>
        {access.canManageProducts ? (
          <div className="flex flex-wrap items-center gap-1">
          <Button type="button" {...nearby(ProductEditorSheet)} onClick={event => openEditor("new", event.currentTarget)}>
            <PackagePlus aria-hidden className="size-4" />
            New product
          </Button>
          <MoreMenu label="More for products" onOpen={whenOpened(PasteProductsSheet)} items={[
            { label: selecting ? "Done selecting" : "Select products", onSelect: () => { setSelecting(!selecting); selection.clear(); } },
            { label: "Paste a list", onSelect: () => {
              sheetClosing.current = false;
              sheetOpener.current = screen.current?.querySelector<HTMLElement>('[aria-label="More for products"]') ?? null;
              setPasting(true);
            } },
          ]} />
          </div>
        ) : null}
      </div>

      {savedDetail ? (
        <SavedProductCard
          key={`${branch.id}-${savedDetail.product._id}`}
          detail={savedDetail}
          canReceive={access.receiver}
          branchName={branch.name}
          onDismiss={() => setSavedProductId(null)}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <SearchBox
          value={search}
          onChange={setSearch}
          inputRef={searchBox}
          label="Search products by name or SKU"
          placeholder="Search product name or SKU…"
        />
        <SegmentedTabs
          id="stock-product-status"
          label="Product status"
          value={statusFilter}
          onValueChange={setStatusFilter}
          tabs={[
            { value: "active", label: "Active" },
            { value: "archived", label: "Archived" },
            { value: "draft", label: "Draft" },
          ]}
        />
      </div>

      <Card {...tabPanelProps("stock-product-status", statusFilter)} className={cn("overflow-hidden", PHONE_LIST, list.frame)}>
        {status === "LoadingFirstPage" ? (
          <SkeletonRows label="Loading products" rows={5} />
        ) : products.length === 0 ? (
          <EmptyState compact
            action={
              access.canManageProducts && statusFilter === "active" && !debounced ? (
                <Button type="button" {...nearby(ProductEditorSheet)} onClick={event => openEditor("new", event.currentTarget)}>
                  <Plus aria-hidden className="size-4" />
                  Create first product
                </Button>
              ) : null
            }
          >
            {debounced
              ? `No ${statusFilter} products match “${debounced}”.`
              : `No ${statusFilter} products yet.`}
          </EmptyState>
        ) : (
          <table role="table" className={list.table}>
            <thead className="admin-eyebrow">
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Category</th>
                <th scope="col" className="text-right">Price</th>
                <th scope="col" className="text-right"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {products.map((product) => (
                <Fragment key={product._id}>
                <tr className={list.productRow}>
                  <td>
                    {selecting ? (
                      <label className={cn("flex min-h-11 cursor-pointer items-center gap-3 font-medium text-foreground", list.wholeRow)}>
                        <input type="checkbox" className="size-5 shrink-0 cursor-pointer accent-foreground" checked={selection.isSelected(product._id)} onChange={() => selection.toggle(product._id)} />
                        <span className="min-w-0 wrap-anywhere">{product.name}</span>
                      </label>
                    ) : access.canManageProducts && product.status !== "archived" ? (
                      <ButtonLink href={record.href(product._id)} preload={false} variant="link" className={cn("h-auto min-h-11 min-w-11 justify-start whitespace-normal px-0 text-left leading-tight", list.wholeRow)} {...nearby(ProductEditorSheet)} onClick={event => opensInPlace(link => openEditor(product._id, link))(event)}>
                        {product.name}
                      </ButtonLink>
                    ) : <span className="font-medium text-foreground">{product.name}</span>}
                  </td>
                  <td className={cn("text-muted-foreground max-sm:text-xs", selecting && "max-sm:indent-8")}>{productFacts(product)}</td>
                  <td className="text-right tabular-nums">
                    {product.minPrice == null
                      ? "—"
                      : product.maxPrice == null
                        ? formatMoney(product.minPrice)
                        : formatMoneyRange(product.minPrice, product.maxPrice)}
                  </td>
                  <td>
                    {selecting ? null : <div id={`stock-product-actions-${product._id}`} className="flex items-center justify-end">
                      {access.canManageProducts && product.status === "archived" ? (
                        <Button type="button" variant="ghost" size="sm" className="max-sm:min-h-11 pointer-coarse:min-h-11" disabled={pending} aria-label={`Restore ${product.name}`} onClick={event => void handleRestore(product, event.currentTarget)}>
                          Restore
                        </Button>
                      ) : null}
                      <MoreMenu label={`Actions for ${product.name}`} items={[
                        { label: expandedProduct === product._id ? "Hide variants" : "Show variants",
                          onSelect: () => setExpandedProduct(current => current === product._id ? null : product._id) },
                        { label: "History", onSelect: () => {
                          sheetClosing.current = false;
                          sheetOpener.current = rowMenu(product);
                          setHistoryProduct(product);
                        } },
                        { label: "Archive", destructive: true, hidden: !access.canManageProducts || product.status === "archived",
                          disabled: pending, onSelect: () => void handleArchive(product) },
                      ]} />
                    </div>}
                  </td>
                </tr>
                {expandedProduct === product._id ? (
                  <tr className={list.fullRow}><td colSpan={4}><ProductVariants branchId={branch.id} product={product} /></td></tr>
                ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {status === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button type="button" variant="ghost" className="h-auto max-w-full whitespace-normal py-2 max-sm:min-h-11" onClick={() => loadMore(STOCK_PAGE_SIZE)}>
            Load more products
          </Button>
        </div>
      ) : null}

      {selecting ? (
        <ProductsBulkBar branchId={branch.id} branchName={branch.name} status={statusFilter} show={archiveToast.show} fail={(message) => show(message, "danger")}
          products={products.filter((product) => selection.isSelected(product._id))} allSelected={selection.allSelected} onToggleAll={selection.toggleAll}
          onDone={() => { selection.clear(); clear(); }} onClose={() => { selection.clear(); setSelecting(false); fallbackFocus()?.focus(); }} />
      ) : null}

      {pasting ? (
        <PasteProductsSheet branchId={branch.id} onCloseAutoFocus={restoreSheetFocus} onClose={closePaste}
          onAdded={(count, left) => {
            pasted.current = true;
            if (!left) closePaste();
            show(`Added ${pluralize(count, "draft")}.`, "success");
          }} />
      ) : null}

      {editingProductId !== null ? (
        <ProductEditorSheet
          branchId={branch.id}
          productId={editingProductId === "new" ? undefined : editingProductId}
          onClose={closeEditor}
          onCloseAutoFocus={restoreSheetFocus}
          onAdded={setSavedProductId}
          nextId={next ? next.layerId as Id<"products"> : undefined}
          previousId={previous as Id<"products"> | undefined}
          onStep={record.open}
          onNext={record.open}
          onSaved={(productId) => {
            closeEditor();
            setSavedProductId(productId);
            show("Product saved.", "success");
          }}
        />
      ) : null}

      {historyProduct ? (
        <ProductHistorySheet
          branchId={branch.id}
          product={historyProduct}
          onCloseAutoFocus={restoreSheetFocus}
          onClose={() => {
            sheetClosing.current = true;
            setHistoryProduct(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** Second line of a product: its category, and only what differs from an ordinary product. */
const productFacts = (product: ProductRow) => [
  product.categoryName ?? "No category",
  product.variantCount === 1 ? "" : `${product.variantCount} variants`,
  product.vatProfile === "exempt" ? "VAT exempt" : "",
].filter(Boolean).join(" · ");

function ProductVariants({ branchId, product }: { branchId: Id<"branches">; product: ProductRow }) {
  const rangeT = useTranslations("Commerce.range");
  const detail = useQuery(api.commerce.stock.getProduct, { branchId, productId: product._id, includeStock: true });
  return (
    <div aria-live="polite">
      {detail === undefined ? <p>Loading variants…</p> : detail?.balances?.length ? (
        <ul className="grid gap-2 text-xs sm:grid-cols-2">
          {detail.balances.map(variant => (
            <li key={variant.variantId}>
              <strong>{variant.label}</strong>
              <span className="block text-muted-foreground">{variant.sku ?? "No SKU"} · {formatMoney(variant.price)}{variant.rangedPrice && `–${formatMoney(variant.rangedPrice.maximum)} · ${rangeT("depositAmount", { amount: formatMoney(variant.rangedPrice.deposit) })}`} · {formatPackQuantity(variant.onHand, variant)} on hand</span>
            </li>
          ))}
          {detail.hasMoreVariants && <li>Showing the first 50 variants.</li>}
        </ul>
      ) : <p>No variants available.</p>}
    </div>
  );
}

function SavedProductCard({
  detail,
  canReceive,
  branchName,
  onDismiss,
}: {
  detail: NonNullable<ProductDetail>;
  canReceive: boolean;
  branchName: string;
  onDismiss: () => void;
}) {
  const [selectedId, setSelectedId] = useState<Id<"productVariants"> | null>(null);
  const active = detail.variants.filter((variant) => variant.status === "active");
  const receiveAvailable = canReceive && detail.product.status === "active" && active.length > 0;
  const target = active.length === 1 ? active[0] : active.find((variant) => variant._id === selectedId);

  return (
    <Callout
      tone="success"
      title={`Saved ${detail.product.name}`}
      action={
        <div className="flex flex-wrap gap-2">
          {receiveAvailable ? (
            target ? (
              <ButtonLink href={`/admin/stock/balances?receiveVariantId=${target._id}`} size="sm" variant="outline">
                {active.length > 1 ? "Receive selected variant" : "Open Receive"}
                <ArrowRight aria-hidden className="size-4" />
              </ButtonLink>
            ) : (
              <Button type="button" size="sm" variant="outline" disabled>Receive selected variant</Button>
            )
          ) : null}
          <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>Dismiss</Button>
        </div>
      }
    >
      {receiveAvailable && active.length > 1 ? (
        <fieldset className="mt-2 grid gap-1">
          <legend className="font-medium">Variant to receive at {branchName}</legend>
          {active.map((variant) => (
            <label key={variant._id} className="flex items-center gap-2">
              <input
                type="radio"
                name="saved-receive-variant"
                checked={target?._id === variant._id}
                onChange={() => setSelectedId(variant._id)}
              />
              {variant.label}{variant.sku ? ` · ${variant.sku}` : ""}
            </label>
          ))}
        </fieldset>
      ) : null}
    </Callout>
  );
}

const HISTORY_FIELDS: Record<string, string> = {
  name: "Product name", categoryId: "Category", vatProfile: "VAT profile",
  label: "Label", sku: "SKU", price: "Price", status: "Status",
};
/** Fields named from messages: `Commerce.stock.products.history`. */
const NAMED_HISTORY_FIELDS = ["barcode", "stockUnit", "purchasePack", "rangedPrice"] as const;
const isNamedField = (field: string): field is (typeof NAMED_HISTORY_FIELDS)[number] => (NAMED_HISTORY_FIELDS as readonly string[]).includes(field);
const showsInHistory = (field: string) => Object.hasOwn(HISTORY_FIELDS, field) || isNamedField(field);

function formatHistoryValue(field: string, value: unknown, categories: Record<string, string>) {
  if (value == null) return "—";
  if (field === "categoryId") return typeof value === "string" ? categories[value] ?? "Unavailable category" : "Unavailable category";
  if (field === "price" && typeof value === "number") return formatMoney(value);
  if (field === "purchasePack" && typeof value === "object" && "label" in value && "size" in value) return `${String(value.label)} × ${String(value.size)}`;
  if (field === "vatProfile") return value === "standard" ? "Standard VAT" : "VAT exempt";
  if (field === "status" && typeof value === "string" && Object.hasOwn(CATALOGUE_STATUS_META, value)) {
    return CATALOGUE_STATUS_META[value as CatalogueStatus].label;
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : "Value unavailable";
}

function ProductHistorySheet({
  branchId,
  product,
  onClose,
  onCloseAutoFocus,
}: {
  branchId: Id<"branches">;
  product: ProductRow;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const t = useTranslations("Commerce.stock.products.history");
  const rangeT = useTranslations("Commerce.range");
  const detail = useQuery(api.commerce.stock.getProduct, { branchId, productId: product._id });
  /** A price range shows its deposit too; when only its terms changed, both sides would read the same, so it says that. */
  function historyValue(entry: (typeof results)[number], field: string, value: unknown) {
    const show = (shown: unknown) => {
      if (field === "rangedPrice" && typeof shown === "object" && shown !== null && "minimum" in shown && "maximum" in shown && "deposit" in shown) {
        return `${formatMoneyRange(Number(shown.minimum), Number(shown.maximum))} · ${rangeT("depositAmount", { amount: formatMoney(Number(shown.deposit)) })}`;
      }
      return formatHistoryValue(field, shown, entry.categoryNames);
    };
    const after = show(value);
    if (entry.revisionBefore === 0) return { before: null, after };
    const before = show(entry.before[field]);
    return before === after && field === "rangedPrice" ? { before: null, after: `${after} · ${t("termsChanged")}` } : { before, after };
  }
  const [selectedVariantId, setSelectedVariantId] = useState<string>("all");

  const { results, status, loadMore } = usePaginatedQuery(
    api.commerce.stock.productHistory,
    {
      branchId,
      productId: product._id,
      allTargets: selectedVariantId === "all",
      ...(selectedVariantId !== "product" && selectedVariantId !== "all"
        ? { variantId: selectedVariantId as Id<"productVariants"> }
        : {}),
    },
    { initialNumItems: 15 },
  );

  return (
    <EditorSheet
      open
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
      header={
        <>
          <SheetTitle>{product.name} · History</SheetTitle>
          <SheetDescription>Edit and archive audit trail for this product and its variants.</SheetDescription>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-5 py-5 sm:px-6">
          <SegmentedTabs label="History target" value={selectedVariantId} onValueChange={setSelectedVariantId}
            tabs={[
              { value: "all", label: "All" },
              { value: "product", label: "Product" },
              ...(detail?.variants ?? []).map(variant => ({ value: variant._id, label: variant.label })),
            ]}
          />
          {detail?.hasMoreVariants && <p className="text-sm text-muted-foreground">History includes the first 50 variants.</p>}

          {status === "LoadingFirstPage" ? (
            <SkeletonRows label="Loading product history" rows={4} />
          ) : results.length === 0 ? (
            <EmptyState compact>No edit or archive history recorded yet.</EmptyState>
          ) : (
            <ol className="divide-y divide-border">
              {results.map((entry) => (
                <li key={entry._id} className="grid gap-1.5 py-3 first:pt-0 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {entry.revisionBefore === 0 ? "Created" : `Revision ${entry.revisionAfter}`} by {entry.actorLabel}
                      <span className="ml-2 rounded bg-muted px-1.5 py-0.5">
                        {entry.targetType === "product" ? "Product" : ["Variant", detail?.variants.find(variant => variant._id === entry.targetId)?.label].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <time
                      dateTime={new Date(entry.recordedAt).toISOString()}
                      className="tabular-nums text-muted-foreground"
                    >
                      {staffDateTime(entry.recordedAt)}
                    </time>
                  </div>
                  {Object.keys(entry.after).some(showsInHistory) ? (
                    <dl className="grid gap-1 rounded-md bg-muted/40 p-2.5">
                      {Object.entries(entry.after).filter(([field]) => showsInHistory(field)).map(([field, value]) => {
                        const shown = historyValue(entry, field, value);
                        return (
                          <div key={field} className="flex flex-wrap gap-1.5">
                            <dt className="font-medium">{isNamedField(field) ? t(field) : HISTORY_FIELDS[field]}</dt>
                            <dd className="text-muted-foreground wrap-anywhere">
                              {shown.before !== null && `${shown.before} → `}
                              <span className="text-foreground">{shown.after}</span>
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  ) : <p className="text-muted-foreground">Variants updated</p>}
                </li>
              ))}
            </ol>
          )}

          {status === "CanLoadMore" ? (
            <Button type="button" variant="outline" size="sm" onClick={() => loadMore(15)}>
              Load earlier history
            </Button>
          ) : null}
        </div>
        <div className="flex justify-end border-t border-border px-5 py-4 sm:px-6">
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </EditorSheet>
  );
}
