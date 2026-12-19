import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { IntlProvider } from "use-intl";
import { createRoot } from "react-dom/client";
import { AskAiView } from "@/components/admin/ask-ai/AskAiView";
import type { AskAiChange, AskAiTask, ChangeStatus } from "@/components/admin/ask-ai/ask-ai-types";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import commerceEn from "../../messages/commerce/en.json";
import commerceTh from "../../messages/commerce/th.json";
import { registerFixtureFunctions } from "./convex-mock";
import "@/app.css";

/*
 * The Ask AI page on an in-memory list of changes, with the Tasks menu's prepare, Confirm, Cancel and Undo answered
 * by the fixture. Query parameters:
 *   lang=th        Thai
 *   scenario=states  one card in every state, with long values, and a full Recent changes list
 *   undo=1         the resume-email task is reversible, so a confirmed card shows Undo
 */
const params = new URLSearchParams(location.search);
const thai = params.get("lang") === "th";
const reversible = params.get("undo") === "1";
const MIN = 60_000;
const now = Date.now();

const access: StaffAccessView = {
  email: "narin@auraliscove.co", role: "owner", pendingInvitation: null, companyScope: true, branches: [], marketingInvitation: null, marketingRole: null,
  cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: true, settings: true, bookings: true, services: true, customers: true,
    orders: true, chats: true, properties: true, roster: true, reports: true, marketing: true,
  },
};

const task: AskAiTask = { kind: "resumeWaitingEmail", op: "run", impact: "normal", undo: reversible ? "reverse" : "none", ownerOnly: true };
let sequence = 0;

function make(over: Partial<AskAiChange> = {}): AskAiChange {
  sequence += 1;
  const createdAt = now - (30 - sequence) * MIN;
  return {
    id: `fx-${sequence}`, kind: task.kind, op: "run", impact: "normal", status: "pending",
    rows: [
      { labelKey: "waiting", value: { type: "count", count: 37, unit: "inboundEmail" } },
      { labelKey: "inbound", value: { type: "choice", key: "inboundOn" } },
    ],
    createdAt, expiresAt: createdAt + 10 * MIN, resolvedAt: null, requesterName: "Narin", mine: true, source: "menu",
    undoOf: null, undoneBy: null, undo: reversible ? { kind: "reverse" } : { kind: "none", reasonKey: "resumeEmail" },
    undoable: false, undoRefusal: null, cancelReason: null, refusal: null, typed: null, progress: null, args: {}, ...over,
  };
}

const store: AskAiChange[] = [];

/** The long values a phone has to fit: a product name, a SKU and a date on one before → after row. */
const longRows: AskAiChange["rows"] = [
  { labelKey: "waiting", before: { type: "text", text: "Organic cold-pressed coconut oil with lavender and chamomile 250 ml gift set" }, after: { type: "sku", sku: "COCONUT-OIL-LAVENDER-250ML-GIFT-0042" } },
  { labelKey: "inbound", before: { type: "instant", at: Date.UTC(2027, 0, 31, 17) }, after: { type: "money", satang: 123456789 } },
];

if (params.get("scenario") === "states") {
  const at = now - 12 * MIN;
  store.push(
    make({ status: "pending", rows: longRows, expiresAt: now + 8 * MIN }),
    make({ status: "pending", impact: "high", expiresAt: now + 8 * MIN, typed: { fieldKey: "default", expected: "RD-65bis-2026-1182" }, undo: { kind: "until", until: Date.UTC(2027, 0, 31) } }),
    make({ status: "running", expiresAt: now + 8 * MIN, progress: { done: 13, total: 37 } }),
    make({ status: "confirmed", resolvedAt: at, undo: { kind: "reverse" }, undoable: true, rows: longRows }),
    make({ status: "confirmed", resolvedAt: at, undo: { kind: "reverse" }, undoable: false, undoRefusal: { reasonKey: "changedSince" } }),
    make({ status: "confirmed", resolvedAt: at, undoneBy: "x" }),
    make({ status: "cancelled", resolvedAt: at, cancelReason: "Wrong variant, the other one keeps the SKU and I will redo it tomorrow" }),
    make({ status: "expired" }),
    make({ status: "stale", refusal: { reasonKey: "changedSince" } }),
    make({ status: "refused", refusal: { reasonKey: "notOwner" } }),
    make({ status: "failed" }),
    make({ status: "replaced" }),
  );
}

const settle = (id: string, status: ChangeStatus, over: Partial<AskAiChange> = {}) => {
  const index = store.findIndex((change) => change.id === id);
  if (index >= 0) store[index] = { ...store[index], status, ...over };
};

registerFixtureFunctions({
  queries: {
    "concierge/staffTasks/changes:recent": () => [...store].sort((a, b) => b.createdAt - a.createdAt),
    "concierge/staffTasks/changes:tasks": () => [task],
  },
  mutations: {
    "concierge/staffTasks/changes:prepare": (args) => {
      const { editedFrom } = args as { editedFrom?: string };
      if (editedFrom) settle(editedFrom, "replaced");
      store.push(make({ createdAt: Date.now(), expiresAt: Date.now() + 10 * MIN }));
      return store.at(-1)!.id;
    },
    "concierge/staffTasks/changes:confirm": (args) => {
      const { changeId } = args as { changeId: string };
      const target = store.find((change) => change.id === changeId)!;
      settle(changeId, "confirmed", { resolvedAt: Date.now(), undoable: target.undo.kind === "reverse" && !target.undoOf });
      if (target.undoOf) settle(target.undoOf, "confirmed", { undoneBy: changeId, undoable: false });
      return null;
    },
    "concierge/staffTasks/changes:cancel": (args) => {
      const { changeId, reason } = args as { changeId: string; reason?: string };
      settle(changeId, "cancelled", { resolvedAt: Date.now(), cancelReason: reason ?? null });
      return null;
    },
    "concierge/staffTasks/changes:prepareUndo": (args) => {
      const { changeId } = args as { changeId: string };
      store.push(make({ createdAt: Date.now(), expiresAt: Date.now() + 10 * MIN, undoOf: changeId, undo: { kind: "reverse" } }));
      return store.at(-1)!.id;
    },
  },
});

document.documentElement.lang = thai ? "th" : "en";
createRoot(document.getElementById("root")!).render(
  <IntlProvider locale={thai ? "th" : "en"} timeZone="Asia/Bangkok" messages={thai ? commerceTh : commerceEn}>
    <StaffAccessProvider access={access}>
      <main data-fixture-ready="" className="min-h-dvh bg-background text-foreground">
        <h1 className="sr-only">Ask AI</h1>
        <AskAiView />
      </main>
    </StaffAccessProvider>
  </IntlProvider>,
);
