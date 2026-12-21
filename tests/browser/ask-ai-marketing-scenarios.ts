import { spendChipRange } from "convex/shared/spendRanges";
import { resortTodayIso } from "convex/shared/time";
import type { AskAiChange, AskAiTask, ChangeStatus } from "@/components/admin/ask-ai/ask-ai-types";
import { registerFixtureFunctions } from "./convex-mock";

/*
 * The Ask AI marketing tasks on the Ask AI fixture (tests/browser/ask-ai-fixture.tsx), for checks and before/after videos:
 *   scenario=mq-coupon-create   "Create a coupon": SONGKRAN15, 15% off villa stays until 15 Apr 2027, Songkran 2027
 *   scenario=mq-coupon-change   "Change a coupon": LONGSTAY20 extended 30 days
 *   scenario=mq-ad-spend        "Record ad spend": ฿18,450 of Meta ads for Songkran 2027, last 7 days
 *   scenario=mq-tracking-link   "Make a tracking link": Instagram bio · Songkran, opening Mossbell Pool Villa with SONGKRAN15
 *   state=waiting|done|undone   the card waiting for Confirm (default), done with Undo on, or undone with its undo card
 *                               (an undo that archived, as the coupon's does, has no Redo: archived is final)
 *   state=refused-archived      (mq-coupon-create, mq-ad-spend, mq-tracking-link) the card for Loy Krathong 2026, an ended
 *                               campaign archived before Confirm: it went stale with the archived-campaign refusal
 * The Tasks menu lists the four tasks with their forms on the Marketing lists below; Prepare, Confirm and Undo answer
 * with each task's own rows, so a capture can go waiting → Confirm → Undo → Confirm. With chat=1 a sent message gets
 * the scenario's card.
 */

type Make = (over?: Partial<AskAiChange>) => AskAiChange;
type Rows = AskAiChange["rows"];
export type MarketingFixture = {
  make: Make;
  store: AskAiChange[];
  settle: (id: string, status: ChangeStatus, over?: Partial<AskAiChange>) => void;
  baseTask: AskAiTask;
  now: number;
  /** The card (and the AI's words) a chat reply brings, for chat=1. */
  setChatCard: (card: (at: number, threadId: string) => { change: AskAiChange; text: string }) => void;
};

const MIN = 60_000;
const text = (value: string) => ({ type: "text" as const, text: value });
const choice = (value: string) => ({ type: "choice" as const, choice: value });
const date = (value: string) => ({ type: "date" as const, date: value });
const money = (satang: number) => ({ type: "money" as const, satang });

const CAMPAIGNS = [
  { _id: "fx-c-songkran", name: "Songkran 2027", status: "active" },
  { _id: "fx-c-newyear", name: "Christmas & New Year 2026", status: "active" },
  { _id: "fx-c-loy", name: "Loy Krathong 2026", status: "ended" },
  { _id: "fx-c-green", name: "Green Season Escape", status: "draft" },
];
const coupon = (_id: string, code: string, status: string, rules: Record<string, unknown>, campaignName?: string) => ({
  _id, _creationTime: 1, code, status, used: status === "paused" ? 3 : 12, held: 0, discountGranted: 0, currentVersion: 1, createdAt: 1, updatedAt: 1,
  updatedByEmail: "narin@auraliscove.co", system: false, ...(campaignName ? { campaignName } : {}),
  rules: { _id: `${_id}-v1`, _creationTime: 1, couponId: _id, version: 1, benefit: { kind: "percent", percent: 1500 }, scope: "accommodation", createdAt: 1, createdByEmail: "narin@auraliscove.co", ...rules },
});
const COUPONS = [
  coupon("fx-k-songkran", "SONGKRAN15", "active", { bookTo: "2027-04-15" }, "Songkran 2027"),
  coupon("fx-k-longstay", "LONGSTAY20", "active", { benefit: { kind: "percent", percent: 2000 }, bookTo: "2027-01-31", minNights: 5 }, "Christmas & New Year 2026"),
  coupon("fx-k-spa", "SPA500", "paused", { benefit: { kind: "fixed", amount: 50000 }, scope: "services" }),
  coupon("fx-k-loy", "LOYKRATHONG", "active", { benefit: { kind: "percent", percent: 1000 }, bookTo: "2026-12-31", stayTo: "2026-11-30" }, "Loy Krathong 2026"),
];
const villa = (_id: string, name: string, slug: string, status: string) => ({ _id, name, slug, status, pricePerNight: 650000, currency: "THB", maxGuests: 4, directDiscountPercent: 1000 });
const VILLAS = [
  villa("fx-v-mossbell", "Mossbell Pool Villa", "mossbell", "active"),
  villa("fx-v-lagoon", "Lagoon Suite", "lagoon-suite", "active"),
  villa("fx-v-teak", "Teak House", "teak-house", "draft"),
];

