import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { AffiliateRow } from "convex/shared/marketingAffiliateTypes";
import { PROGRAMME_DEFAULTS } from "convex/shared/referralProgram";
import type { PayoutRow, PayoutRun } from "@/components/admin/marketing/affiliates/payouts/types";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";

/*
 * Marketing › Affiliates on fixture data: a Phuket resort's referral partners (van drivers, a tour desk,
 * a creator, an agency), this month's referrals waiting for a decision and January's payout run.
 * registerAffiliatesBackend() answers the screen's Convex functions from an in-memory store; the bulk
 * decision and its Undo move rows out of Review and back, and the needs-decision count follows.
 */
type LedgerRow = FunctionReturnType<typeof api.marketing.referralLedger.list>["rows"][number];
type Partner = AffiliateRow;

const MONTH = "2026-12";
const campaign = { _id: "campaign-partners" as Id<"marketingCampaigns">, name: "Partner referrals 2026", status: "active" as const };
const pid = (slug: string) => `aff-${slug}` as Id<"marketingAffiliates">;

function partner(slug: string, name: string, partnerType: Partner["partnerType"], codes: string[] = [], over: Partial<Partner> = {}): Partner {
  return {
    _id: pid(slug), _creationTime: 0, name, slug, campaignId: campaign._id, status: "active", partnerType,
    createdAt: Date.UTC(2026, 8, 1), updatedAt: Date.UTC(2026, 10, 20), updatedByEmail: "owner@resort.example",
    canonicalPath: `/r/${slug}`, linkStatus: "active", campaignName: campaign.name,
    coupons: codes.map((code, index) => ({ _id: `coupon-${slug}-${index}` as Id<"coupons">, code, status: "active" })),
    summary: { pending: 0, approved: 0, rejected: 0, reversed: 0, approvedNet: 0, partial: false },
    ...over,
  } as Partner;
}

const partners: Partner[] = [
  partner("wichai-van", "Khun Wichai Van Service", "driver", ["VAN500"]),
  partner("kata-taxi", "Kata Beach Taxi", "driver", ["KATA300"]),
  partner("somchai-tours", "Somchai Tours", "desk", ["SOMCHAI10"]),
  partner("lotus-travel", "Lotus Travel Bangkok", "agency", ["LOTUS"]),
  partner("anna", "Anna Krüger", "creator", ["ANNA10"]),
  partner("baan-suan", "Baan Suan Concierge", "desk", [], { status: "paused", linkStatus: "draft" }),
];

const candidate = (slug: string, origin: "link" | "coupon") => {
  const found = partners.find((row) => row.slug === slug)!;
  return { affiliateId: found._id, name: found.name, slug, origin, eligible: true };
};

function credit(id: string, ref: string, guest: string, net: number, flags: string[], over: Partial<LedgerRow> = {}): LedgerRow {
  return {
    _id: `credit-${id}` as Id<"affiliateCredits">, _creationTime: 0, sourceKey: `booking:${id}`, state: "pending", eligible: true,
    eligibleNet: net, approvedNet: 0, revision: 3, createdAt: Date.UTC(2026, 11, 12), updatedAt: Date.UTC(2026, 11, 12),
    label: guest, ref, stage: "review", payeeKind: "partner", expected: 0, releaseAt: null, completedAt: null, parts: [],
    prepicked: false, autoApproved: false, programVersion: 3, moneyMoved: false,
    snapshot: { capturedAt: Date.UTC(2026, 11, 12), flags, candidates: [] },
    candidates: [], flags,
    ...over,
  } as LedgerRow;
}
/** A booking made on the lobby tablet that a driver's link was last seen on: the busy-device check holds it. */
function lobbyBooking(id: string, ref: string, guest: string, net: number, slug: string) {
  const found = partners.find((row) => row.slug === slug)!;
  return credit(id, ref, guest, net, ["device_limit"], {
    affiliateId: found._id, affiliateName: found.name, payee: { kind: "partner", affiliateId: found._id },
    candidates: [candidate(slug, "link")],
  });
}

