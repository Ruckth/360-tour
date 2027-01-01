import { createElement, useEffect, type ComponentProps } from "react";
import type { StockVariantPickerDialog } from "./StockVariantPicker";
import { lazySheet } from "@/components/admin/lazy-sheet";

// The Stock pages' large sheets. Each page imports these instead of the sheet's own module, so its code is not part
// of what the page loads before it can show.

export const ReceiveDeliverySheet = lazySheet(() => import("./ReceiveDeliverySheet").then((m) => m.ReceiveDeliverySheet));
export const StockCountSheet = lazySheet(() => import("./StockBalanceSheets").then((m) => m.StockCountSheet));
export const StockAdjustSheet = lazySheet(() => import("./StockBalanceSheets").then((m) => m.StockAdjustSheet));
export const StockCountMode = lazySheet(() => import("./StockCountMode").then((m) => m.StockCountMode));
export const OpeningStockSheet = lazySheet(() => import("./OpeningStockSheet").then((m) => m.OpeningStockSheet));
export const BranchStockAccessSheet = lazySheet(() => import("./BranchStockAccessSheet").then((m) => m.BranchStockAccessSheet));
export const ExpiredLotsReviewSheet = lazySheet(() => import("./ExpiredLotsReviewSheet").then((m) => m.ExpiredLotsReviewSheet));
export const MovementInspectSheet = lazySheet(() => import("./MovementInspectSheet").then((m) => m.MovementInspectSheet));
export const RequestEditorSheet = lazySheet(() => import("./PurchasingEditorSheets").then((m) => m.RequestEditorSheet));
export const OrderEditorSheet = lazySheet(() => import("./PurchasingEditorSheets").then((m) => m.OrderEditorSheet));
export const DeclineHoldSheet = lazySheet(() => import("./PurchasingEditorSheets").then((m) => m.DeclineHoldSheet));
export const LowStockOrderSheet = lazySheet(() => import("./LowStockOrderSheet").then((m) => m.LowStockOrderSheet));
export const StockLevelsList = lazySheet(() => import("./StockLevelsList").then((m) => m.StockLevelsList));
export const ReorderPointDialog = lazySheet(() => import("./ReorderPointDialog").then((m) => m.ReorderPointDialog));
export const SendForReviewSheet = lazySheet(() => import("./SendForReviewSheet").then((m) => m.SendForReviewSheet));
type PickerProps = ComponentProps<typeof StockVariantPickerDialog>;
/** The item picker a list filter opens: drawn only while it is open. */
export const ItemFilterPicker = lazySheet(() => import("./StockVariantPicker").then((m) =>
  function ItemFilterPicker({ onClose, ...props }: Pick<PickerProps, "branchId" | "title"> & { onSelect: NonNullable<PickerProps["onSelect"]>; onClose: () => void }) {
    return createElement(m.StockVariantPickerDialog, { ...props, open: true, onOpenChange: (open: boolean) => { if (!open) onClose(); } });
  }));
export const HeldExtraSheet = lazySheet(() => import("./HeldExtraSheet").then((m) => m.HeldExtraSheet));
export const ApproveRequestSheet = lazySheet(() => import("./PurchaseRequestApproveSheet").then((m) => m.ApproveRequestSheet));
export const AmendOrderSheet = lazySheet(() => import("./PurchaseOrderSheets").then((m) => m.AmendOrderSheet));
export const CloseRemainderSheet = lazySheet(() => import("./PurchaseOrderSheets").then((m) => m.CloseRemainderSheet));
export const ReasonSheet = lazySheet(() => import("./PurchaseOrderSheets").then((m) => m.ReasonSheet));
export const CorrectReceiptLineSheet = lazySheet(() => import("./SupplierReceiptAdjustmentSheets").then((m) => m.CorrectReceiptLineSheet));
export const ReturnToSupplierSheet = lazySheet(() => import("./SupplierReceiptAdjustmentSheets").then((m) => m.ReturnToSupplierSheet));
export const ReverseReturnSheet = lazySheet(() => import("./SupplierReceiptAdjustmentSheets").then((m) => m.ReverseReturnSheet));
export const CreateTransferSheet = lazySheet(() => import("./CreateTransferSheet").then((m) => m.CreateTransferSheet));
export const ProductEditorSheet = lazySheet(() => import("./ProductEditorSheet").then((m) => m.ProductEditorSheet));
export const PasteProductsSheet = lazySheet(() => import("./PasteProductsSheet").then((m) => m.PasteProductsSheet));
export const StartCountSheet = lazySheet(() => import("./StartCountSheet").then((m) => m.StartCountSheet));
export const StockSettingsSheet = lazySheet(() => import("./StockSettingsSheet").then((m) => m.StockSettingsSheet));

type Warmable = { preload: () => Promise<void> };

const fetching = (sheets: Warmable[]) => () => { for (const sheet of sheets) void sheet.preload(); };

/**
 * Spread on the button that opens a sheet: the pointer or the focus reaching it, a finger landing on it included,
 * fetches that sheet ahead of the tap. A button a role doesn't get fetches nothing.
 */
export function nearby(...sheets: Warmable[]) {
  const warm = fetching(sheets);
  return { onPointerEnter: warm, onFocus: warm };
}

/** For a menu that opens sheets: fetches what its items open, as it opens. */
export const whenOpened = (...sheets: (Warmable | false)[]) => fetching(sheets.filter((sheet): sheet is Warmable => Boolean(sheet)));

/**
 * A count sheet's first box must take focus inside the tap for a phone to raise its keyboard, and a finger gives no
 * approach to fetch on. So on a touch screen, and only there, the count sheets are fetched once the page knows this
 * person counts.
 */
export function useWarmOnTouch(wanted: boolean, ...sheets: Warmable[]) {
  useEffect(() => {
    if (!wanted || !window.matchMedia?.("(pointer: coarse)").matches) return;
    const timer = setTimeout(fetching(sheets), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sheets are module constants
  }, [wanted]);
}
