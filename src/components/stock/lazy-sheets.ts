import { useEffect } from "react";
import { lazySheet } from "./lazy-sheet";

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
export const StartCountSheet = lazySheet(() => import("./StartCountSheet").then((m) => m.StartCountSheet));
export const StockSettingsSheet = lazySheet(() => import("./StockSettingsSheet").then((m) => m.StockSettingsSheet));
// Opened from the "no item has this code" line; it brings the item picker with it.
export const AddBarcodeDialog = lazySheet(() => import("./scan/AddBarcodeDialog").then((m) => m.AddBarcodeDialog));

type Warmable = { preload: () => Promise<void> };

/**
 * Spread on a page's root: the first pointer, focus or touch anywhere in it (its menus included) fetches the sheets
 * that page can open, ahead of the tap that opens one.
 */
export function warmUp(...sheets: Warmable[]) {
  const warm = () => { for (const sheet of sheets) void sheet.preload(); };
  return { onPointerOverCapture: warm, onFocusCapture: warm, onTouchStartCapture: warm };
}

/**
 * For a count sheet, whose first box must take focus inside the tap for a phone to raise its keyboard: fetched as soon
 * as the page knows this person counts, without waiting for a touch.
 */
export function useWarmWhen(wanted: boolean, ...sheets: Warmable[]) {
  useEffect(() => {
    if (!wanted) return;
    const timer = setTimeout(() => { for (const sheet of sheets) void sheet.preload(); }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sheets are module constants
  }, [wanted]);
}
