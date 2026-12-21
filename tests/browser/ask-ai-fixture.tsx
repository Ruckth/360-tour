import { UNDO_CHAIN_MAX, undoChainState } from "convex/shared/staffTasks";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { IntlProvider } from "use-intl";
import { createRoot } from "react-dom/client";
import type { CSSProperties } from "react";
import { AskAiView } from "@/components/admin/ask-ai/AskAiView";
import type { AskAiChange, AskAiTask, ChangeStatus } from "@/components/admin/ask-ai/ask-ai-types";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import commerceEn from "../../messages/commerce/en.json";
import commerceTh from "../../messages/commerce/th.json";
import { serverView } from "../support/ask-ai-view";
import { notifyFixtureStore, registerFixtureBackend, registerFixtureFunctions } from "./convex-mock";
import "@/app.css";

/*
 * The Ask AI page on an in-memory list of changes, with the Tasks menu's prepare, Confirm, Cancel and Undo answered
 * by the fixture. Query parameters:
 *   lang=th        Thai
 *   scenario=states  one card in every state, with long values, and a full Recent changes list
 *   undo=1         the resume-email task is reversible, so a confirmed card shows Undo
 *   chat=1         the AI chat is on (ASK_AI_ENABLED=1); without it the page is the cards alone. A sent message gets a
 *                  reply after a short wait: a question with quick replies when it mentions a SKU, otherwise a card.
 *                  A phone tab bar is drawn at the bottom, as in the admin shell.
 *   scenario=conversation  (with chat=1) a long open chat: a card under its reply, an open question, and an older chat
 *   scenario=redo  a change undone and then put back by a redo (A ← B undo ← C redo); C can be undone again
 *   chats=35       (with chat=1) that many more older chats, so the Chats list pages ("Show older chats", 30 a page)
 *   scenario=cost  the cost method task: its high-impact card waiting for the approval reference to be typed, a done
 *                  change with "Undo until" its start, its undo card waiting, and one already undone. The Tasks menu
 *                  offers the task with its form.
 */
const params = new URLSearchParams(location.search);
const thai = params.get("lang") === "th";
const reversible = params.get("undo") === "1";
const chatOn = params.get("chat") === "1";
/** The admin shell's phone tab bar height (--admin-tab-bar), so the composer can be checked to sit above it. */
const TAB_BAR_PX = 64;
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
    undoOf: null, undoneBy: null, undoChain: { role: null, latest: null, inPlace: true }, undo: reversible ? { kind: "reverse" } : { kind: "none" },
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

/*
 * scenario=redo: A ran, B undid it, C (the undo of B) redid it, so A's effect is back in place. Undoing C takes it off
 * again. Each change's chain is worked out from the store at read time (withChain), as the server does.
 */
if (params.get("scenario") === "redo") {
  const at = now - 12 * MIN;
  const ran = { status: "confirmed" as const, resolvedAt: at, undo: { kind: "reverse" as const }, result: [{ label: "resumedEmails", value: { type: "count" as const, count: 37 } }] };
  store.push(
    make({ id: "fx-a", ...ran, undoneBy: "fx-b" }),
    make({ id: "fx-b", ...ran, undoOf: "fx-a", undoneBy: "fx-c" }),
    make({ id: "fx-c", ...ran, undoOf: "fx-b", undoable: true }),
  );
}

/*
 * scenario=cost: Ask AI's cost method job (change_cost_method). The method moves from FIFO to weighted average at resort
 * midnight on 1 Jan 2027, which is also when its Undo stops. Use it with the browser clock fixed in December 2026. Cards:
 * waiting (typed field, no hint), done, its undo card, one undone, that undo, and a redo of it asking for the reference again.
 */