const initialReview = (): LedgerRow[] => [
  lobbyBooking("24117", "BK-24117", "Napat Chaiyaporn", 1_840_000, "kata-taxi"),
  lobbyBooking("24121", "BK-24121", "Pimchanok Wongsa", 980_000, "kata-taxi"),
  lobbyBooking("24126", "BK-24126", "Emma Lindqvist", 2_460_000, "wichai-van"),
  credit("24130", "BK-24130", "Kittipong Rattanakul", 1_520_000, ["affiliate_conflict"], {
    affiliateId: pid("somchai-tours"), affiliateName: "Somchai Tours", payee: { kind: "partner", affiliateId: pid("somchai-tours") },
    candidates: [candidate("somchai-tours", "link"), candidate("lotus-travel", "coupon")],
  }),
  // Back in Review after a paid order row moved money to another sale: decided on its own, never in a batch.
  credit("24102", "BK-24102", "Somsak Prasert", 1_160_000, [], {
    affiliateId: pid("anna"), affiliateName: "Anna Krüger", payee: { kind: "partner", affiliateId: pid("anna") },
    candidates: [candidate("anna", "link")], moneyMoved: true, completedAt: Date.UTC(2026, 11, 8),
  }),
  credit("24134", "BK-24134", "Mali Srisuk", 620_000, ["self_referral"], {
    payeeKind: "guest", payee: { kind: "guest", customerId: "cust-mali" as Id<"customers"> },
    snapshot: { capturedAt: 0, flags: ["self_referral"], candidates: [], invite: { customerId: "cust-mali" as Id<"customers">, code: "MALI", firstName: "Mali", via: "link", eligible: true } },
  }),
];

const prepicked = (): LedgerRow[] => [
  credit("24088", "BK-24088", "Sarah Chen", 3_150_000, ["affiliate_conflict"], {
    stage: "on_hold", state: "approved", prepicked: true, revision: 5, affiliateId: pid("wichai-van"), affiliateName: "Khun Wichai Van Service",
    payee: { kind: "partner", affiliateId: pid("wichai-van") }, candidates: [candidate("wichai-van", "coupon"), candidate("anna", "link")],
  }),
];

const sid = (slug: string) => `statement-${slug}` as Id<"affiliateStatements">;
function payoutRow(slug: string, over: Partial<PayoutRow> = {}): PayoutRow {
  const found = partners.find((row) => row.slug === slug)!;
  return {
    statementId: sid(slug), revision: 2, affiliateId: found._id, name: found.name, reference: `AFF-20270131-${slug}`, status: "closed",
    commission: 0, reversals: 0, carriedIn: 0, gross: 0, withholding: null, payeeLabel: null, net: 0,
    payTo: { kind: "promptpay", bank: "PromptPay", account: "··5521" },
    checks: [{ key: "approved", ok: true, detail: "" }, { key: "resort", ok: true, detail: "" }, { key: "method", ok: true, detail: "" }],
    lineCount: 3, carriedTo: null, transferRef: null, paidAt: null, paidOn: null, certificate: false, certificateNo: null,
    ready: true, carry: false, minPayout: 50_000, carryOver: true,
    ...over,
  } as PayoutRow;
}
const payoutRows = [
  payoutRow("wichai-van", { commission: 452_000, gross: 452_000, net: 452_000, lineCount: 9 }),
  payoutRow("somchai-tours", { commission: 318_500, gross: 318_500, net: 318_500, payTo: { kind: "bank", bank: "KBank", account: "··2087" } }),
  // A Thai individual: finance has entered the 40(2) amount the accountant confirmed (฿0 on a small payout).
  payoutRow("anna", {
    commission: 126_000, gross: 126_000, net: 126_000, payTo: { kind: "bank", bank: "SCB", account: "··9140" }, lineCount: 2,
    withholding: { payee: "individual", bps: null, amount: 0, form: "ภ.ง.ด.3", confirmed: true }, payeeLabel: "Individual · 40(2)",
  }),
];
const payoutRun: PayoutRun = {
  periodFrom: "2026-11-01", periodTo: "2026-11-30", payBy: "2026-12-05", programVersion: 3, closedOn: "2026-12-01",
  partial: false, ready: true, paid: false, paidAt: null, paidByEmail: null, undoUntil: null, checkedAt: Date.UTC(2026, 11, 1, 2),
  totals: { commission: 896_500, withheld: 0, transfer: 896_500, statements: payoutRows.length, carried: 0, carriedAmount: 0, certificates: 0 },
  checks: [
    { key: "approved", title: "Commission approved", applies: true, ok: true, failing: [] },
    { key: "method", title: "Payout details", applies: true, ok: true, failing: [] },
  ],
  rows: payoutRows,
} as PayoutRun;

type Item = { creditId: Id<"affiliateCredits">; expectedRevision: number };
function record(key: string, value: unknown) {
  document.body.dataset[key] = JSON.stringify(value);
}

