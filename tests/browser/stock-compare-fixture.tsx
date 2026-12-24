import type { Id } from "convex/_generated/dataModel";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StockCompareView } from "@/components/stock/StockCompareView";
import type { CompareBranch, CompareRow } from "@/components/stock/stock-compare";
import en from "../../messages/en.json";
import commerce from "../../messages/commerce/en.json";
import { registerFixtureFunctions } from "./convex-mock";
import { enableLiveNavigation } from "./navigation-mock";
import "@/app.css";

/*
 * Stock › Balances › All branches on fixture data: four branches, so the grid scrolls sideways on a phone. Query parameters:
 *   cannotSend   the viewer may not raise transfers (no Request a transfer shortcut)
 *   theme=dark   the dark theme
 *   filter=low|out  open on the Low or out / Out of stock list (the page's URL carries it, as in Balances)
 *   commitDelay=<ms>  a URL change lands that long after it is asked for, as the router's does
 */
const params = new URLSearchParams(location.search);
enableLiveNavigation({ commitDelayMs: Number(params.get("commitDelay") ?? 0) });
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const canSendFrom = !params.has("cannotSend");

const id = <T extends string>(value: string) => value as Id<T & "branches">;
const branches: CompareBranch[] = [
  { branchId: id("fxbranch-samui"), name: "Koh Samui", active: true, canSendFrom },
  { branchId: id("fxbranch-hilltop"), name: "Hilltop", active: true, canSendFrom },
  { branchId: id("fxbranch-market"), name: "Night market", active: true, canSendFrom },
  { branchId: id("fxbranch-long"), name: "Long Beach Resort and Spa branch with a very long name", active: true, canSendFrom },
];

const cell = (branch: number, over: Partial<CompareRow["cells"][number]>): CompareRow["cells"][number] => ({
  branchId: branches[branch].branchId, onHand: 0, onOrder: 0, inTransit: 0, hasBalance: true, needsRecount: false, alert: null, ...over,
});
const rows = [
  {
    variantId: "fxvariant-aloe", productId: "fxproduct-aloe", productName: "Aloe gel", label: "120 mL", sku: "SPA-ALOE-120", lotTracked: false,
    cells: [
      cell(0, { onHand: 14, reorderPoint: 4 }), cell(1, { onHand: 1, reorderPoint: 5, onOrder: 6, inTransit: 3, alert: "low" }),
      cell(2, { onHand: 0, reorderPoint: 2, alert: "out" }), cell(3, { onHand: 8 }),
    ],
  },
  {
    variantId: "fxvariant-scrub", productId: "fxproduct-scrub", productName: "Lemongrass and sea salt body scrub for sensitive skin", label: "Large jar", sku: "SPA-SCRUB-LRG-LEMONGRASS", lotTracked: false,
    cells: [cell(0, { onHand: 3 }), cell(1, { onHand: 22, onOrder: 10 }), cell(2, { onHand: 0, hasBalance: false }), cell(3, { onHand: 5, inTransit: 40, transitMore: true })],
  },
  {
    variantId: "fxvariant-robe", productId: "fxproduct-robe", productName: "Spa robe", label: "White / M", sku: "ROBE-WM", lotTracked: false,
    cells: [cell(0, { onHand: -2 }), cell(1, { onHand: 6, needsRecount: true }), cell(2, { onHand: 9 }), cell(3, { onHand: 0 })],
  },
] as unknown as CompareRow[];

registerFixtureFunctions({
  queries: {
    "commerce/stockCompare:balances": (args) => {
      const { filter } = args as { filter?: "low" | "out" };
      return filter ? rows.filter((row) => row.cells.some((cell) => filter === "low" ? cell.alert !== null : cell.alert === "out")) : rows;
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={{ ...en, ...commerce }}>
    <ConfirmProvider>
      <main className="min-h-dvh bg-background p-4 text-foreground" data-fixture-ready="">
        <h1 className="mb-3 font-serif text-xl">Balances</h1>
        <StockCompareView branches={branches} capped={false} />
      </main>
    </ConfirmProvider>
  </IntlProvider>,
);