const costScenario = params.get("scenario") === "cost";
const costTask: AskAiTask = { kind: "change_cost_method", op: "update", impact: "high", undo: "reverse", ownerOnly: true, typedField: "approvalRef" };
const COST_STARTS = Date.UTC(2026, 11, 31, 17);
const COST_REF = "RD 0702/2569-118";
const costArgs = { method: "average", startDate: "2027-01-01", approvalRef: COST_REF, reason: "Approved by the Revenue Department" };
/** The card's rows: the method before → after, the day it starts and the approval reference (as the server builds them). */
const costRows = (from: string, to: string, approvalRef = COST_REF): AskAiChange["rows"] => [
  { label: "costMethod", before: { type: "method", method: from }, value: { type: "method", method: to } },
  { label: "startsOn", value: { type: "date", date: "2027-01-01" } },
  { label: "approvalRef", value: { type: "text", text: approvalRef } },
];
const costOutcome = (waiting: boolean): AskAiChange["rows"] => [{ label: "costChange", value: { type: "state", on: waiting } }];
const makeCost = (over: Partial<AskAiChange> = {}) => make({
  kind: costTask.kind, op: "update", impact: "high", rows: costRows("fifo", "average"), args: costArgs,
  typed: { fieldKey: "approvalRef", expected: COST_REF, hideHint: true }, undo: { kind: "until", until: COST_STARTS }, ...over,
});
/** The undo card's rows: the waiting change it cancels, the start it would have had, the method that stays. */
const cancelRows = (approvalRef = COST_REF): AskAiChange["rows"] => [
  { label: "cancelsChangeTo", value: { type: "method", method: "average" } },
  { label: "plannedStart", value: { type: "date", date: "2027-01-01" } },
  { label: "staysOn", value: { type: "method", method: "fifo" } },
  { label: "approvalRef", value: { type: "text", text: approvalRef } },
];
/** An undo card of a cost change: from that day the method stays, instead of moving. */
const makeCostUndo = (undoOf: string, over: Partial<AskAiChange> = {}) => make({
  kind: costTask.kind, op: "update", impact: "normal", rows: cancelRows(), args: null, typed: null,
  undoOf, undo: { kind: "reverse" }, ...over,
});
/** A redo card of a cost change: it records the change again, so it asks for the approval reference again. */
const makeCostRedo = (undoOf: string, approvalRef: string, over: Partial<AskAiChange> = {}) => make({
  kind: costTask.kind, op: "update", impact: "high", rows: costRows("fifo", "average", approvalRef), args: null,
  typed: { fieldKey: "approvalRef", expected: approvalRef, hideHint: true }, undoOf, undo: { kind: "reverse" }, ...over,
});

if (costScenario) {
  const at = now - 12 * MIN;
  const ran = { status: "confirmed" as const, resolvedAt: at };
  store.push(
    makeCost({ id: "fx-cost-waiting", expiresAt: now + 8 * MIN }),
    makeCost({ id: "fx-cost-done", ...ran, result: costOutcome(true), undoable: true }),
    makeCostUndo("fx-cost-done", { id: "fx-cost-undo", expiresAt: now + 8 * MIN }),
    makeCost({ id: "fx-cost-undone", ...ran, result: costOutcome(true), rows: costRows("fifo", "average", "RD 0702/2569-097"), undoneBy: "fx-cost-undid" }),
    makeCostUndo("fx-cost-undone", { id: "fx-cost-undid", ...ran, rows: cancelRows("RD 0702/2569-097"), result: costOutcome(false), undoable: true }),
    makeCostRedo("fx-cost-undid", "RD 0702/2569-097", { id: "fx-cost-redo", expiresAt: now + 8 * MIN }),
  );
}

/** A change with its undo chain from the store, by the shared rule the server's change view uses. */
function withChain(change: AskAiChange): AskAiChange {
  const byId = (id: string | null) => store.find((candidate) => candidate.id === id);
  let depth = 0;
  for (let up = change.undoOf; up && depth <= UNDO_CHAIN_MAX; depth++) up = byId(up)?.undoOf ?? null;
  const links: { _id: string; status: ChangeStatus }[] = [];
  for (let next = change.undoneBy; next && links.length <= UNDO_CHAIN_MAX;) {
    const link = byId(next);
    if (!link) break;
    links.push({ _id: link.id, status: link.status });
    next = link.undoneBy;
  }
  return { ...change, undoChain: undoChainState(depth, links) };
}
const view = (change: AskAiChange) => serverView(withChain(change));

// ---------- The chat (chat=1) ----------

type FxMessage = { _id: string; role: "staff" | "assistant"; text: string; createdAt: number; notice: string | null; choices: string[] | null; changeId: string | null };
type FxThread = { _id: string; title: string; updatedAt: number; pendingSince: number | null; messages: FxMessage[] };
const threads: FxThread[] = [];
let messageCount = 0;
const message = (role: FxMessage["role"], text: string, createdAt: number, over: Partial<FxMessage> = {}): FxMessage =>
  ({ _id: `fx-m${++messageCount}`, role, text, createdAt, notice: null, choices: null, changeId: null, ...over });

