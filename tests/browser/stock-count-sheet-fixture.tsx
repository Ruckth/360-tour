import type { Id } from "convex/_generated/dataModel";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { AdminBranchProvider } from "@/components/admin/branch/branch-context";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { CountSheet } from "@/components/stock/CountSheet";
import en from "../../messages/en.json";
import commerce from "../../messages/commerce/en.json";
import { registerFixtureFunctions } from "./convex-mock";
import "@/app.css";

/*
 * Stock › Counts › one round on the phone count sheet, on an in-memory round. Query parameters:
 *   open         blind off (system numbers as stock is now, Different, All lots match)
 *   theme=dark   the dark theme
 * Each save lands on `window.countSaves` (the entries that landed), and the round's lines and totals update.
 * A replayed client key returns its stored result and lands nothing, as on the server; `window.countSent`
 * lists every entry received. The round is kept in the browser's storage, so it outlives a closed page.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const blind = !params.has("open");

type Line = {
  _id: string; variantId: string; lotId?: string; label: string; sku?: string; barcode?: string; status: "pending" | "counted" | "recount";
  countedQty?: number; countedAt?: number; recountRound: number; revision: number; addedAfterStart?: boolean; newStockPending?: boolean;
  lotCode?: string; lotExpiresAt?: number; foundLot?: undefined; systemAtCount?: number; snapshotOnHand: number;
  /** Stock now, when a sale moved it since the start. */
  onHand?: number;
};
const day = 86_400_000;
const start = Date.UTC(2026, 11, 15, 2);
const lines: Line[] = [
  { _id: "fxline-robe", variantId: "fxvariant-robe", label: "Spa robe · White / M", sku: "ROBE-WM", barcode: "8850001", status: "pending", recountRound: 0, revision: 0, snapshotOnHand: 12 },
  { _id: "fxline-oil", variantId: "fxvariant-oil", label: "Lemongrass massage oil 250 ml", sku: "OIL-LG-250", status: "pending", recountRound: 0, revision: 0, snapshotOnHand: 7, onHand: 6 },
  { _id: "fxline-serum-1", variantId: "fxvariant-serum", lotId: "fxlot-1", lotCode: "L-0412", lotExpiresAt: start - 3 * day, label: "Vitamin C serum 30 ml", sku: "SERUM-C30", status: "pending", recountRound: 0, revision: 0, snapshotOnHand: 2 },
  { _id: "fxline-serum-2", variantId: "fxvariant-serum", lotId: "fxlot-2", lotCode: "L-0440", lotExpiresAt: start + 90 * day, label: "Vitamin C serum 30 ml", sku: "SERUM-C30", status: "pending", recountRound: 0, revision: 0, snapshotOnHand: 9 },
  { _id: "fxline-toner", variantId: "fxvariant-toner", label: "Rose water toner 100 ml", sku: "TONER-R100", status: "pending", recountRound: 0, revision: 0, snapshotOnHand: 4, addedAfterStart: true, newStockPending: true },
];
const SERVER_KEY = "fixture.countServer";
const kept = JSON.parse(localStorage.getItem(SERVER_KEY) ?? "null") as { lines: Line[]; saves: unknown[]; sent: unknown[]; results: [string, unknown][] } | null;
if (kept) lines.splice(0, lines.length, ...kept.lines);
const saves: unknown[] = kept?.saves ?? [];
const sent: unknown[] = kept?.sent ?? [];
const results = new Map<string, unknown>(kept?.results ?? []);
const keep = () => localStorage.setItem(SERVER_KEY, JSON.stringify({ lines, saves, sent, results: [...results] }));
Object.assign(window, { countSaves: saves, countSent: sent });

/** As from Convex, a row that didn't change is the same object the next time it is read. */
const rows = new Map<string, { text: string; row: unknown }>();
const steady = <Row extends { _id: string }>(row: Row): Row => {
  const text = JSON.stringify(row);
  if (rows.get(row._id)?.text !== text) rows.set(row._id, { text, row });
  return rows.get(row._id)!.row as Row;
};
const stockNow = (line: Line) => line.onHand ?? line.snapshotOnHand;
const sheetLine = (line: Line) => {
  const { snapshotOnHand, onHand, ...rest } = line;
  return steady(blind ? rest : { ...rest, snapshotOnHand, systemAtCount: line.systemAtCount, onHand: onHand ?? snapshotOnHand });
};
const totals = () => {
  const counted = lines.filter((line) => line.status === "counted").length;
  const newStock = lines.filter((line) => line.newStockPending).length;
  return blind ? { lines: lines.length, counted, newStock } : { lines: lines.length, counted, newStock, changed: 0, overRule: 0 };
};

registerFixtureFunctions({
  queries: {
    "commerce/stockCount:countSession": () => ({
      _id: "fxsession", state: "counting", scope: { kind: "branch" }, scopeLabel: "Whole branch", blind, salesMode: "keep", partial: false,
      recountUnits: 4, counters: [], createdByLabel: "Ploy", startedAt: start, lastActivityAt: start, selfApproved: false,
      lineCapReached: false, prepareFailed: false, totals: totals(), revision: 1,
      permissions: { canCount: true, notCounter: false, canLead: true, canSend: true, canCancel: true, canAddItems: false },
    }),
    "commerce/stockCount:countLines": (args) => {
      const status = (args as { status?: string }).status;
      return lines.filter((line) => !status || line.status === status).map(sheetLine);
    },
    "commerce/stockCount:countItemLines": (args) => lines.filter((line) => line.variantId === (args as { variantId: string }).variantId).map(sheetLine),
  },
  mutations: {
    "commerce/stockCount:saveCounts": (args) => {
      const { entries } = args as { entries: { lineId: string; quantity: number; clientKey: string; matchSystem?: boolean }[] };
      sent.push(...entries);
      const answer = {
        results: entries.map((entry) => {
          const prior = results.get(entry.clientKey);
          if (prior) return prior;
          saves.push(entry);
          const line = lines.find((row) => row._id === entry.lineId)!;
          // "Matches the system" counts the balance at the save.
          const countedQty = entry.matchSystem ? stockNow(line) : entry.quantity;
          Object.assign(line, {
            countedQty, status: "counted", countedAt: Date.now(), revision: line.revision + 1, newStockPending: undefined, systemAtCount: stockNow(line),
          });
          const result = { kind: "saved", lineId: line._id, clientKey: entry.clientKey, countedQty, revision: line.revision };
          results.set(entry.clientKey, result);
          return result;
        }),
        revision: 2,
      };
      keep();
      return answer;
    },
  },
});

const branch = { id: "fxbranch-samui" as Id<"branches">, key: "koh-samui", name: "Koh Samui", slug: "koh-samui", state: "active" as const };
const access: StaffAccessView = {
  email: "ploy@auraliscove.co", role: "manager", pendingInvitation: null, companyScope: false, branches: [branch],
  marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: false, settings: false, bookings: true, services: true, customers: true,
    orders: true, chats: true, properties: true, roster: true, reports: true, marketing: false,
  },
};

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={{ ...en, ...commerce }}>
    <ConfirmProvider>
      <StaffAccessProvider access={access}>
        <AdminBranchProvider>
          <main className="min-h-dvh bg-background p-4 text-foreground" data-fixture-ready="">
            <CountSheet sessionId={"fxsession" as Id<"stockCountSessions">} />
          </main>
        </AdminBranchProvider>
      </StaffAccessProvider>
    </ConfirmProvider>
  </IntlProvider>,
);
