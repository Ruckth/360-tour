import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { StockLossesView } from "@/components/stock/StockLossesView";
import { StockMarginsView, type Period } from "@/components/stock/StockMarginsView";
import { StockUsedView } from "@/components/stock/StockUsedView";
import en from "../../messages/en.json";
import commerce from "../../messages/commerce/en.json";
import { registerFixtureFunctions } from "./convex-mock";
import "@/app.css";

/*
 * Stock › Valuation › Margins, Losses or Used in treatments on fixture data with seven-figure amounts, beside a 16rem sidebar as in the
 * admin. Query parameters:
 *   view=margins|losses|used  which report
 *   all                  all branches (Losses adds a Branch column)
 *   theme=dark           the dark theme
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const view = params.get("view") ?? "margins";
const branchId = "fxbranch-samui" as Id<"branches">;
const scope = { branchId, ...(params.has("all") ? { allBranches: true as const } : {}) };

const margin = (over: Record<string, unknown>) => ({
  variantId: "fxvariant-aloe", itemLabel: "Aloe gel · 120 mL", sku: "SPA-ALOE-120", stockUnit: "piece", units: 12_345, revenue: 123_456_789,
  cost: 98_765_432, estimated: 0, missing: 0, margin: 24_691_357, marginBp: 2_000, incomplete: false, ...over,
});
const lossRow = (over: Record<string, unknown>) => ({
  branchId, branchName: "Koh Samui", kind: "write_off", reasonCode: "damaged", lostUnits: 9_876, lostValue: 150_000_000, foundUnits: 0, foundValue: 0,
  movements: 1_234, estimated: 0, missing: 0, net: 150_000_000, incomplete: false, ...over,
});

registerFixtureFunctions({
  queries: {
    "commerce/stockMargins:margins": () => ({
      started: true, method: "fifo", valuing: false, filling: false, stalled: false, partial: false, covered: null, limit: 8000, items: 3, hidden: 0,
      rows: [
        margin({}),
        margin({
          variantId: "fxvariant-scrub", itemLabel: "Lemongrass and sea salt body scrub for sensitive skin · Large jar", sku: "SPA-SCRUB-LRG-LEMONGRASS",
          purchasePack: { label: "Carton of 24", size: 24 }, revenue: 99_999_999_99, cost: 99_999_999_99 + 100_000_000, margin: -100_000_000, marginBp: -10,
          estimated: 2, incomplete: true,
        }),
        margin({ variantId: "fxvariant-robe", itemLabel: "Spa robe · White / M", sku: "ROBE-WM", revenue: 0, cost: 1_234_567_89, margin: -1_234_567_89, marginBp: null, missing: 1, incomplete: true }),
      ],
      totals: { revenue: 10_123_456_788, cost: 10_234_567_890, margin: -111_111_102, marginBp: -110, estimated: 2, missing: 1, incomplete: true, incompleteItems: 2 },
    }),
    "commerce/stockMargins:used": () => ({
      started: true, valuing: false, partial: false, counted: [], hidden: 0, estimated: true, total: 10_138_271_899, noCost: ["Sea salt for foot baths, coarse, from the salt farm · 5 kg"],
      rows: [
        { variantId: "fxvariant-oil", itemLabel: "Warm coconut and lemongrass massage oil for sensitive skin · 5 litres", stockUnit: "ml", units: 1_250_500, value: 99_999_999_99, estimated: 0, missing: 0 },
        { variantId: "fxvariant-clay", itemLabel: "White clay", stockUnit: "piece", units: 940, value: 98_271_900, estimated: 1, missing: 0 },
        { variantId: "fxvariant-aloe", itemLabel: "Aloe gel", stockUnit: "piece", units: 120, value: 40_000_000, estimated: 0, missing: 0 },
        { variantId: "fxvariant-salt", itemLabel: "Sea salt for foot baths, coarse, from the salt farm · 5 kg", stockUnit: "piece", units: 14, value: 0, estimated: 0, missing: 3 },
      ],
    }),
    "commerce/stockMargins:losses": () => ({
      started: true, method: "fifo", valuing: false, partial: false, counted: [],
      rows: [
        lossRow({}),
        lossRow({ kind: "count", reasonCode: "found", lostUnits: 0, lostValue: 0, foundUnits: 4_321, foundValue: 99_999_999_99, net: -99_999_999_99 }),
        lossRow({ kind: "transfer_short", reasonCode: null, branchName: "Long Beach Resort and Spa branch with a very long name", missing: 3, incomplete: true }),
        lossRow({ kind: "adjust", reasonCode: "Shelf collapsed in the store room after the storm on the night shift", estimated: 1, incomplete: true }),
      ],
      totals: { lostUnits: 29_628, lostValue: 450_000_000, foundUnits: 4_321, foundValue: 99_999_999_99, movements: 4_936, estimated: 1, missing: 3, net: -9_549_999_999, incomplete: true },
    }),
  },
});

function Report() {
  const [period, setPeriod] = useState<Period>("last12");
  return view === "margins"
    ? <StockMarginsView scope={scope} period={period} onPeriodChange={setPeriod} onShowNeedsCost={() => {}} isOwner notify={() => {}} />
    : view === "used" ? <StockUsedView scope={scope} month={null} onShowNeedsCost={() => {}} />
      : <StockLossesView scope={scope} month={null} onShowNeedsCost={() => {}} />;
}

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={{ ...en, ...commerce }}>
    <div className="flex min-h-dvh bg-background text-foreground">
      <aside aria-label="Sidebar" className="hidden w-64 shrink-0 border-r border-border md:block" />
      <main className="min-w-0 flex-1 p-4 sm:p-6" data-fixture-ready="">
        <h1 className="mb-3 font-serif text-xl">Valuation</h1>
        <Report />
      </main>
    </div>
  </IntlProvider>,
);
