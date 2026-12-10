import type { ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id, TableNames } from "convex/_generated/dataModel";
import type { AdjustTarget, Attachable, Catalog, HistoryEntry, OrderRow, OrderView, SaleSwitches } from "@/components/checkout/types";
import { approvalDetails, approvalQueue } from "./checkout-design/commerce-approvals";
import { COMMERCE_RECEIPT_ID, COMMERCE_REDEMPTION_ID, GOLD_EXPIRES_AT, commerceReceipt, commerceRedemptionReceipt } from "./checkout-design/commerce-receipt";
import empty from "./checkout-design/empty.json";
import spa from "./checkout-design/spa.json";
import couponPaid from "./checkout-design/coupon-paid.json";

/*
 * Canned checkout reads for component tests: a Convex client that answers from fixed checkout
 * states (and, with a commerce state, the commerce receipts, approvals and History), never writes.
 * tests/support/checkout-backend.ts runs the real functions instead; prefer it for new tests.
 */
const states = { empty, spa, "coupon-paid": couponPaid };
type CheckoutDesignState = keyof typeof states;
type View = {
  catalog: Catalog | undefined;
  view: OrderView | null | undefined;
  orders: OrderRow[];
  attachable: Attachable[] | undefined;
  businessName: string;
};
export const checkoutDesignStates = (Object.keys(states) as CheckoutDesignState[]).map((key) => ({
  key,
  orderId: (states[key] as unknown as View).view?.order._id ?? null,
}));
const noWrite = async () => {
  throw new Error(
    "Choose a canned design state, or use the signed-in local checkout to change an order.",
  );
};

/** A canned answer for one Convex function, by its arguments; `canned` is the design state's own answer. */
type CannedAnswer = (args: Record<string, unknown>, canned: (args: Record<string, unknown>) => unknown) => unknown;
type Pages = { numItems: number; cursor: string | null };
/** One page of canned rows, as a paginated Convex query returns it (the cursor is an offset). */
const pageOf = (rows: unknown[], { numItems, cursor }: Pages) => {
  const end = Number(cursor ?? 0) + numItems;
  return { page: rows.slice(Number(cursor ?? 0), end), isDone: end >= rows.length, continueCursor: String(end) };
};
const paged = (rows: unknown[]) => (args: Record<string, unknown>) => pageOf(rows, args.paginationOpts as Pages);

/** A Convex client that answers from canned design states: every read at once, never a write. */
function cannedClient(answers: Record<string, (args: Record<string, unknown>) => unknown>): ConvexReactClient {
  const client = {
    logger: { log: () => {}, logVerbose: () => {}, warn: () => {}, error: () => {} },
    watchQuery: (query: FunctionReference<"query">, args: Record<string, unknown> = {}) => ({
      onUpdate: () => () => {},
      localQueryResult: () => answers[getFunctionName(query)]?.(args),
      localQueryLogs: () => undefined,
      journal: () => undefined,
    }),
    query: async (query: FunctionReference<"query">, args: Record<string, unknown> = {}) => answers[getFunctionName(query)]?.(args),
    mutation: noWrite,
    action: noWrite,
    connectionState: () => ({ isWebSocketConnected: true, hasEverConnected: true, hasInflightRequests: false, timeOfOldestInflightRequest: null, connectionCount: 1, connectionRetries: 0, inflightMutations: 0, inflightActions: 0 }),
    subscribeToConnectionState: () => () => {},
  };
  return client as unknown as ConvexReactClient;
}

/**
 * Canned presentation only. No database, money calculations, business transitions or authorization.
 * A commerce state adds its access and History, the two commerce receipts and both shapes of
 * approval request. `answers` replaces the canned answer of any Convex function by name
 * ("pos/orders:getOrder").
 */
