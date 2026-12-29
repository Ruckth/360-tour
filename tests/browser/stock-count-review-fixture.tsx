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
 * Stock › Counts › one sent round, on in-memory data. Query parameters:
 *   (none)       a lead reviewing a blind whole-branch round: tiles, changed lines, reasons, send back, approve
 *   as=counter   a counter on a recount: two lines came back, one to them and one to someone else
 * Each mutation lands on `window.countCalls` as [name, args].
 */
const params = new URLSearchParams(location.search);
const counter = params.get("as") === "counter";
const calls: [string, unknown][] = [];
Object.assign(window, { countCalls: calls });

// `?dating=1`: the count was made in an earlier month, so approving asks which month it counts in.
const dating = params.has("dating");
const start = Date.UTC(2026, dating ? 10 : 11, 15, 2);
const sent = start + 3_600_000;
const header = () => ({
  _id: "fxsession", state: counter ? "recount" : "review", scope: { kind: "branch" }, scopeLabel: "Whole branch", blind: true, salesMode: "keep",
  partial: false, recountUnits: 4, recountRound: counter ? 1 : 0, counters: [], createdByLabel: "Ploy", startedAt: start, lastActivityAt: sent,
  submittedAt: sent, selfApproved: false, lineCapReached: false, prepareFailed: false, revision: 7, totals: { lines: 148, counted: counter ? 146 : 148, newStock: 0 },
  recountForYou: counter ? { lines: 1, atLeast: false } : null,
  permissions: counter
    ? { canCount: true, notCounter: false, canLead: false, canSend: true, canCancel: false, canAddItems: false }
    : { canCount: false, notCounter: false, canLead: true, canSend: false, canCancel: true, canAddItems: false },
});
const review = {
  _id: "fxsession", state: "review", revision: 7, scope: { kind: "branch" }, scopeLabel: "Whole branch", blind: true, partial: false,
  recountUnits: 4, createdByLabel: "Ploy", startedAt: start, submittedAt: sent,
  totals: {
    lines: 148, counted: 148, changed: 3, overRule: 2, match: 145, short: { lines: 2, units: 6 }, over: { lines: 1, units: 20 },
    missingReasons: dating ? 0 : 2, newStock: 0, lotCodeTaken: 0, tooManyFoundLots: false,
    belowZero: { lines: 0, atLeast: false }, recountLines: { lines: 0, atLeast: false },
  },
  approval: { status: "ready", selfApproval: false, counted: { lines: 0, atLeast: false }, activeLeads: 2 },
  posting: { posted: 0, skipped: 0, selfApproved: false, stopped: false, skipsLineOnRetry: false, fullCount: false, unlockedBlock: false },
  permissions: { canSendBack: true, canSetReasons: true, canApprove: true, canRetryPosting: false },
};
let seq = 0;
const reviewLine = (label: string, over: Record<string, unknown>) => ({
  _id: `fxline-${++seq}`, variantId: `fxvariant-${seq}`, label, status: "counted", countedQty: 23, countedAt: sent - 600_000,
  countedByLabel: "nok@auraliscove.co", snapshotOnHand: 25, systemAtCount: 25, diff: -2, overRule: false, recountRound: 0, revision: 3,
  onHandNow: 25, afterPosting: 23, negativeAfterPosting: false, posted: false, ...over,
});
const reviewLines = [
  reviewLine("Coconut body scrub 250 ml", { lotId: "fxlot-1", lotCode: "L-0415", lotExpiresAt: start + 90 * 86_400_000 }),
  reviewLine("Singha 330 ml", { systemAtCount: 48, countedQty: 44, diff: -4, overRule: true, countedByLabel: "ben@auraliscove.co", onHandNow: 47, afterPosting: 43 }),
  reviewLine("Disposable massage sheet", { systemAtCount: 80, countedQty: 100, diff: 20, overRule: true, reasonCode: "entry_error" }),
];
const sheetLine = (label: string, over: Record<string, unknown>) => ({
  _id: `fxline-${++seq}`, variantId: `fxvariant-${seq}`, label, status: "recount", recountRound: 1, revision: 4, canCount: true, countedByYou: false, ...over,
});
const recountLines = [
  sheetLine("Singha 330 ml", {}),
  sheetLine("Shampoo amenity 30 ml", { canCount: false }),
];

const record = (name: string) => (args: unknown) => { calls.push([name, args]); return null; };
registerFixtureFunctions({
  queries: {
    "commerce/stockCount:countSession": header,
    "commerce/stockCount:countReview": () => review,
    "commerce/stockCount:countReviewLines": () => reviewLines,
    "commerce/stockCount:countLines": (args) => {
      const status = (args as { status?: string }).status;
      return counter ? recountLines.filter((line) => !status || line.status === status) : [];
    },
    "commerce/stockCount:countItemLines": () => [],
    "commerce/stockCount:countStartOptions": () => ({ bins: [], counters: [{ staffGrantId: "fxgrant-ben", label: "Ben" }, { staffGrantId: "fxgrant-nok", label: "Nok" }] }),
    "commerce/stockCount:countSalesWindow": () => [],
    "commerce/stockCount:countDating": () => (dating ? { month: "2026-11", closed: false, checked: 3, today: 1, more: false } : null),
    "commerce/stock:access": () => ({ read: true, lead: !counter, blockUnlocked: false, countRecountUnits: 4, lastFullCountAt: null, canStartCount: !counter, canCount: true }),
  },
  mutations: {
    "commerce/stockCount:setCountReasons": record("setCountReasons"),
    "commerce/stockCount:sendBackForRecount": record("sendBackForRecount"),
    "commerce/stockCount:approveCount": record("approveCount"),
    "commerce/stockCount:saveCounts": (args) => {
      const { entries } = args as { entries: { lineId: string; quantity: number; clientKey: string }[] };
      calls.push(["saveCounts", entries]);
      return { results: entries.map((entry) => ({ kind: "saved", lineId: entry.lineId, clientKey: entry.clientKey, countedQty: entry.quantity, revision: 5 })), revision: 8 };
    },
  },
});

const branch = { id: "fxbranch-samui" as Id<"branches">, key: "koh-samui", name: "Koh Samui", slug: "koh-samui", state: "active" as const };
const access: StaffAccessView = {
  email: counter ? "nok@auraliscove.co" : "ploy@auraliscove.co", role: "manager", pendingInvitation: null, companyScope: false, branches: [branch],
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
