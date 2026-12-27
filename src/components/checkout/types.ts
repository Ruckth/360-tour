import type { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import type { commerceRefusalCodes, editReasons, stockReasons, systemEditReasons } from "convex/shared/commerce/reasons";
import type { CostMethod } from "convex/shared/commerce/stockCost";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { MaskedContact } from "convex/shared/phoneText";

/** The checkout's shapes: the Convex functions' own, from convex/pos/ and convex/pos/customers.ts. */

type PosCommands = typeof api.pos.commands;
type Pos = { openOrderFor: typeof api.pos.commands.openOrderForLink.openOrderForLink } & typeof api.pos.orders & typeof api.pos.catalog & typeof api.pos.sourceReads & { [K in keyof PosCommands]: PosCommands[K][K & keyof PosCommands[K]] };
export type RestoreReview = FunctionReturnType<Pos["restoreCheck"]>;
export type FinancialStream = "corrections" | "audit" | "bookingRefunds" | "appointmentRefunds" | "orderRefunds";
/** A POS line refund (orderHistoryPages.orderRefunds, pos.refundLine). Its amount is integer satang. */
type LineRefund = FunctionReturnType<typeof api.pos.orderHistoryPages.orderRefunds>["page"][number];
export type FinancialRows = { corrections: FunctionReturnType<typeof api.pos.orderHistoryPages.corrections>["page"][number]; audit: import("convex/_generated/dataModel").Doc<"orderAudit">; bookingRefunds: Pick<import("convex/_generated/dataModel").Doc<"bookingRefunds">, "_id" | "orderId" | "bookingId" | "amount" | "currency" | "method" | "reason" | "effectiveAt" | "recordedAt" | "recordedBy"> & Partial<Pick<import("convex/_generated/dataModel").Doc<"bookingRefunds">, "netBefore" | "netAfter" | "providerRefundId">>; appointmentRefunds: import("convex/_generated/dataModel").Doc<"appointmentRefunds">; orderRefunds: LineRefund };
type Customers = typeof api.pos.customers;
export type Catalog = FunctionReturnType<typeof api.pos.catalog.stableCatalog> & { frequent: FunctionReturnType<typeof api.pos.catalog.recentCatalogRanking> };
export type StayAddOnCatalogItem = Catalog["stayAddOns"][number];
export type OrderView = NonNullable<FunctionReturnType<Pos["getOrder"]>>;
export type TripStay = NonNullable<OrderView["tripStay"]>;
export type StayReference = FunctionReturnType<Pos["listStayReferences"]>[number];
export type OrderHistoryRow = FunctionReturnType<Pos["orderHistory"]>["page"][number];
export type OrderLine = OrderView["lines"][number];
export type OrderRow = FunctionReturnType<Pos["listOrders"]>["page"][number];
export type OrderFilter = FunctionArgs<Pos["listOrders"]>["filter"];
export type Attachable = FunctionReturnType<Pos["listAttachable"]>[number];
export type LinkCandidate = NonNullable<FunctionReturnType<Pos["linkCandidates"]>>[number];
export type OrderLink = OrderView["links"][number];
export type CatalogItem = FunctionArgs<Pos["addItem"]>["item"];
export type Customer = FunctionReturnType<Customers["searchCustomers"]>[number];
/** A Checkout search result: a cashier's phone-ending matches carry a masked `contact` instead of the phone and email. */
export type BrowsedCustomer = Customer & { contact?: MaskedContact };
export type NewCustomer = FunctionArgs<Customers["createCustomer"]>;
/** `contact`: masked by the server, for someone whose own list closes how to reach the customer. */
export type CustomerDetail = NonNullable<FunctionReturnType<Customers["getCustomer"]>> & { contact?: MaskedContact };
/** A ?customer= payer waiting for the sale's first item: their name, or why they can't be linked. */
export type PayerPreview = FunctionReturnType<Customers["payerPreview"]>;
export type CustomerPage<T> = { results: T[]; status: OrdersPage["status"]; loadMore: (numItems: number) => void };
export type OrderId = Id<"orders">;
export type CustomerId = Id<"customers">;
type Approvals = typeof api.pos.staffApprovals;
/** A manager-approval request, as staffApprovals.forOrder returns it. */
export type ApprovalRequest = FunctionReturnType<Approvals["forOrder"]>[number];
/** One compact row of the manager queue (staffApprovals.pendingPage): no order or detail reads behind it. */
export type ApprovalQueueStatus = FunctionReturnType<Approvals['queueStatus']>;
export type ExpiredApprovalQueueRow = FunctionReturnType<Approvals["recentExpired"]>[number];
export type ApprovalQueueRow = FunctionReturnType<Approvals["pendingPage"]>["page"][number];
/** The one request a manager has open in Approvals (staffApprovals.detail); null when it's gone or not theirs. */
export type ApprovalDetail = NonNullable<FunctionReturnType<Approvals["detail"]>>;
export type ApprovalId = Id<"staffApprovalRequests">;

/** One page-at-a-time list, the same shape as Convex's usePaginatedQuery. */
export type OrdersPage = {
  results: OrderRow[];
  status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";
  loadMore: (numItems: number) => void;
};

type PosAction =
  | "openOrderFor" | "addItem" | "attach" | "updateLine" | "overrideLinePrice" | "removeLine" | "updateSourceLine"
  | "discardOrder" | "restoreOrder" | "addAppointmentFee"
  | "linkCustomer" | "unlinkCustomer" | "linkTripStay" | "clearOrder" | "settleOrder" | "voidOrder" | "amendOrderPayment" | "voidUnreceivedOrder"
  | "linkPaidLine" | "unlinkPaidLine" | "refundLine"
  | "applyOrderCoupon" | "removeOrderCoupon" | "recheckOrderCoupon";
type ApprovalAction = "create" | "approve" | "reject" | "cancel";
export type CheckoutActions = { [K in PosAction]: (args: FunctionArgs<Pos[K]>) => Promise<FunctionReturnType<Pos[K]>> } & {
  /** An empty order, for a cashier's first custom item that needs approval (pos.createOrder). */
  createOrder: (args: FunctionArgs<Pos["createOrder"]>) => Promise<FunctionReturnType<Pos["createOrder"]>>;
} & {
  [K in ApprovalAction as `${K}Approval`]: (args: FunctionArgs<Approvals[K]>) => Promise<FunctionReturnType<Approvals[K]>>;
} & {
  createCustomer: (args: NewCustomer) => Promise<CustomerId>;
} & { [K in "updateCustomer" | "setCustomerArchived" | "mergeCustomers" | "resumeCustomerMerge"]: (args: FunctionArgs<Customers[K]>) => Promise<FunctionReturnType<Customers[K]>> };

// ─── Commerce (Release 1, plan v27) ───────────────────────────────────────────────────────────
// The views commerce screens draw for payment attempts, returns and edits. Stored enums come from
// the schema, so they can't drift; view-only shapes are plain. Money is integer satang, times are
// epoch ms, and codes are masked (GV-••••-Q9XD) everywhere except a gift slip.

type Satang = number;
type Settings = Doc<"commerceSettings">;
/** One D20 settings document, read once per quote. */
export type SaleSwitches = Settings["saleSwitches"];
/** products · vouchers · sessionPackages · mixedPackages, each switched on separately. */
export type SaleKind = keyof SaleSwitches;
/** off · managers (desk rehearsal) · everyone. Every switch defaults Off. */
export type SaleSwitch = NonNullable<SaleSwitches[SaleKind]>;
export type PaymentsMode = Settings["paymentsMode"];
export type CheckoutTerms = Pick<Settings, "preserveExpiredPackageValue" | "unusedFullRefundDays" | "refundDueDays" | "packageValidityDays" | "voucherValidityDays" | "allowSessionTransfer" | "packageSplit" | "packageVatTiming" | "pointsVatTreatment" | "pointsExpiryMonths">;

/** Read once per checkout: the switches and what this staff member may do with them now. */
export type CommerceAccess = {
  settingsRevision: number;
  switches: SaleSwitches;
  /** The switch applied to this staff member: a cashier can't sell a "managers" kind. */
  canSell: Record<Exclude<SaleKind, "credit" | "memberships">, boolean> & { credit?: boolean; memberships?: boolean };
  paymentsMode: PaymentsMode;
  /** "Checkout paused for update" during the payments cutover. */
  paused: boolean;
  /** This till acknowledged the new pay panel (false only mid-cutover). */
  tillReady: boolean;
  /** From the cutover's first pause on: a reopened direct panel checks its earlier instruction first. */
  cutoverStarted?: boolean;
};

/** "Stock says N · item in hand? Sell anyway", confirmed once per variant and quantity. */
export type InHandConfirmation = { variantId: Id<"productVariants">; quantity: number; onHandSeen: number };

// Paying (D11, D18) ─────────────────────────────────────────────────────────────────────────────
export type ExternalMethod = Doc<"paymentAttempts">["legs"][number]["method"];
export type LegState = Doc<"paymentAttempts">["legs"][number]["state"];
export type AttemptStatus = Doc<"paymentAttempts">["status"];
/** One external leg. Vouchers are not legs: settlement debits them. */
export type PaymentLeg = {
  key: string;
  direction: "collect" | "giveBack";
  method: ExternalMethod;
  amount: Satang;
  state: LegState;
  tendered?: Satang;
  received: Satang | null;
  change: Satang | null;
  reference: string | null;
  /** Shown on Check previous payment: "Card ฿4,900 · 14:02". */
  instructedAt: number | null;
  stockHoldUntil?: number;
  /**
   * The server's word that no screen may show this part's instruction again (its outcome is unknown,
   * or it was sent before a handover): Check previous payment, whichever till holds it now.
   */
  checkPrevious?: boolean;
};
/** The one next step once the cart can be sold again; only Swap or Give back while the refusal applies. */
type RecoveryAction =
  | { kind: "collectRest"; amount: Satang; methods: ExternalMethod[] }
  | { kind: "finishSale" }
  | { kind: "finishSwap" }
  | { kind: "giveBack"; amount: Satang }
  | { kind: "swapOrGiveBack"; reason: PayRefusal };
export type PaymentAttemptView = {
  attemptId: Id<"paymentAttempts">;
  orderId: OrderId;
  status: AttemptStatus;
  ownerRevision: number;
  /** Every other till shows "Payment in progress on Till 1 · Ploy". */
  tillLabel: string;
  staffName: string;
  mine: boolean;
  due: Satang;
  legs: PaymentLeg[];
  vouchers: { voucherId: Id<"vouchers">; maskedCode: string; paid: Satang; goodwill: Satang }[];
  /** The payer's prepaid credit paying part of it (Customers Phase 4c), by amount only. */
  credit?: { paid: Satang; goodwill: Satang };
  /** "Money taken · sale not saved" names what changed. */
  refusal: PayRefusal | null;
  /** Handed over and not yet accepted: the till it waits for, and whether that is this till. */
  handedOverTo?: { label: string; here: boolean } | null;
  recovery: { kept: Satang; stillDue: Satang; action: RecoveryAction } | null;
  startedAt: number;
  /** The cashier's booking payment confirmation email choice, kept on the attempt across reloads and handovers. */
  notifyGuest?: boolean;
};
type PlannedVoucher = { voucherId: Id<"vouchers">; paid: Satang; goodwill: Satang };
/** "notTaken" and "declined" record the same thing; "unknown" keeps the part locked until checked. */
export type LegOutcome = "taken" | "declined" | "notTaken" | "unknown";
type SettleResult = { status: "settled"; orderId: OrderId; receiptNumber?: number } | { status: "refused"; refusal: PayRefusal };

// ─── Pay desk (W2A·L3) ────────────────────────────────────────────────────────────────────────
// The attempt flow's own requests. A payment is quoted, started (which locks the order on every
// till), armed part by part before staff are told to charge, recorded, then settled. Every call is
// keyed or revision-checked, so a retry after a lost answer repeats the same step and never invites
// a second charge. Only reachable once paymentsMode is "attempts" (the owner's cutover).

/** A refusal the server words itself, for codes outside CommerceRefusal (order_changed, pay_room_first…). */
type ServerRefusal = { code: "SERVER"; reason: string; message: string };
export type PayRefusal = CommerceRefusal | ServerRefusal;
/** One planned external part, keyed so arming and recording it can be retried. */
export type PayLegPlan = { key: string; method: ExternalMethod; amount: Satang };
/** The reviewed customers on the order (payer, package owners, visit attendees). */
export type ReviewedCustomer = { customerId: CustomerId; revision: number };
/** What staff reviewed before the first instruction; frozen by the server under a fingerprint. */
type AttemptQuote = {
  orderId: OrderId;
  orderRevision: number;
  due: Satang;
  /** The Bangkok business date the money is received ("2026-11-19"). */
  businessDate: string;
  customers: ReviewedCustomer[];
  legs: PayLegPlan[];
  vouchers: PlannedVoucher[];
  /** Prepaid credit to use (Customers Phase 4c): an amount; the server finds the payer's own credit. */
  credit?: { amount: Satang; customerId?: CustomerId; branchId?: Id<"branches"> };
};
type AttemptRef = { attemptId: Id<"paymentAttempts">; ownerRevision: number };
/** The order as reviewed now, sent with every recovery step. */
type RecoveryReview = { orderRevision: number; customers: ReviewedCustomer[]; vouchers: PlannedVoucher[] };
/** What was verified as kept, what is still due, and the one next step (D18). */
export type RecoveryPreview = {
  paidFundingRows: number;
  kept: { method: ExternalMethod; amount: Satang }[];
  /** Positive: still due. Negative: too much was taken. */
  balance: Satang;
  next: "collect" | "finish" | "giveBack" | "swapOrGiveBack";
  /** Why the cart can't be sold as it is (only with swapOrGiveBack). */
  refusal: PayRefusal | null;
};
export type RecoveryStep =
  | { action: "collectRest"; legs: PayLegPlan[] }
  | { action: "finishSale" }
  | { action: "giveBack"; leg: PayLegPlan; cancelSale?: boolean }
  | { action: "swap" };
/** An armed part: the attempt, and whether this call (not an earlier one) gave the instruction. */
type Armed = { attempt: PaymentAttemptView; instructed: boolean };
type Keyed = { clientKey: string };
export type PayActions = {
  /** Claims the order with the reviewed quote. Same key, same quote: the same attempt. */
  startAttempt(args: Keyed & AttemptQuote): Promise<PaymentAttemptView>;
  /** Replaces the planned (unarmed) parts; armed and taken parts never change. */
  changePlan(args: AttemptRef & { legs: PayLegPlan[] }): Promise<PaymentAttemptView>;
  /**
   * Persists the instruction before it is shown. An earlier unchecked instruction comes back
   * instead: `instructed` is true only when this call armed the part, the one case where the
   * panel may show a fresh instruction (any other answer shows Check previous payment).
   */
  armLeg(args: AttemptRef & { legKey: string; stockReview?: InHandConfirmation[]; tendered?: Satang }): Promise<Armed>;
  saveCashTendered(args: AttemptRef & { legKey: string; tendered: Satang | null }): Promise<void>;
  recordLeg(args: AttemptRef & { legKey: string; direction?: PaymentLeg["direction"]; outcome: LegOutcome; received?: Satang; reference?: string }): Promise<PaymentAttemptView>;
  /** `notifyGuest`: the cashier's choice to email the booking payment confirmation, as on the direct panel. */
  settleAttempt(args: AttemptRef & { orderId: OrderId; stockReview?: InHandConfirmation[]; notifyGuest?: boolean }): Promise<SettleResult>;
  /** Keeps the booking email choice on the attempt, so a reload or the till it is handed to settles with it. */
  setEmailChoice(args: AttemptRef & { notifyGuest: boolean }): Promise<void>;
  /** Releases the order when nothing was taken. */
  cancelAttempt(args: AttemptRef): Promise<null>;
  previewRecovery(args: AttemptRef & RecoveryReview): Promise<RecoveryPreview>;
  /**
   * One recovery step. Collect and finish start a keyed child attempt; give back arms its own part
   * (`instructed` only when this call armed it, as with armLeg).
   */
  recover(args: Keyed & AttemptRef & RecoveryReview & RecoveryStep): Promise<{ child: PaymentAttemptView | null; instructed: boolean }>;
  /**
   * The owner hands the payment to another admitted till (v27 Handover); it continues there once
   * that till accepts (takeOver). Instructions already shown stay locked as Check previous payment.
   */
  handOver(args: AttemptRef & { nextTillId: string }): Promise<void>;
  /** A manager takes over after checking the terminal and drawer, or the till a payment was handed to accepts it. */
  takeOver(args: { orderId: OrderId; ownerRevision: number; stoppedPreviousOperator: boolean }): Promise<PaymentAttemptView>;
  /** Pay the room first (D17): accommodation stays on this order, everything else moves to Shop & spa. */
  payRoomFirst(args: Keyed & { orderId: OrderId; orderRevision: number }): Promise<{ roomOrderId: OrderId; shopOrderId: OrderId }>;
  /**
   * The direct panel registers with the instruction it shows, so the cutover can see which panels
   * are still open; it belongs to this till and tab. Settlement closes it; anything else is a
   * manager's reconciliation. `previous`: this tab's earlier unrecorded panel for the order, which
   * the panel continues; `check` (from the cutover's first pause on): Check previous payment
   * before any instruction, recording only exactly `instruction` while `matches`. Another till or
   * tab's open panel refuses with PAY_PANEL_ELSEWHERE from the first pause on.
   */
  openDirectPanel(args: DirectPanelRequest & { instruction?: DirectInstruction }): Promise<{ previous?: DirectPanelPrevious } | null>;
  /**
   * The instruction the panel shows now (`null`: none, a split not yet covered) and its booking
   * email choice. Best effort before the cutover starts; from then on the panel shows an
   * instruction only once this resolved. A new instruction is refused while the earlier one is checked.
   */
  instructDirectPanel(args: DirectPanelRequest & { instruction?: DirectInstruction | null; notifyGuest?: boolean }): Promise<null>;
  /** Check previous payment → Not taken, outside the pause: the panel may instruct again. */
  answerDirectPanel(args: DirectPanelRequest): Promise<null>;
  /** A manager moves another till's open panel to this till and tab, after its operator stopped. */
  takeOverDirectPanel(args: { orderId: OrderId; tillId: Id<"tills">; panelKey: string; tabKey: string; stoppedPreviousOperator: boolean }): Promise<null>;
};

/** What a direct panel asks staff to collect, against the order revision and due it shows. */
export type DirectInstruction = { revision: number; due: number; tenders: { method: ExternalMethod; amount: number }[] };
type DirectPanelRequest = { orderId: OrderId; panelKey: string; tillId?: Id<"tills">; tabKey?: string };
export type DirectPanelPrevious = DirectPanelRegistration & { tillId: Id<"tills">; openedAt: number; check: boolean; matches: boolean; instruction?: DirectInstruction & { at: number }; notifyGuest?: boolean };

/** The rollout registration a direct panel settles under. */
export type DirectPanelRegistration = { panelKey: string; tillId?: Id<"tills">; tabKey?: string };

// Returns (D8, D14) ─────────────────────────────────────────────────────────────────────────────
export type ReturnPart = Doc<"orderReturns">["parts"][number];
export type ReturnStatus = Doc<"orderReturns">["status"];
export type PayoutState = Doc<"orderReturns">["claims"][number]["state"];
/** Something still returnable. `part` is the request to send, at its most units. */
export type ReturnablePart = {
  partKey: string;
  label: string;
  part: ReturnPart;
  maxUnits: number;
  /** Products ask Sellable or Damaged. */
  needsDisposition: boolean;
  /** Visits already booked against these sessions, shown as a warning (D5). */
  upcomingVisits: { appointmentId: Id<"appointments">; start: number; serviceName: string }[];
};
/**
 * A visit on a commerce receipt the server can return (pos.orders.getOrder commerce.returnableVisitParts):
 * a paid visit refunds through its appointment's money adapter, a covered one restores its session (฿0).
 */
export type ReturnableVisitPart = {
  lineId: Id<"orderLines">;
  label: string;
  amount: Satang;
  appointmentId: Id<"appointments">;
  part: Extract<ReturnPart, { kind: "restoreSession" }> | Extract<ReturnPart, { kind: "line" }>;
};
/** Money to a card, cash drawer or account, with its own state; one person gives it back. */
type ReturnClaimView = {
  key: string;
  method: ExternalMethod;
  amount: Satang;
  state: PayoutState;
  reference: string | null;
  instructedAt: number | null;
  /** Refund deadline (D20): 15 days cash or transfer, 45 card by default. */
  dueAt: number;
};
/** Back onto a voucher first (D8), or onto a new 90-day voucher when that one can't take it. */
/** A voucher credit on an open return. existingVoucher: the return said it goes back onto this voucher, even with no mask to show. */
type VoucherCreditView = { voucherId: Id<"vouchers">; maskedCode: string; paid: Satang; goodwill: Satang; newVoucher: boolean; existingVoucher?: boolean };
/** Each part and destination with its amount, shown before anything is recorded. */
type ReturnQuote = {
  parts: { partKey: string; label: string; units: number; amount: Satang }[];
  claims: ReturnClaimView[];
  voucherCredits: VoucherCreditView[];
  creditReturns?: { paid: Satang; goodwill: Satang }[];
  total: Satang;
  refusal: CommerceRefusal | null;
};
export type ReturnView = Omit<ReturnQuote, "refusal" | "parts"> & {
  /** A part's amount; null when the live projection doesn't split the total per part. */
  parts: (Omit<ReturnQuote["parts"][number], "amount"> & { amount: Satang | null })[];
  returnId: Id<"orderReturns">;
  orderId: OrderId;
  status: ReturnStatus;
  operatorRevision: number;
  operatorName: string;
  mine: boolean;
  approvalId: ApprovalId | null;
  createdAt: number;
};
/** Return items on a receipt: what can still go back, and the open return if there is one. */
export type Returnable = { orderId: OrderId; parts: ReturnablePart[]; open: ReturnView | null };

// Edits and history (D19) ───────────────────────────────────────────────────────────────────────
type Adjustment = Doc<"commerceAdjustments">;
type TargetTables = {
  product: "products"; variant: "productVariants"; package: "packages"; voucherTemplate: "voucherTemplates"; service: "services"; property: "properties";
  voucher: "vouchers"; grant: "sessionGrants"; stock: "stockLevels"; handover: "handovers"; order: "orders"; settings: "commerceSettings";
};
/** What an edit is about: one typed id per stored target kind. */
export type AdjustTarget = { [T in Adjustment["targetType"]]: { targetType: T; targetId: Id<TargetTables[T]> } }[Adjustment["targetType"]];
type AdjustTargetType = AdjustTarget["targetType"];
export type AdjustKind = Adjustment["kind"];
export type EditReason = (typeof editReasons)[number] | (typeof systemEditReasons)[number];
export type StockReason = (typeof stockReasons)[number];
type GuestConsent = NonNullable<Adjustment["consent"]>;
/** One typed input per edit kind; Take back and payment fixes keep their own commands. */
export type AdjustInput =
  | { kind: "extend"; until: number }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "addGoodwill"; units?: number; amount?: Satang }
  | { kind: "removeGoodwill"; units?: number; amount?: Satang }
  | { kind: "rename"; name: string }
  | { kind: "reissue" }
  | { kind: "disable" }
  | { kind: "transfer"; toCustomerId: CustomerId; consent: GuestConsent }
  | { kind: "addService"; serviceId: Id<"services"> }
  | { kind: "substituteService"; from: Id<"services">; to: Id<"services">; consent: GuestConsent }
  | { kind: "narrowServices"; serviceIds: Id<"services">[]; consent: GuestConsent }
  | { kind: "shorten"; until: number; consent: GuestConsent }
  | { kind: "adjustStock"; delta: number; stockReason: StockReason }
  | { kind: "moveRoomCharge"; toBookingId: Id<"bookings"> }
  | { kind: "editCatalogue"; fields: Record<string, string | number | boolean | null> }
  | { kind: "publish" }
  | { kind: "updateSettings"; terms?: Partial<CheckoutTerms>; switches?: Partial<SaleSwitches> };