export function cannedCheckout(
  state: CheckoutDesignState = "empty",
  commerce?: CommerceDesignState | null,
  answers: Record<string, CannedAnswer> = {},
): { client: ConvexReactClient } {
  const snapshot = states[state] as unknown as View;
  const empty = paged([]);
  const canned: Record<string, (args: Record<string, unknown>) => unknown> = {
    "pos/catalog:stableCatalog": () => snapshot.catalog,
    "pos/catalog:recentCatalogRanking": () => snapshot.catalog?.frequent,
    "pos/orders:getOrder": (args) => (
      commerce && args.orderId === COMMERCE_RECEIPT_ID ? commerceReceipt
        : commerce && args.orderId === COMMERCE_REDEMPTION_ID ? commerceRedemptionReceipt
          : args.orderId ? snapshot.view : null),
    "pos/orders:listOrders": paged(snapshot.orders),
    "pos/orders:listOpenOrders": paged(snapshot.orders.filter((order) => order.state === "unpaid")),
    "pos/orders:orderHistory": empty,
    "pos/orderHistoryPages:corrections": paged(snapshot.view?.corrections ?? []),
    "pos/orderHistoryPages:audit": paged(snapshot.view?.audit ?? []),
    "pos/orderHistoryPages:bookingRefunds": empty,
    "pos/orderHistoryPages:appointmentRefunds": empty,
    "pos/orderHistoryPages:orderRefunds": empty,
    "pos/orders:appointmentFees": () => [],
    "pos/customers:browseCustomers": empty,
    "pos/customers:getCustomer": () => null,
    "pos/customers:payerPreview": () => null,
    "pos/customers:customerHistory": empty,
    "pos/customers:listCustomerOrders": empty,
    "pos/sourceReads:listAttachable": () => snapshot.attachable,
    "pos/sourceReads:attachLookupStatus": () => ({ complete: true }),
    "pos/sourceReads:linkCandidates": () => [],
    "settings/settings:publicProfile": () => ({ businessName: snapshot.businessName }),
    "pos/staffApprovals:forOrder": () => [],
    "pos/staffApprovals:pendingPage": commerce ? () => ({ page: approvalQueue, isDone: true, continueCursor: "" }) : empty,
    "pos/staffApprovals:queueStatus": () => "pending",
    "pos/staffApprovals:recentExpired": () => [],
    "pos/staffApprovals:detail": (args) => (commerce ? approvalDetails[args.requestId as string] ?? null : null),
    "pos/orders:findOrderByNumber": () => null,
    "pos/checkoutCredit:payerCredit": () => null,
    "pos/memberships:orderMembership": () => null,
    "pos/commands/resumePaymentAttempt:resumePaymentAttempt": () => null,
    "pos/commands/handoverPaymentAttempt:handoverTills": () => ({ thisTill: null, tills: [] }),
    ...commerceAnswers(commerce ?? undefined),
  };
  const client = cannedClient({
    ...canned,
    ...Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, (args: Record<string, unknown>) => answer(args, canned[name] ?? (() => undefined))])),
  });
  return { client };
}

// ─── Commerce design states ───────────────────────────────────────────────────────────────────
// The cutover's access and History for every Release 1 kind, as Convex answers them. Amounts are
// the plan's own examples (v27), written out, never calculated here. Without a commerce state every
// sale switch is Off and payments are direct, exactly as today's checkout.

const fx = <T extends TableNames>(key: string) => `fx${key}` as Id<T>;
const baht = (amount: number) => Math.round(amount * 100);
const NOW = Date.UTC(2026, 10, 19, 7, 0);
const DAY = 86_400_000;

const OFF: SaleSwitches = { products: "off", vouchers: "off", sessionPackages: "off", mixedPackages: "off" };
const REHEARSAL: SaleSwitches = { products: "managers", vouchers: "managers", sessionPackages: "off", mixedPackages: "off" };
const ALL_ON: SaleSwitches = { products: "everyone", vouchers: "everyone", sessionPackages: "everyone", mixedPackages: "everyone" };
const can = (to: SaleSwitches[keyof SaleSwitches], role: "manager" | "cashier") => to === "everyone" || (to === "managers" && role === "manager");
/** commerce/settings:getAccess for these switches and this role. */
const access = (switches: SaleSwitches, role: "manager" | "cashier") => ({
  settingsRevision: switches === OFF ? 0 : 3,
  switches,
  canSell: { products: can(switches.products, role), vouchers: can(switches.vouchers, role), sessionPackages: can(switches.sessionPackages, role), mixedPackages: can(switches.mixedPackages, role) },
  paymentsMode: switches === OFF ? "direct" : "attempts",
  paused: false,
  tillReady: true,
  cutoverRevision: null,
});
/** A package's sessions (a grant): units before and after, paid and goodwill apart, and an extension past `expiresAt`. */
const grantHistory = (packageName: string, extendedTo: number): HistoryEntry[] => [
  { entryId: "h4", at: NOW - DAY, fact: { key: "extended", date: extendedTo }, balance: null, staff: { actorName: "Ploy", reason: "healthPause", reasonText: null } },
  { entryId: "h3", at: NOW - 2 * DAY, fact: { key: "goodwillAdded" }, balance: { unit: "sessions", before: { paid: 3, goodwill: 0 }, after: { paid: 3, goodwill: 1 } }, staff: { actorName: "Ploy", reason: "serviceRecovery", reasonText: null } },
  { entryId: "h2", at: NOW - 3 * DAY, fact: { key: "used", service: "Thai massage 60" }, balance: { unit: "sessions", before: { paid: 4, goodwill: 0 }, after: { paid: 3, goodwill: 0 } }, staff: { actorName: "Nok", reason: null, reasonText: null } },
  { entryId: "h1", at: NOW - 20 * DAY, fact: { key: "purchased", name: packageName }, balance: { unit: "sessions", before: { paid: 0, goodwill: 0 }, after: { paid: 5, goodwill: 0 } }, staff: { actorName: "Nok", reason: null, reasonText: null } },
];
/**
 * A voucher's own ledger (v27 Vouchers): its money balance from issue, each spend, and goodwill
 * credit kept apart from paid value. A standalone voucher also has its name fixed once.
 */
