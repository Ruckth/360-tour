import type { ConvexReactClient } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";

/** Whether a code is an item's SKU or barcode: `ScanTarget.known` on every screen but a count round. */
export const isItemCode = async (convex: ConvexReactClient, branchId: Id<"branches">, code: string) =>
  (await convex.query(api.commerce.stockScan.find, { branchId, code })).length > 0;