/** Guest-safe facts: the server stores the key and its arguments, the screen picks the words. */
type GuestFactArgs = {
  purchased: { name: string }; issued: { amount: Satang }; used: { service: string }; restored: object; noShow: object; waived: object;
  transferredIn: object; transferredOut: object; extended: { date: number }; paused: object; resumed: { date: number };
  goodwillAdded: object; goodwillRemoved: object; renamed: { name: string }; reissued: object; disabled: object; expired: object;
  cancelled: object; spent: { amount: Satang }; refundCredit: { amount: Satang }; serviceAdded: { service: string }; sold: object;
  stockAdjusted: object; roomCharge: { room: string }; takenBack: object; published: object;
  /** Settings › Checkout rules (D20); staff only, never on a guest item. */
  rulesChanged: object; paymentsSwitched: object; checkoutPaused: object; checkoutResumed: object;
  /** Stock › Valuation: started with a cost method, moved to another from a date, or that move cancelled before it started. */
  valuationStarted: { method: CostMethod }; valuationMethodChanged: { method: CostMethod; date: number };
  valuationMethodChangeCancelled: { method: CostMethod; date: number };
  /** A change the row's writer didn't describe in guest words. */
  updated: object;
};
export type GuestFactKey = keyof GuestFactArgs;
export type GuestFact = { [K in GuestFactKey]: { key: K } & GuestFactArgs[K] }[GuestFactKey];
export type HistoryBalance =
  | { unit: "sessions" | "money"; before: { paid: number; goodwill: number }; after: { paid: number; goodwill: number } }
  | { unit: "stock"; before: number; after: number };