const voucherHistory = (face: number, standalone: boolean): HistoryEntry[] => [
  { entryId: "v4", at: NOW - DAY, fact: { key: "goodwillAdded" }, balance: { unit: "money", before: { paid: face / 2, goodwill: 0 }, after: { paid: face / 2, goodwill: baht(100) } }, staff: { actorName: "Ploy", reason: "serviceRecovery", reasonText: null } },
  { entryId: "v3", at: NOW - 3 * DAY, fact: { key: "spent", amount: face / 2 }, balance: { unit: "money", before: { paid: face, goodwill: 0 }, after: { paid: face / 2, goodwill: 0 } }, staff: { actorName: "Nok", reason: null, reasonText: null } },
  ...(standalone ? [{ entryId: "v2", at: NOW - 19 * DAY, fact: { key: "renamed", name: "Mia Tanaka" }, balance: null, fields: { before: { name: "Mia Tanka" }, after: { name: "Mia Tanaka" } }, staff: { actorName: "Nok", reason: "spellingCorrection", reasonText: null } } satisfies HistoryEntry] : []),
  { entryId: "v1", at: NOW - 20 * DAY, fact: { key: "issued", amount: face }, balance: { unit: "money", before: { paid: 0, goodwill: 0 }, after: { paid: face, goodwill: 0 } }, staff: { actorName: "Nok", reason: null, reasonText: null } },
];
/** Each History target has its own stream: a package's grant reads sessions, a voucher reads money. */
const historyFor = (target: AdjustTarget): HistoryEntry[] => {
  // Gold Wellness (sold 30 Oct 2026, valid through 28 Apr 2027) is extended a month, to 28 May 2027;
  // Maya's Massage 5 to the date its card shows.
  if (target.targetType === "grant") {
    return target.targetId === fx<"sessionGrants">("grantgold") ? grantHistory("Gold Wellness", GOLD_EXPIRES_AT + 30 * DAY) : grantHistory("Massage 5", NOW + 41 * DAY);
  }
  // Gold Wellness's ฿500 voucher value; Maya's ฿2,000 gift voucher; the gift voucher sold on the receipt.
  if (target.targetType === "voucher") {
    if (target.targetId === fx<"vouchers">("vchgold")) return voucherHistory(baht(500), false);
    return voucherHistory(target.targetId === fx<"vouchers">("vchmaya") ? baht(2000) : baht(1000), true);
  }
  return [];
};

type CommerceScenario = { switches: SaleSwitches; role: "manager" | "cashier" };
const commerceStates = {
  /** Every kind has something sold and readable, every switch Off: what PR 1 ships. */
  dark: { switches: OFF, role: "cashier" },
  /** Products and vouchers for managers only, during a desk rehearsal. */
  rehearsal: { switches: REHEARSAL, role: "manager" },
  /** Everything on, for everyone. */
  live: { switches: ALL_ON, role: "cashier" },
  /** Another till is taking this order's payment. */
  "payment-in-progress": { switches: ALL_ON, role: "cashier" },
  /** Money taken · sale not saved, with Collect the rest. */
  "sale-not-saved": { switches: ALL_ON, role: "cashier" },
  /** A return authorized, waiting for Money given back. */
  "return-open": { switches: ALL_ON, role: "manager" },
  /** An expired package with unused paid value, and a paused voucher. */
  "expired-and-paused": { switches: ALL_ON, role: "manager" },
} satisfies Record<string, CommerceScenario>;
export type CommerceDesignState = keyof typeof commerceStates;
export const commerceDesignStates = Object.keys(commerceStates) as CommerceDesignState[];

/** A History entry as commerce/history answers it (its fact's words as args). */
const historyRow = ({ fact: { key, ...args }, ...entry }: HistoryEntry) => ({ ...entry, fact: { key, args } });
const historyPage = (guest: boolean) => (args: Record<string, unknown>) => {
  const rows = historyFor(args.target as AdjustTarget).map(historyRow);
  return pageOf(guest ? rows.map(({ entryId, at, fact, balance }) => ({ entryId, at, fact, balance })) : rows, args.paginationOpts as Pages);
};

/** Canned commerce reads for one design state, or every switch Off without one. */
function commerceAnswers(state?: CommerceDesignState): Record<string, (args: Record<string, unknown>) => unknown> {
  if (!state) return { "commerce/settings:getAccess": () => access(OFF, "cashier") };
  const { switches, role }: CommerceScenario = commerceStates[state];
  return {
    "commerce/settings:getAccess": () => access(switches, role),
    "commerce/history:staffPage": historyPage(false),
    "commerce/history:guestPage": historyPage(true),
  };
}