if (chatOn && params.get("scenario") === "conversation") {
  const card = make({ source: "assistant", threadId: "fx-t1", createdAt: now - 20 * MIN, expiresAt: now + 8 * MIN, rows: longRows });
  store.push(card);
  threads.push(
    {
      _id: "fx-t1", title: "Resume the waiting emails and fix the coconut oil SKU", updatedAt: now - MIN, pendingSince: null,
      messages: [
        message("staff", "Maintenance is over. Can you restart the inbound emails that got stuck, and then fix the SKU of the organic cold-pressed coconut oil gift set?", now - 22 * MIN),
        message("assistant", "I prepared a card to resume the 37 waiting emails. Check it, then press Confirm. Nothing runs until you do.", now - 20 * MIN, { changeId: card.id }),
        message("staff", "Thanks. Now the coconut oil: set its SKU to COCONUT-OIL-LAVENDER-250ML-GIFT-0042-NEW", now - 5 * MIN),
        message("assistant", "Two products match. Which one keeps the new SKU?", now - 4 * MIN, {
          choices: ["Organic cold-pressed coconut oil with lavender 250 ml gift set", "Coconut oil 500 ml"],
        }),
      ],
    },
    { _id: "fx-t0", title: "Undo my last change", updatedAt: now - 3 * 86_400_000, pendingSince: null, messages: [message("staff", "Undo my last change", now - 3 * 86_400_000)] },
  );
}

for (let index = 1; index <= Number(params.get("chats") ?? 0); index++) {
  const at = now - (4 + index) * 86_400_000;
  threads.push({ _id: `fx-old-${index}`, title: `Older chat ${index}`, updatedAt: at, pendingSince: null, messages: [message("staff", `Older question ${index}`, at)] });
}

/** The AI's answer to a sent message, a moment later: a question when it is about a SKU, otherwise a card under the reply. */
function reply(thread: FxThread, text: string) {
  thread.pendingSince = Date.now();
  window.setTimeout(() => {
    const at = Date.now();
    if (/sku/i.test(text)) {
      thread.messages.push(message("assistant", "Which aloe gel do you mean?", at, { choices: ["Aloe gel 200 ml", "Aloe gel 500 ml"] }));
    } else {
      const card = make({ source: "assistant", threadId: thread._id, createdAt: at, expiresAt: at + 10 * MIN });
      store.push(card);
      thread.messages.push(message("assistant", "I prepared a card to resume the waiting emails. Check it, then press Confirm.", at + 1, { changeId: card.id }));
    }
    thread.pendingSince = null;
    thread.updatedAt = Date.now();
    notifyFixtureStore();
  }, 400);
}

/** The Chats list, paged like Convex's paginate (the cursor is the next row's index), so "Show older chats" works. */
registerFixtureBackend({
  handles: (name) => name === "concierge/staffAssistant:threads",
  read: (_name, args) => {
    const { numItems, cursor } = (args as { paginationOpts: { numItems: number; cursor: string | null } }).paginationOpts;
    const rows = [...threads].sort((a, b) => b.updatedAt - a.updatedAt).map(({ _id, title, updatedAt, pendingSince }) => ({ _id, title, updatedAt, pendingSince }));
    const start = cursor ? Number(cursor) : 0;
    const end = Math.min(start + Math.min(numItems, 30), rows.length);
    return { page: rows.slice(start, end), isDone: end >= rows.length, continueCursor: String(end) };
  },
  write: () => Promise.reject(new Error("The Chats list is read only")),
});

const settle = (id: string, status: ChangeStatus, over: Partial<AskAiChange> = {}) => {
  const index = store.findIndex((change) => change.id === id);
  if (index >= 0) store[index] = { ...store[index], status, ...over };
};