/** Registers the Affiliates screen's queries and writes for one fixture page. */
export function registerAffiliatesBackend() {
  let review = initialReview();
  // Rows a bulk decision took out of Review, by id, so Undo can put them back.
  const decided = new Map<string, LedgerRow>();
  const stageRows = (stage: string) => stage === "review" ? review : stage === "on_hold" ? prepicked() : [];
  registerFixtureFunctions({
    queries: {
      "marketing/affiliates:listAffiliates": () => ({ rows: partners, partial: false, portalEnabled: true }),
      "marketing/queries:listCampaignOptions": () => [campaign],
      "marketing/queries:listCoupons": () => [],
      "marketing/queries:catalog": () => [],
      "marketing/program:current": () => ({
        enabled: true, version: 3, inForceVersion: 3, settings: PROGRAMME_DEFAULTS, effectiveFrom: "2026-12-01", defaultsInUse: false,
        scheduled: [], canEdit: true, canEditMoney: true,
      }),
      "marketing/affiliateOverview:overview": () => ({
        enabled: true, month: MONTH, partnerSales: 18_640_000, partnerBookings: 41, inviteSales: 2_180_000, inviteBookings: 6,
        owed: 1_284_000, guestCredit: 214_000, guestReleased: 4, needsDecision: { review: review.length, prepicked: 1 }, partners: 5,
        top: [
          { affiliateId: pid("wichai-van"), name: "Khun Wichai Van Service", partnerType: "driver", ownRate: true, sales: 7_920_000, bookings: 17, owed: 594_000 },
          { affiliateId: pid("somchai-tours"), name: "Somchai Tours", partnerType: "desk", ownRate: false, sales: 5_360_000, bookings: 11, owed: 402_000 },
          { affiliateId: pid("anna"), name: "Anna Krüger", partnerType: "creator", ownRate: false, sales: 3_140_000, bookings: 8, owed: 188_000 },
        ],
        partial: false,
      }),
      "marketing/affiliateOverview:needsDecision": () => ({ count: review.length, more: false }),
      "marketing/referralLedger:stages": () => ({
        enabled: true, partial: false,
        stages: [
          { stage: "review", count: review.length, expected: 0 }, { stage: "tracked", count: 9, expected: 0 },
          { stage: "on_hold", count: 6, expected: 412_000 }, { stage: "payable", count: 4, expected: 896_500 },
        ],
      }),
      "marketing/referralLedger:list": (args) => ({ rows: stageRows((args as { stage: string }).stage), partial: false }),
      "marketing/referralLedger:partnerBalances": () => ({
        enabled: true, partial: false,
        rows: [{ affiliateId: pid("wichai-van"), name: "Khun Wichai Van Service", onHold: 142_000, payable: 452_000, paidThisYear: 3_860_000 }],
      }),
      "marketing/statements:run": () => ({
        enabled: true, withholdingEnabled: true,
        open: { periodFrom: "2026-12-01", periodTo: "2026-12-31", closesOn: "2027-01-01", payBy: "2027-01-05" },
        periods: [payoutRun.periodTo], unpaidEarlier: [], run: payoutRun,
      }),
    },
    mutations: {
      // Each ticked credit leaves Review; one changed since the page loaded would be named in `failed`.
      "marketing/commands/decideCredits:decideCredits": (args) => {
        const { items } = args as { items: Item[] };
        record("decided", args);
        const done: Item[] = [];
        for (const item of items) {
          const row = review.find((entry) => entry._id === item.creditId);
          if (!row) continue;
          decided.set(row._id, row);
          done.push({ creditId: row._id, expectedRevision: item.expectedRevision + 1 });
        }
        review = review.filter((row) => !decided.has(row._id));
        notifyFixtureStore();
        return { done, failed: [] };
      },
      "marketing/commands/decideCredits:undoDecisions": (args) => {
        const { items } = args as { items: Item[] };
        record("undone", args);
        const back = items.map((item) => decided.get(item.creditId)).filter((row): row is LedgerRow => row !== undefined);
        back.forEach((row) => decided.delete(row._id));
        review = initialReview().filter((row) => review.some((entry) => entry._id === row._id) || back.some((entry) => entry._id === row._id));
        notifyFixtureStore();
        return { done: items, failed: [] };
      },
      "marketing/commands/saveAffiliate:saveAffiliate": (args) => {
        record("saved", args);
        return "aff-new" as Id<"marketingAffiliates">;
      },
      "marketing/commands/createPartnerInvite:createPartnerInvite": () => ({ url: "/partners/join/fixture-invite", expiresAt: Date.UTC(2027, 0, 4, 3) }),
    },
  });
}