/** One row of an item's history, newest first, 20 per page. Show guest never carries `staff`. */
export type HistoryEntry = {
  entryId: string;
  at: number;
  fact: GuestFact;
  balance: HistoryBalance | null;
  staff?: { actorName: string; reason: EditReason | StockReason | null; reasonText: string | null };
  /** Staff only: the fields an edit stored (catalogue, settings, a rename), before and after. History shows what changed. */
  fields?: { before?: StoredFields; after?: StoredFields };
  /** Checkout rules rows only: each changed rule before → after (`refundDueDays.card`, `saleSwitches.vouchers`). */
  ruleChanges?: SettingsChange[];
};
type SettingsChange = { field: string; before: string | number | boolean | null; after: string | number | boolean | null };
/** An edit's stored fields as the server sends them: values, lists, settings groups or package parts. */
export type StoredFields = Record<string, StoredValue>;
type StoredScalar = string | number | boolean | null;
type StoredValue = StoredScalar | StoredScalar[] | Record<string, unknown> | Record<string, unknown>[];
/** One part of a list such as a package's contents: its name, how many (sessions when `sessions`) and any amount. */
export type PartValue = { part: string; count: number | null; amount: number | null; sessions: boolean };
/** A changed value: a scalar or a list of them, a list part, or a size for anything bigger; undefined when absent. */
export type ChangeValue = string | number | boolean | null | (string | number | boolean | null)[] | PartValue | { items: number } | undefined;
export type FieldChange = { field: string; before: ChangeValue; after: ChangeValue };
export type HistoryAudience = "staff" | "guest";

