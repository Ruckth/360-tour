import { withSearch, type AppHref } from "@/platform/href";
import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { useTranslations } from "use-intl";
import { SelectCheckbox } from "@/components/admin/admin-bulk";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/shared/format";
import Link from "@/platform/link";
import { itemActivityHref, newTransferHref } from "./job-links";
import { nearby, OpeningStockSheet, OrderEditorSheet, ReceiveDeliverySheet, ReorderPointDialog, RequestEditorSheet, StockAdjustSheet, StockCountSheet, whenOpened } from "./lazy-sheets";
import { formatPackQuantity, formatUnits, packBreakdown } from "./purchase-pack";
import { balanceStatusBadges, stockLotHref } from "./stock-format";

export type BalanceRow = FunctionReturnType<typeof api.commerce.stock.listBalances>["page"][number];

export function StockBalanceRow({
  row,
  checked,
  mobileSelectMode,
  returnTo,
  access,
  canTransfer,
  lowView = false,
  requestedHref,
  onToggleSelect,
  onOpenOpening,
  onOpenCount,
  onOpenAdjust,
  onOpenReorder,
  onOpenMovements,
  onOpenBin,
  onPurchasingAction,
  onNavigate,
}: {
  row: BalanceRow;
  checked: boolean;
  mobileSelectMode: boolean;
  returnTo: string;
  access: { receiver: boolean; lead: boolean; requester: boolean; directOrder: boolean };
  /** Another branch could take these units. */
  canTransfer: boolean;
  /** On Low stock the row shows its reorder point and offers to order; writing off moves into the menu. */
  lowView?: boolean;
  /** The open request for this item, which takes the place of Order. */
  requestedHref?: AppHref;
  onToggleSelect: () => void;
  onOpenOpening: () => void;
  onOpenCount: () => void;
  onOpenAdjust: (direction: "remove" | "add") => void;
  onOpenReorder: () => void;
  onOpenMovements: () => void;
  onOpenBin: () => void;
  onPurchasingAction: (action: "receive" | "request" | "order") => void;
  onNavigate: (href: AppHref) => void;
}) {
  const t = useTranslations("Commerce.stock.balances.row");
  const lotsLabel = access.lead ? t("openLots") : t("viewLots");
  const statusBadges = balanceStatusBadges(row);
  const onHandPacks = packBreakdown(row.onHand, row);
  // Ordering where the branch lets this person order, else a request.
  const restock = !lowView ? null : access.directOrder ? "order" as const : access.requester ? "request" as const : null;
  const showCheckbox = mobileSelectMode || checked;
  const showOpenLotsPrimary = row.hasBalance && row.lotTracked && (access.receiver || access.lead);
  // The phone card's "Record opening stock" button already says the item was never stocked.
  const neverStockedOnly = !row.hasBalance && access.receiver && !row.lotTracked && statusBadges.length === 1 && statusBadges[0].label === "Never stocked";
  const hasStatus = (statusBadges.length > 0 || row.lotTracked) && !neverStockedOnly;
  const statuses = statusBadges.length > 0 || row.lotTracked ? (
    <div className="flex flex-wrap items-center gap-1.5">
      {statusBadges.map((badge) => (
        <StatusBadge key={badge.label} tone={badge.tone} label={badge.label} />
      ))}
      {row.lotTracked ? <StatusBadge tone="info" label="Lot-tracked" /> : null}
    </div>
  ) : (
    <span className="sr-only">In stock</span>
  );

  return (
    <tr
      className={cn(
        "group grid gap-x-3 gap-y-1.5 border-b border-border px-3.5 py-2.5 last:border-b-0 @2xl/balances:table-row @2xl/balances:p-0",
        showCheckbox ? "grid-cols-[auto_minmax(0,1fr)_auto]" : "grid-cols-[minmax(0,1fr)_auto]",
        checked && "bg-muted/40",
      )}
    >
      <td
        className={cn(
          "@2xl/balances:table-cell @2xl/balances:w-10 @2xl/balances:px-2 @2xl/balances:py-1.5 @2xl/balances:align-middle",
          showCheckbox ? "col-start-1 row-start-1 flex items-start" : "hidden @2xl/balances:table-cell",
        )}
      >
        <SelectCheckbox
          checked={checked}
          onChange={onToggleSelect}
          label={`Select ${row.productName} ${row.label}`}
          className="@2xl/balances:size-8 pointer-coarse:size-11"
        />
      </td>
      <td
        className={cn(
          "min-w-0 @2xl/balances:table-cell @2xl/balances:px-3 @2xl/balances:py-2 @2xl/balances:align-middle",
          showCheckbox ? "col-start-2 row-start-1" : "col-start-1 row-start-1",
        )}
      >
        <span className="block break-words font-medium leading-tight text-foreground">
          {row.productName}
        </span>
        <span className="mt-0.5 block wrap-anywhere text-xs leading-tight text-muted-foreground">
          {row.label}
          {row.sku ? <span className="font-mono"> · {row.sku}</span> : null}
        </span>
        {lowView && row.reorderPoint !== undefined ? (
          <span className="mt-0.5 block text-xs font-medium leading-tight text-foreground">{t("reorderAt", { quantity: formatUnits(row.reorderPoint, row) })}</span>
        ) : null}
        <div className="mt-1 hidden @2xl/balances:block @3xl/balances:hidden">{statuses}</div>
      </td>
      <td
        className={cn(
          "self-start text-right font-mono tabular-nums @2xl/balances:table-cell @2xl/balances:px-3 @2xl/balances:py-2 @2xl/balances:align-middle",
          showCheckbox ? "col-start-3 row-start-1" : "col-start-2 row-start-1",
          (row.stockUnit || row.purchasePack) && "max-w-44 break-words",
          row.onHand < 0
            ? "text-destructive"
            : row.onHand === 0
              ? "text-muted-foreground"
              : "text-foreground",
        )}
      >
        {row.hasBalance ? (
          <button
            type="button"
            aria-label={t("movements", { quantity: formatUnits(row.onHand, row) })}
            onClick={onOpenMovements}
            className="-mr-1 inline-flex min-h-11 min-w-11 items-center justify-end rounded-md px-1 text-right text-lg font-bold leading-tight underline decoration-border decoration-dotted underline-offset-4 hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @2xl/balances:text-sm @2xl/balances:font-semibold pointer-fine:@2xl/balances:min-h-8"
          >
            {formatUnits(row.onHand, row)}
          </button>
        ) : (
          <span className="text-lg font-bold leading-tight @2xl/balances:text-sm @2xl/balances:font-semibold">{formatUnits(row.onHand, row)}</span>
        )}
        {onHandPacks ? <span className="block font-sans text-[11px] font-normal leading-tight text-muted-foreground">{onHandPacks}</span> : null}
        <span className="block font-sans text-[11px] font-normal leading-tight text-muted-foreground @2xl/balances:hidden">
          on hand
        </span>
      </td>
      <td
        className={cn(
          "font-mono text-xs tabular-nums @2xl/balances:table-cell @2xl/balances:px-3 @2xl/balances:py-2 @2xl/balances:text-right @2xl/balances:align-middle",
          row.onOrder > 0
            ? cn("row-start-2", showCheckbox ? "col-start-2" : "col-start-1")
            : "hidden @2xl/balances:table-cell",
        )}
      >
        {row.onOrder > 0 ? (
          <Link
            href={`/admin/stock/purchasing?tab=orders&variantId=${row.variantId}&returnTo=${encodeURIComponent(returnTo)}`}
            aria-label={`+${formatUnits(row.onOrder, row)} incoming · ${formatPackQuantity(row.onOrder, row, true)} on open orders`}
            className="inline-flex min-h-11 items-center text-xs font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-current"
          >
            +{formatUnits(row.onOrder, row)} incoming
          </Link>
        ) : (
          <span className="text-muted-foreground" aria-label="No units on open orders">—</span>
        )}
      </td>
      {/* Narrow tables (iPad portrait) fold status under the item name so the actions keep their room;
          the Status column returns once the table is wide enough. */}
      <td
        className={cn(
          "@2xl/balances:hidden @3xl/balances:table-cell @3xl/balances:px-3 @3xl/balances:py-2 @3xl/balances:align-middle",
          hasStatus
            ? row.onOrder > 0
              ? "col-span-full"
              : showCheckbox
                ? "col-start-2 col-span-2 row-start-2"
                : "col-span-full row-start-2"
            : "hidden",
        )}
      >
        {statuses}
      </td>
      <td className="col-span-full pt-1 @2xl/balances:table-cell @2xl/balances:px-3 @2xl/balances:py-1.5 @2xl/balances:text-right @2xl/balances:align-middle">
        <div className="flex flex-wrap items-center gap-1.5 @2xl/balances:flex-nowrap @2xl/balances:justify-end">
          {restock === "order" && requestedHref ? (
            <ButtonLink href={requestedHref} size="sm" variant="outline"
              className="min-h-11 @2xl/balances:min-h-0 @2xl/balances:h-8 @2xl/balances:px-2.5 @2xl/balances:text-xs pointer-coarse:min-h-11">
              {t("requested")}
            </ButtonLink>
          ) : restock && row.hasBalance ? (
            <Button type="button" size="sm" className="min-h-11 @2xl/balances:min-h-0 @2xl/balances:h-8 @2xl/balances:px-2.5 @2xl/balances:text-xs pointer-coarse:min-h-11"
              {...nearby(restock === "order" ? OrderEditorSheet : RequestEditorSheet)} onClick={() => onPurchasingAction(restock)}>
              {t(restock === "order" ? "orderNow" : "requestNow")}
            </Button>
          ) : null}
          {!row.hasBalance ? (
            access.receiver ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11 @2xl/balances:min-h-0 @2xl/balances:h-8 @2xl/balances:px-2.5 @2xl/balances:text-xs pointer-coarse:min-h-11"
                {...nearby(OpeningStockSheet)} onClick={onOpenOpening}
              >
                Record opening stock
              </Button>
            ) : null
          ) : showOpenLotsPrimary ? (
            <ButtonLink
              href={stockLotHref(row.variantId, returnTo)}
              variant="outline"
              size="sm"
              className="min-h-11 @2xl/balances:min-h-0 @2xl/balances:h-8 @2xl/balances:px-2.5 @2xl/balances:text-xs pointer-coarse:min-h-11"
            >
              {lotsLabel}
            </ButtonLink>
          ) : (
            <>
              {access.receiver ? (
                <Button type="button" variant="outline" size="sm" className="min-h-11 @2xl/balances:min-h-0 @2xl/balances:h-8 @2xl/balances:px-2.5 @2xl/balances:text-xs pointer-coarse:min-h-11" {...nearby(StockCountSheet)} onClick={onOpenCount}>
                  {t("count")}
                </Button>
              ) : null}
              {access.lead && row.onHand > 0 && !lowView ? (
                <Button type="button" variant="outline" size="sm" className="min-h-11 @2xl/balances:min-h-0 @2xl/balances:h-8 @2xl/balances:px-2.5 @2xl/balances:text-xs pointer-coarse:min-h-11" {...nearby(StockAdjustSheet)} onClick={() => onOpenAdjust("remove")}>
                  {t("writeOff")}
                </Button>
              ) : null}
            </>
          )}
          <MoreMenu
            label={`More actions for ${row.productName} ${row.label}`}
            className="@2xl/balances:size-8 pointer-coarse:size-11"
            onOpen={whenOpened(
              access.lead && ReorderPointDialog, access.lead && !row.lotTracked && StockAdjustSheet, access.receiver && ReceiveDeliverySheet,
              access.requester && RequestEditorSheet, access.directOrder && OrderEditorSheet,
              !row.hasBalance && access.receiver && !row.lotTracked && StockCountSheet,
            )}
            items={[
              {
                label: t("writeOff"),
                hidden: !lowView || !access.lead || row.onHand <= 0 || !row.hasBalance || showOpenLotsPrimary,
                onSelect: () => onOpenAdjust("remove"),
              },
              {
                label: t("transfer"),
                hidden: !access.requester || !canTransfer || row.onHand <= 0,
                onSelect: () => onNavigate(newTransferHref(row.variantId)),
              },
              {
                label: row.reorderPoint === undefined ? t("setReorder") : t("reorder", { quantity: formatNumber(row.reorderPoint) }),
                hidden: !access.lead,
                onSelect: onOpenReorder,
              },
              {
                label: t("addBack"),
                hidden: !access.lead || row.lotTracked,
                onSelect: () => onOpenAdjust("add"),
              },
              {
                label: t("receive"),
                hidden: !access.receiver,
                onSelect: () => onPurchasingAction("receive"),
              },
              {
                label: t("request"),
                hidden: !access.requester || restock === "request",
                onSelect: () => onPurchasingAction("request"),
              },
              {
                label: t("activity"),
                onSelect: () => onNavigate(withSearch(itemActivityHref(row.variantId), new URLSearchParams({ returnTo }))),
              },
              {
                label: t("order"),
                hidden: !access.directOrder || restock === "order",
                onSelect: () => onPurchasingAction("order"),
              },
              {
                label: t("bins"),
                onSelect: onOpenBin,
              },
              {
                label: t("count"),
                hidden: row.hasBalance || !access.receiver || row.lotTracked,
                onSelect: onOpenCount,
              },
              {
                label: lotsLabel,
                hidden: !row.lotTracked || showOpenLotsPrimary,
                onSelect: () => onNavigate(stockLotHref(row.variantId, returnTo)),
              },
            ]}
          />
        </div>
      </td>
    </tr>
  );
}