registerFixtureFunctions({
  queries: {
    "concierge/staffTasks/changes:recent": () => [...store].sort((a, b) => b.createdAt - a.createdAt).map(view),
    "concierge/staffTasks/changes:openPastWindow": () => [],
    "concierge/staffTasks/changes:get": (args) => {
      const found = store.find((change) => change.id === (args as { changeId: string }).changeId);
      return found ? view(found) : null;
    },
    "concierge/staffTasks/catalog:list": () => (costScenario ? [task, costTask] : [task]),
    "concierge/staffAssistant:status": () => ({ chatEnabled: chatOn }),
    "concierge/staffAssistant:thread": (args) => {
      const found = threads.find((thread) => thread._id === (args as { threadId: string }).threadId);
      return found ? {
        _id: found._id, title: found.title, pendingSince: found.pendingSince, messages: [...found.messages],
        changes: store.filter((change) => change.threadId === found._id).map(view),
      } : null;
    },
  },
  mutations: {
    "concierge/staffTasks/changes:prepare": (args) => {
      const { editOf, threadId, request } = args as { editOf?: string; threadId?: string; request?: { kind: string; args: typeof costArgs } };
      const edited = editOf ? store.find((change) => change.id === editOf) : undefined;
      if (editOf) settle(editOf, "replaced");
      const card = { createdAt: Date.now(), expiresAt: Date.now() + 10 * MIN, threadId: edited?.threadId ?? threadId ?? null };
      store.push(request?.kind === costTask.kind
        ? makeCost({ ...card, args: request.args, rows: costRows("fifo", request.args.method, request.args.approvalRef), typed: { fieldKey: "approvalRef", expected: request.args.approvalRef, hideHint: true } })
        : make(card));
      return { changeId: store.at(-1)!.id };
    },
    "concierge/staffAssistant:send": (args) => {
      const { threadId, text } = args as { threadId?: string; text: string };
      let thread = threads.find((candidate) => candidate._id === threadId);
      if (!thread) {
        thread = { _id: `fx-t${threads.length + 2}`, title: text.slice(0, 80), updatedAt: Date.now(), pendingSince: null, messages: [] };
        threads.push(thread);
      }
      const sent = message("staff", text, Date.now());
      thread.messages.push(sent);
      thread.updatedAt = Date.now();
      reply(thread, text);
      return { threadId: thread._id, messageId: sent._id };
    },
    "concierge/staffAssistant:newThread": () => {
      const thread: FxThread = { _id: `fx-t${threads.length + 2}`, title: "", updatedAt: Date.now(), pendingSince: null, messages: [] };
      threads.push(thread);
      return thread._id;
    },
    "concierge/staffTasks/changes:confirm": (args) => {
      const { changeId } = args as { changeId: string };
      const target = store.find((change) => change.id === changeId)!;
      // A cost change or its redo leaves it waiting; its undo takes it back.
      const result = target.kind === costTask.kind ? costOutcome(!target.undoOf || target.typed !== null) : [{ label: "resumedEmails", value: { type: "count" as const, count: 37 } }];
      settle(changeId, "confirmed", { resolvedAt: Date.now(), result, undoable: target.undo.kind !== "none" });
      if (target.undoOf) settle(target.undoOf, "confirmed", { undoneBy: changeId, undoable: false });
      return null;
    },
    "concierge/staffTasks/changes:cancel": (args) => {
      const { changeId, reason } = args as { changeId: string; reason?: string };
      settle(changeId, "cancelled", { resolvedAt: Date.now(), cancelReason: reason ?? null });
      return null;
    },
    "concierge/staffTasks/changes:prepareUndo": (args) => {
      const { changeId, threadId } = args as { changeId: string; threadId?: string };
      const card = { createdAt: Date.now(), expiresAt: Date.now() + 10 * MIN, undoOf: changeId, undo: { kind: "reverse" as const }, threadId: threadId ?? null };
      const original = store.find((change) => change.id === changeId);
      const costCard = () => {
        // Undoing an undo is a redo: it asks for the approval reference shown on the undo card again.
        const ref = original?.rows.find((row) => row.label === "approvalRef")?.value;
        return original?.undoOf && ref?.type === "text" ? makeCostRedo(changeId, ref.text, card) : makeCostUndo(changeId, card);
      };
      store.push(original?.kind === costTask.kind ? costCard() : make(card));
      return { changeId: store.at(-1)!.id };
    },
  },
});

document.documentElement.lang = thai ? "th" : "en";
createRoot(document.getElementById("root")!).render(
  <IntlProvider locale={thai ? "th" : "en"} timeZone="Asia/Bangkok" messages={thai ? commerceTh : commerceEn}>
    <StaffAccessProvider access={access}>
      <main
        data-fixture-ready=""
        className="min-h-dvh bg-background text-foreground"
        style={chatOn ? ({ "--admin-tab-bar": `${TAB_BAR_PX}px`, paddingBottom: TAB_BAR_PX } as CSSProperties) : undefined}
      >
        <h1 className="sr-only">Ask AI</h1>
        <AskAiView />
      </main>
      {chatOn ? <nav data-fixture-tab-bar="" aria-label="Fixture tab bar" className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card" style={{ height: TAB_BAR_PX }} /> : null}
    </StaffAccessProvider>
  </IntlProvider>,
);