// Refusals (commerce-refusals.ts words them) ─────────────────────────────────────────────────────
type RefusalArgs = {
  STALE_REVISION: { target?: AdjustTargetType };
  SALE_SWITCH_OFF: { kind: SaleKind };
  SALE_SWITCH_MANAGERS_ONLY: { kind: SaleKind };
  NEEDS_MANAGER: { action: AdjustKind | "returnItems" | "sessionWaive" };
  OWNER_ONLY: { action: AdjustKind };
  CONSENT_REQUIRED: object;
  REASON_REQUIRED: object;
  VOUCHER_NOT_FOUND: object;
  VOUCHER_EXPIRED: { maskedCode: string; expiredAt: number };
  VOUCHER_PAUSED: { maskedCode: string };
  VOUCHER_DISABLED: { maskedCode: string };
  VOUCHER_USED_UP: { maskedCode: string };
  VOUCHER_WRONG_BRANCH: { maskedCode: string; branchName: string };
  VOUCHER_NOT_ALLOWED: { reason: "sellsVoucherValue" | "roomStay" };
  VOUCHER_LIMIT: { max: number };
  PAYMENT_ROWS_LIMIT: { max: number };
  STOCK_CONFIRM_NEEDED: { variantId: Id<"productVariants">; variantLabel: string; onHand: number; quantity: number; shortages?: { variantId: Id<"productVariants">; label: string; onHand: number; quantity: number }[] };
  /** Block: the line or lines past what the branch can sell (server code stock_short). */
  STOCK_SHORT: { sellable?: number; shortages?: { variantId: Id<"productVariants">; label: string; quantity: number; sellable: number }[] };
  STOCK_MODE_LOCKED: { branchName?: string };
  /** An open count pauses the item (server code stock_being_counted): where the count is and up to two leads to ask. */
  STOCK_BEING_COUNTED: { label: string; scope: string; leads: number; lead: string; otherLead: string };
  REASON_TOO_LONG: { max: number };
  OTHER_BRANCH_STOCK: object;
  OVER_CAP: { cap: "variantsPerProduct" | "packageContents" | "orderRows" | "pins"; max: number };
  ITEM_ARCHIVED: { name: string };
  SESSION_UNAVAILABLE: object;
  SESSION_EXPIRED: { packageName: string; expiredAt: number };
  SESSION_PAUSED: { packageName: string };
  NO_SESSIONS_LEFT: { packageName: string };
  ATTENDEE_MISMATCH: { ownerName: string };
  PAYMENT_IN_PROGRESS: { attemptId: Id<"paymentAttempts">; tillLabel: string; staffName: string };
  PAYMENT_HANDED_OVER: object;
  CHECK_PREVIOUS_PAYMENT: { method: ExternalMethod; amount: Satang; at: number };
  CHECKOUT_PAUSED: object;
  TILL_NEEDS_RELOAD: object;
  PRICE_CHANGED: object;
  RETURN_IN_PROGRESS: { returnId: Id<"orderReturns"> };
  RETURN_HANDED_OVER: object;
  RETURN_TOO_LARGE: { visitRows: number; grants: number };
  ROOM_CHARGES_OFF: { roomLabel: string };
  STAY_NOT_CHECKED_IN: object;
  ITEM_WITH_GUEST: { handoverId: Id<"handovers"> };
  KEY_CONFLICT: object;
  RECEIPT_TOO_OLD: object;
};
export type CommerceRefusalCode = (typeof commerceRefusalCodes)[number];
export type CommerceRefusal = { [C in CommerceRefusalCode]: { code: C } & RefusalArgs[C] }[CommerceRefusalCode];