const TASKS: AskAiTask[] = [
  { kind: "create_coupon", op: "create", impact: "normal", undo: "reverse", ownerOnly: true, typedField: null },
  { kind: "change_coupon", op: "update", impact: "normal", undo: "reverse", ownerOnly: true, typedField: null },
  { kind: "record_ad_spend", op: "create", impact: "normal", undo: "reverse", ownerOnly: true, typedField: null },
  { kind: "make_tracking_link", op: "create", impact: "normal", undo: "reverse", ownerOnly: true, typedField: null },
];

/** One task's card: what it asks, its rows, what Confirm says, and its undo card's rows and result. */
type Script = { kind: string; ask: string; reply: string; args: Record<string, unknown>; rows: Rows; result: Rows; undoRows: Rows; undoResult: Rows };

function scripts(now: number): Record<string, Script> {
  const week = spendChipRange("last7", resortTodayIso(now));
  const spendRows: Rows = [
    { label: "campaign", value: text("Songkran 2027") },
    { label: "adSpend", value: money(1_845_000) },
    { label: "spendFrom", value: date(week.from) },
    { label: "spendTo", value: date(week.to) },
    { label: "spendNote", value: text("Meta ads") },
  ];
  return {
    "mq-coupon-create": {
      kind: "create_coupon",
      ask: "Make a 15% coupon SONGKRAN15 for villa stays, bookable until 15 April, for the Songkran campaign",
      reply: "I prepared a card for the coupon SONGKRAN15. Check it, then press Confirm. Nothing changes until you do.",
      args: { code: "SONGKRAN15", discount: 15, unit: "percent", applies_to: "stays", last_booking_day: "2027-04-15", campaign_id: "fx-c-songkran" },
      rows: [
        { label: "couponCode", value: text("SONGKRAN15") },
        { label: "discount", value: { type: "percent", basisPoints: 1500 } },
        { label: "appliesTo", value: choice("stays") },
        { label: "couponEnds", value: date("2027-04-15") },
        { label: "campaign", value: text("Songkran 2027") },
        { label: "couponStatus", value: choice("active") },
      ],
      result: [{ label: "couponCode", value: text("SONGKRAN15") }, { label: "couponStatus", value: choice("active") }],
      undoRows: [{ label: "couponCode", value: text("SONGKRAN15") }, { label: "couponStatus", before: choice("active"), value: choice("archived") }],
      undoResult: [{ label: "couponCode", value: text("SONGKRAN15") }, { label: "couponStatus", value: choice("archived") }],
    },
    "mq-coupon-change": {
      kind: "change_coupon",
      ask: "Extend LONGSTAY20 by 30 days",
      reply: "I prepared a card to extend LONGSTAY20 by 30 days. Check it, then press Confirm.",
      args: { coupon_id: "fx-k-longstay", action: "extend", extend_days: 30 },
      rows: [{ label: "couponCode", value: text("LONGSTAY20") }, { label: "couponEnds", before: date("2027-01-31"), value: date("2027-03-02") }],
      result: [{ label: "couponCode", value: text("LONGSTAY20") }, { label: "couponEnds", value: date("2027-03-02") }],
      undoRows: [{ label: "couponCode", value: text("LONGSTAY20") }, { label: "couponEnds", before: date("2027-03-02"), value: date("2027-01-31") }],
      undoResult: [{ label: "couponCode", value: text("LONGSTAY20") }, { label: "couponEnds", value: date("2027-01-31") }],
    },
    "mq-ad-spend": {
      kind: "record_ad_spend",
      ask: "Record ฿18,450 of Meta ads for Songkran over the last 7 days",
      reply: "I prepared a card to record ฿18,450 of ad spend for Songkran 2027. Check it, then press Confirm.",
      args: { campaign_id: "fx-c-songkran", amount_baht: 18450, range: "last7", note: "Meta ads" },
      rows: spendRows,
      result: spendRows.slice(0, 2),
      undoRows: [...spendRows, { label: "spendEntry", before: choice("recorded"), value: choice("deleted") }],
      undoResult: [...spendRows.slice(0, 2), { label: "spendEntry", value: choice("deleted") }],
    },
    "mq-tracking-link": {
      kind: "make_tracking_link",
      ask: "Make a link for my Instagram bio for Songkran that opens Mossbell with SONGKRAN15",
      reply: "I prepared a card for the link /instagram-bio-songkran. Check it, then press Confirm.",
      args: { name: "Instagram bio · Songkran", campaign_id: "fx-c-songkran", opens: "villa", villa_slug: "mossbell", coupon_id: "fx-k-songkran" },
      rows: [
        { label: "linkName", value: text("Instagram bio · Songkran") },
        { label: "shortLink", value: text("/instagram-bio-songkran") },
        { label: "campaign", value: text("Songkran 2027") },
        { label: "linkOpens", value: choice("villaPage") },
        { label: "villaPage", value: text("Mossbell Pool Villa") },
        { label: "linkCoupon", value: text("SONGKRAN15") },
        { label: "linkStatus", value: choice("active") },
      ],
      result: [{ label: "shortLink", value: text("/instagram-bio-songkran") }, { label: "linkStatus", value: choice("active") }],
      undoRows: [
        { label: "linkName", value: text("Instagram bio · Songkran") },
        { label: "shortLink", value: text("/instagram-bio-songkran") },
        { label: "linkStatus", before: choice("active"), value: choice("draft") },
      ],
      undoResult: [{ label: "shortLink", value: text("/instagram-bio-songkran") }, { label: "linkStatus", value: choice("draft") }],
    },
  };
}

