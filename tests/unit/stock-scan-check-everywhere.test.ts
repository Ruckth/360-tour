import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A scanner that stops in the middle of a code leaves digits in a quantity box unless the window or page it is in
// checks for it. A box added to a Stock screen must get that check, or be named here with what covers it.
const folder = path.join(__dirname, "../../src/components/stock");
const BOX = /<(NumberField|PackQuantityField|StockLineEditor)\b|type="number"|inputMode="(numeric|decimal)"/;

/** Files with a box, and how many windows or pages in them run `SheetScanCheck`. */
const checked: Record<string, number> = {
  "CreateTransferSheet.tsx": 1,
  "HeldExtraSheet.tsx": 1,
  "HeldGoodsPanel.tsx": 1,
  "LotWriteOffSheet.tsx": 1,
  "MovementInspectSheet.tsx": 1,
  "OpeningStockSheet.tsx": 2,
  "PurchaseOrderSheets.tsx": 1,
  "PurchaseRequestApproveSheet.tsx": 1,
  "PurchasingEditorSheets.tsx": 2,
  "ReorderPointDialog.tsx": 1,
  "StockBalanceSheets.tsx": 2,
  "StockExpansionView.tsx": 1,
  "StockLotDetailPanel.tsx": 2,
  "SupplierReceiptAdjustmentSheets.tsx": 3,
};
const covered: Record<string, string> = {
  "CountSheetParts.tsx": "the count sheet and its lots window are the scan target",
  "StockCountMode.tsx": "Count mode is the scan target",
  "ReceiveDeliverySections.tsx": "the receive sheet is the scan target",
  "PackQuantityField.tsx": "a field, used by the screens above",
  "StockLineEditor.tsx": "a field, used by the screens above",
  "StockBinPanel.tsx": "on Balances, whose page is the scan target",
  "BranchStockAccessSheet.tsx": "no stock quantity: a money limit and a percentage",
  "ProductEditorSheet.tsx": "no stock quantity: prices and a pack size",
  "StockSettingsSheet.tsx": "no stock quantity: the count rule",
  "ValuationNeedsCost.tsx": "no stock quantity: a cost",
};

describe("every Stock quantity box", () => {
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => ({ file, source: readFileSync(path.join(folder, file), "utf8") }))
    .filter(({ source }) => BOX.test(source));

  it("is in a file that checks for a stopped scan, or says why not", () => {
    expect(files.map(({ file }) => file).filter((file) => !(file in checked) && !(file in covered))).toEqual([]);
  });

  it("keeps the check in each of its windows", () => {
    expect(Object.fromEntries(Object.keys(checked).map((file) => [file, readFileSync(path.join(folder, file), "utf8").split("<SheetScanCheck ").length - 1])))
      .toEqual(checked);
  });
});
