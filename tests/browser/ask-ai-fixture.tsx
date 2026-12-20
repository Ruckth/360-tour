import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { IntlProvider } from "use-intl";
import { createRoot } from "react-dom/client";
import { AskAiView } from "@/components/admin/ask-ai/AskAiView";
import type { AskAiChange, AskAiTask, ChangeStatus } from "@/components/admin/ask-ai/ask-ai-types";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import commerceEn from "../../messages/commerce/en.json";
import commerceTh from "../../messages/commerce/th.json";
import { serverView } from "../support/ask-ai-view";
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

const task: AskAiTask = { kind: "resume_waiting_email", op: "run", impact: "normal", undo: reversible ? "reverse" : "none", ownerOnly: true, typedField: null };
let sequence = 0;

function make(over: Partial<AskAiChange> = {}): AskAiChange {
  sequence += 1;
  const createdAt = now - (30 - sequence) * MIN;
  return {
    id: `fx-${sequence}`, kind: task.kind, op: "run", impact: "normal", status: "pending",
    rows: [
      { label: "waitingEmails", value: { type: "count", count: 37 } },
      { label: "inboundEmail", value: { type: "state", on: true } },
      { label: "maintenance", value: { type: "state", on: false } },
    ],
    result: null, progress: null, progressAt: null, claimedAt: null,
    createdAt, expiresAt: createdAt + 10 * MIN, resolvedAt: null, requesterName: "Narin", mine: true, source: "menu",
    undoOf: null, undoneBy: null, undo: reversible ? { kind: "reverse" } : { kind: "none" },
    undoable: false, undoRefusal: null, cancelReason: null, refusal: null, typed: null, args: null, ...over,
  };
}

const store: AskAiChange[] = [];

/** The long values a phone has to fit: a product name, a SKU and a date on one before → after row. */
const longRows: AskAiChange["rows"] = [
  { label: "waitingEmails", before: { type: "text", text: "Organic cold-pressed coconut oil with lavender and chamomile 250 ml gift set" }, value: { type: "sku", sku: "COCONUT-OIL-LAVENDER-250ML-GIFT-0042" } },
  { label: "inboundEmail", before: { type: "date", date: "2027-01-31" }, value: { type: "money", satang: 123456789 } },
];

if (params.get("scenario") === "states") {
  const at = now - 12 * MIN;
  store.push(
    make({ status: "pending", rows: longRows, expiresAt: now + 8 * MIN }),
    make({ status: "pending", impact: "high", expiresAt: now + 8 * MIN, typed: { fieldKey: "waitingEmails", expected: "RD-65bis-2026-1182" }, undo: { kind: "until", until: Date.UTC(2027, 0, 31) } }),
    make({ status: "running", expiresAt: now + 8 * MIN, claimedAt: now - 2 * MIN, progressAt: now - MIN, progress: [{ label: "resumedEmails", value: { type: "count", count: 13 } }] }),
    make({ status: "confirmed", resolvedAt: at, undo: { kind: "reverse" }, undoable: true, rows: longRows, result: [{ label: "resumedEmails", value: { type: "count", count: 37 } }] }),
    make({ status: "confirmed", resolvedAt: at, undo: { kind: "reverse" }, undoable: false, undoRefusal: { reasonKey: "window_passed" } }),
    make({ id: "fx-undone", status: "confirmed", resolvedAt: at, undoneBy: "fx-undo" }),
    make({ id: "fx-undo", status: "confirmed", resolvedAt: at, undoOf: "fx-undone", undo: { kind: "reverse" }, undoable: true }),
    make({ status: "cancelled", resolvedAt: at, cancelReason: "Wrong variant, the other one keeps the SKU and I will redo it tomorrow" }),
    make({ status: "expired" }),
    make({ status: "stale", refusal: { reasonKey: "changed_since" } }),
    make({ status: "failed", resolvedAt: at, refusal: { reasonKey: "inbound_off" } }),
    make({ status: "failed", resolvedAt: at, claimedAt: now - 20 * MIN, refusal: { reasonKey: "maintenance_on" }, progress: [{ label: "resumedEmails", value: { type: "count", count: 50 } }] }),
    make({ status: "replaced" }),
  );
}

/*
 * scenario=long: Recent changes rows with the longest date forms ("Yesterday 23:48", "12 Dec, 16:40" and Thai's) and a long
 * owner's name beside "Show the undo", "Undo" and a badge. Use it with the browser clock fixed at resort midday on 19 Dec 2026.
 */
if (params.get("scenario") === "long") {
  const yesterdayLate = now - (12 * 60 + 12) * MIN;
  const earlier = Date.UTC(2026, 11, 12, 9, 40);
  const owner = "Wanichaphong Sirisuwannaphum";
  const at = yesterdayLate + 5 * MIN;
  store.push(
    make({ id: "fx-long-undone", status: "confirmed", createdAt: yesterdayLate, resolvedAt: at, undoneBy: "fx-long-undo", requesterName: owner, mine: false }),
    make({ id: "fx-long-undo", status: "confirmed", createdAt: yesterdayLate + MIN, resolvedAt: at, undoOf: "fx-long-undone", undo: { kind: "reverse" }, undoable: true }),
    make({ id: "fx-long-mine", status: "confirmed", createdAt: yesterdayLate - MIN, resolvedAt: at, undo: { kind: "reverse" }, undoable: true }),
    make({ id: "fx-long-theirs", status: "confirmed", createdAt: earlier, resolvedAt: earlier + MIN, undo: { kind: "reverse" }, undoable: true, requesterName: owner, mine: false }),
    make({ id: "fx-long-waiting", status: "pending", createdAt: yesterdayLate - 2 * MIN, expiresAt: now + 8 * MIN, requesterName: owner, mine: false }),
    make({ id: "fx-long-old", status: "confirmed", createdAt: earlier - 5 * MIN, resolvedAt: earlier, undoneBy: "fx-long-undo", requesterName: owner, mine: false }),
  );
}

const settle = (id: string, status: ChangeStatus, over: Partial<AskAiChange> = {}) => {
  const index = store.findIndex((change) => change.id === id);
  if (index >= 0) store[index] = { ...store[index], status, ...over };
};

registerFixtureFunctions({
  queries: {
    "concierge/staffTasks/changes:recent": () => [...store].sort((a, b) => b.createdAt - a.createdAt).map(serverView),
    "concierge/staffTasks/changes:get": (args) => {
      const found = store.find((change) => change.id === (args as { changeId: string }).changeId);
      return found ? serverView(found) : null;
    },
    "concierge/staffTasks/catalog:list": () => [task],
  },
  mutations: {
    "concierge/staffTasks/changes:prepare": (args) => {
      const { editOf } = args as { editOf?: string };
      if (editOf) settle(editOf, "replaced");
      store.push(make({ createdAt: Date.now(), expiresAt: Date.now() + 10 * MIN }));
      return { changeId: store.at(-1)!.id };
    },
    "concierge/staffTasks/changes:confirm": (args) => {
      const { changeId } = args as { changeId: string };
      const target = store.find((change) => change.id === changeId)!;
      settle(changeId, "confirmed", { resolvedAt: Date.now(), result: [{ label: "resumedEmails", value: { type: "count", count: 37 } }], undoable: target.undo.kind === "reverse" });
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
      return { changeId: store.at(-1)!.id };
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