/** Sets up a `mq-*` scenario; false for any other. */
export function setUpMarketingScenario(scenario: string | null, state: string | null, fx: MarketingFixture): boolean {
  const script = scenario ? scripts(fx.now)[scenario] : undefined;
  if (!script) return false;
  const { make, store, settle, now } = fx;
  const task = TASKS.find((candidate) => candidate.kind === script.kind)!;
  const card = (over: Partial<AskAiChange>) => make({ kind: script.kind, op: task.op, undo: { kind: "reverse" }, rows: script.rows, args: script.args, ...over });
  const at = now - 6 * MIN;
  // Archived is final: the server leaves an Undo that archived no Redo (its payload is closed from the moment it ran).
  const noRedo = script.undoResult.some((row) => row.value.type === "choice" && row.value.choice === "archived");
  const redo = noRedo ? { undoable: false, undoRefusal: { reasonKey: "irreversible" } } : { undoable: true };
  const campaignAt = script.rows.findIndex((row) => row.label === "campaign");
  if (state === "refused-archived" && campaignAt >= 0) {
    const rows = [...script.rows];
    rows.splice(campaignAt, 1, { label: "campaign", value: text("Loy Krathong 2026") }, { label: "campaignStatus", value: choice("ended") });
    store.push(card({ id: "fx-mq-refused", status: "stale", createdAt: now - 4 * MIN, expiresAt: now + 6 * MIN, resolvedAt: now - MIN, rows, refusal: { reasonKey: "campaign_archived" } }));
  } else if (state === "done") {
    store.push(card({ id: "fx-mq-done", status: "confirmed", createdAt: at - MIN, resolvedAt: at, result: script.result, undoable: true }));
  } else if (state === "undone") {
    store.push(
      card({ id: "fx-mq-undone", status: "confirmed", createdAt: at - 3 * MIN, resolvedAt: at - 2 * MIN, result: script.result, undoneBy: "fx-mq-undo" }),
      card({ id: "fx-mq-undo", status: "confirmed", createdAt: at - MIN, resolvedAt: at, undoOf: "fx-mq-undone", rows: script.undoRows, args: null, result: script.undoResult, ...redo }),
    );
  } else {
    store.push(card({ id: "fx-mq-waiting", status: "pending", createdAt: now - MIN, expiresAt: now + 9 * MIN }));
  }

  const prepared = (change: AskAiChange) => {
    store.push(change);
    return { changeId: change.id };
  };
  fx.setChatCard((createdAt, threadId) => ({ change: card({ source: "assistant", threadId, createdAt, expiresAt: createdAt + 10 * MIN }), text: script.reply }));
  registerFixtureFunctions({
    queries: {
      "concierge/staffTasks/catalog:list": () => [fx.baseTask, ...TASKS],
      "marketing/queries:listCampaignOptions": () => CAMPAIGNS,
      "marketing/queries:listCoupons": (args) => {
        const { status } = (args ?? {}) as { status?: string };
        return COUPONS.filter((row) => !status || row.status === status);
      },
      "marketing/queries:catalog": () => VILLAS,
    },
    mutations: {
      "concierge/staffTasks/changes:prepare": (args) => {
        const { request, editOf } = args as { request: { kind: string; args: Record<string, unknown> }; editOf?: string };
        if (editOf) settle(editOf, "replaced");
        const createdAt = Date.now();
        // What the form sent, for the spec to check.
        (window as unknown as { __mqPrepared?: unknown }).__mqPrepared = request;
        if (request.kind !== script.kind) return prepared(make({ createdAt, expiresAt: createdAt + 10 * MIN }));
        return prepared(card({ createdAt, expiresAt: createdAt + 10 * MIN, args: request.args }));
      },
      "concierge/staffTasks/changes:confirm": (args) => {
        const { changeId } = args as { changeId: string };
        const target = store.find((change) => change.id === changeId)!;
        const result = target.kind !== script.kind ? [{ label: "resumedEmails", value: { type: "count" as const, count: 37 } }]
          : target.undoOf ? script.undoResult : script.result;
        settle(changeId, "confirmed", { resolvedAt: Date.now(), result, ...(target.undoOf && target.kind === script.kind ? redo : { undoable: target.undo.kind === "reverse" }) });
        if (target.undoOf) settle(target.undoOf, "confirmed", { undoneBy: changeId, undoable: false });
        return null;
      },
      "concierge/staffTasks/changes:prepareUndo": (args) => {
        const { changeId } = args as { changeId: string };
        const original = store.find((change) => change.id === changeId)!;
        const createdAt = Date.now();
        // An undo card undoes; undoing it again (a redo) shows the change's own rows.
        const rows = original.undoOf ? script.rows : script.undoRows;
        return prepared(card({ createdAt, expiresAt: createdAt + 10 * MIN, undoOf: changeId, rows, args: null }));
      },
    },
  });
  return true;
}