/** A translator scoped to the "Commerce" namespace, plus the page's money and date formatting. */
export type CommerceCopy = {
  t: (key: string, values?: Record<string, string | number>) => string;
  /** Whether the catalog has this key; without it, optional words fall back to plain ones. */
  has?: (key: string) => boolean;
  money: (satang: Satang) => string;
  date: (at: number) => string;
};

export type OrderMembership = NonNullable<FunctionReturnType<typeof api.pos.memberships.orderMembership>>;

// ─── Returns desk (W2B·L3) ─────────────────────────────────────────────────────────────────────
// The Return items sheet's reads and requests, in the server's own shapes (commerce.ts reads them).

type ReturnFns = typeof api.pos.commands.returnItems;
/** What a return request names: the receipt as reviewed, the till, the reason and the parts. */
export type ReturnRequestArgs = FunctionArgs<ReturnFns["preview"]>;
export type ReturnPreview = FunctionReturnType<ReturnFns["preview"]>;
export type ReturnLotOptions = FunctionReturnType<ReturnFns["lots"]>[number];
/** The open (or just finished) return as its operator or a manager reads it. */
export type ReturnRecord = NonNullable<FunctionReturnType<ReturnFns["get"]>>;
export type ReturnClaim = ReturnRecord["claims"][number];
/** A cashier's request as they see it (staffApprovals.myStatus). */
export type ReturnRequestStatus = NonNullable<FunctionReturnType<typeof api.pos.staffApprovals.myStatus>>;
/** A pending return request in the managers' queue (staffApprovals.pendingPage). */
export type ReturnQueueRow = Extract<FunctionReturnType<typeof api.pos.staffApprovals.pendingPage>["page"][number], { kind: "returnItems" }>;
/**
 * Which return to read: the receipt's open return for this staff member at this till (or the given
 * return), or, `completed`, its latest completed return that issued replacement vouchers.
 */
export type ReturnLookup = { orderId: OrderId; returnId: Id<"orderReturns"> | null; tillId: string } | { orderId: OrderId; completed: true };
