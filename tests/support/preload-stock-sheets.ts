import { beforeAll } from "vitest";
import * as sheets from "@/components/stock/lazy-sheets";

/**
 * The Stock pages fetch their large sheets when they're first wanted. A screen test asserts right after the tap, so it
 * fetches them all first; on a busy machine the first fetch otherwise outlasts the tap.
 */
export function preloadStockSheets() {
  beforeAll(async () => {
    await Promise.all(Object.values(sheets).flatMap((sheet) => ("preload" in sheet ? [sheet.preload()] : [])));
  }, 60_000);
}
