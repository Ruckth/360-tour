import { useConvex, useConvexConnectionState, useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CommerceAccess, OrderId, PayActions, PaymentAttemptView, PaymentsMode } from "./types";
import { deviceKey, payMode, rememberTill, serverTillId, tillId, useOnline, useServerTillId } from "./pay-desk";
import { useTimedActions } from "./timing-gate";

/*
 * The pay desk's hooks over Convex, kept small because every checkout loads them: the cutover's
 * access reader, the direct panel's registration and the connection state. The attempt flow itself
 * (pay-desk-attempts) loads on demand: in attempts mode, or the first time a command or the resume
 * reader needs it.
 */

/** The commands the pay desk calls. */
type FnsAll = {
  start: typeof api.pos.commands.startPaymentAttempt.startPaymentAttempt;
  change: typeof api.pos.commands.changePaymentPlan.changePaymentPlan;
  arm: typeof api.pos.commands.armPaymentLeg.armPaymentLeg;
  record: typeof api.pos.commands.recordPaymentLeg.recordPaymentLeg;
  settle: typeof api.pos.commands.settleOrder.settlePaymentAttempt;
  cancel: typeof api.pos.commands.cancelPaymentAttempt.cancelPaymentAttempt;
  preview: typeof api.pos.commands.recoverPaymentAttempt.previewPaymentRecovery;
  startRecovery: typeof api.pos.commands.recoverPaymentAttempt.startPaymentRecovery;
  giveBack: typeof api.pos.commands.recoverPaymentAttempt.armPaymentGiveBack;
  swap: typeof api.pos.commands.recoverPaymentAttempt.beginPaymentSwap;
  release: typeof api.pos.commands.handoverPaymentAttempt.releasePaymentAttempt;
  takeOver: typeof api.pos.commands.handoverPaymentAttempt.takeOverPaymentAttempt;
  emailChoice: typeof api.pos.commands.paymentEmailChoice.setPaymentEmailChoice;
  split: typeof api.pos.commands.splitStayPayment.splitStayPayment;
  openPanel: typeof api.commerce.paymentCutover.openDirectPanel;
  instructPanel: typeof api.commerce.paymentCutover.instructDirectPanel;
  answerPanel: typeof api.commerce.paymentCutover.answerDirectPanel;
  takeOverPanel: typeof api.commerce.paymentCutover.takeOverDirectPanel;
};
export type Fns = FnsAll;
type Call<K extends keyof Fns> = (args: FunctionArgs<Fns[K]>) => Promise<FunctionReturnType<Fns[K]>>;
export type AttemptCalls = { [K in keyof Fns]: Call<K> };
/** Everything the attempt flow does; the direct panel's registration stays here. */
type DirectPanelActions = "openDirectPanel" | "instructDirectPanel" | "answerDirectPanel" | "takeOverDirectPanel";
export type AttemptActions = Omit<PayActions, DirectPanelActions>;
type Write<F extends FunctionReference<"mutation">> = (args: FunctionArgs<F>) => Promise<FunctionReturnType<F>>;
/** The pay desk's writes, beside the attempt flow and the direct panel: prepaid credit and memberships. */
export type PayDeskActions = PayActions & {
  /** A prepaid credit top-up row for the order's payer (Customers Phase 4c). */
  addCreditTopUp: Write<typeof api.pos.checkoutCredit.addCreditTopUp>;
  /** A membership sale row for the order's payer (Customers Phase 4d). */
  addMembershipSale: Write<typeof api.pos.memberships.addMembershipSale>;
  /** Brings the order's member prices up to date with the payer's memberships now. */
  refreshMemberPrices: Write<typeof api.pos.memberships.refreshMemberPrices>;
};
const ATTEMPT_ACTIONS = ["startAttempt", "changePlan", "armLeg", "saveCashTendered", "recordLeg", "settleAttempt", "cancelAttempt", "previewRecovery", "recover", "handOver", "takeOver", "payRoomFirst", "setEmailChoice"] as const satisfies readonly (keyof AttemptActions)[];

type Attempts = typeof import("./pay-desk-attempts");
let attempts: Attempts | null = null;
let loadingAttempts: Promise<Attempts> | null = null;
const attemptListeners = new Set<() => void>();
/** Loads the attempt flow once per page. */
export function loadAttempts() {
  loadingAttempts ??= import("./pay-desk-attempts").then((loaded) => {
    attempts = loaded;
    for (const fn of attemptListeners) fn();
    return loaded;
  });
  return loadingAttempts;
}
/** The attempt flow once loaded; asking for it starts the load. */
function useAttempts(wanted: boolean) {
  const flow = useSyncExternalStore((fn) => { attemptListeners.add(fn); return () => { attemptListeners.delete(fn); }; }, () => attempts, () => null);
  useEffect(() => { if (wanted && !flow) void loadAttempts(); }, [wanted, flow]);
  return flow;
}

const noSubscribe = () => () => {};
const noTab = () => null;

/** Each attempt command loads the flow on first use; afterwards it runs at once. */
function lazyAttemptActions(calls: AttemptCalls): AttemptActions {
  let actions: AttemptActions | null = null;
  const get = async () => (actions ??= (await loadAttempts()).payActions(calls, tillLoad));
  return Object.fromEntries(ATTEMPT_ACTIONS.map((name) => [name, async (args: never) => ((await get())[name] as (a: never) => Promise<unknown>)(args)])) as unknown as AttemptActions;
}
// The payments mode and cutover revision this page loaded with (v27 Rollout gate). Never refreshed
// in place: a later cutover leaves the till on "reload" until the page is reloaded.
const pinned: { mode?: PaymentsMode; revision?: number | null } = {};
let acknowledging = false;
// The cutover revision this page has acknowledged: its till is admitted, and acknowledging again
// would only repeat it while the access reader catches up with the till it returned.
let acknowledgedRevision: number | null = null;
// Pinning the load and acknowledging the till change module state, not React state: every access
// reader subscribes, so a panel opened before either happened re-reads at once (a fresh Settings tab).
const accessListeners = new Set<() => void>();
let accessVersion = 0;
function accessChanged() {
  accessVersion += 1;
  for (const fn of accessListeners) fn();
}
const subscribeAccess = (fn: () => void) => { accessListeners.add(fn); return () => { accessListeners.delete(fn); }; };
const readAccessVersion = () => accessVersion;
/** Tests only: a new page load, optionally one that loaded with `next`. */
export function resetPinnedAccess(next?: { mode: PaymentsMode; revision: number | null }) {
  delete pinned.mode;
  delete pinned.revision;
  if (next) Object.assign(pinned, next);
  acknowledging = false;
  acknowledgedRevision = null;
}

/** Pins the mode and cutover revision on the page's first access answer; later answers never change it. */
export function pinLoadedAccess(mode: PaymentsMode, revision: number | null) {
  if (pinned.mode !== undefined) return;
  pinned.mode = mode;
  pinned.revision = revision;
}

export function withSwapOwner<A extends { swapOwner?: { tillId: string; tabKey?: string } }, R>(mutate: (args: A) => Promise<R>) {
  return async (args: A) => {
    const id = pinned.mode === "attempts" ? serverTillId() : undefined;
    if (!id) return mutate(args);
    const { claimTabKey } = await import("./pay-desk-tab");
    return mutate({ ...args, swapOwner: { tillId: id, tabKey: await claimTabKey() } });
  };
}

/**
 * The acknowledged load this page pinned (start, arm, give-back and takeover admission). Missing
 * before the till is admitted: the server then answers TILL_NEEDS_RELOAD and the reload screen shows.
 */
export function tillLoad() {
  const id = serverTillId();
  return id && pinned.mode && typeof pinned.revision === "number"
    ? { load: { tillId: id, deviceKey: deviceKey(), loadedMode: pinned.mode, loadedRevision: pinned.revision } }
    : {};
}

/* eslint-disable react-hooks/refs -- `last` holds the previous answer, shown only while new arguments load; a state copy would re-render on every answer */
/**
 * The cutover lane's access reader (commerce/settings:getAccess). After a reload into attempts,
 * this till acknowledges the new panel with the pinned mode and revision before taking payments;
 * until it has, access reads as loading. A stale acknowledgement leaves tillReady false (reload).
 */
export function useCommerceAccess(): CommerceAccess | undefined {
  // The acknowledgement answers after its query refresh: re-render when it names this device's till.
  useSyncExternalStore(subscribeAccess, readAccessVersion, readAccessVersion);
  const till = useServerTillId();
  const askedRevision = typeof pinned.revision === "number" ? pinned.revision : undefined;
  const args = { deviceKey: deviceKey(), ...(till ? { tillId: till } : {}), ...(askedRevision !== undefined ? { loadedRevision: askedRevision } : {}) };
  const fresh = useQuery(api.commerce.settings.getAccess, args);
  // Learning this till's id or the pinned revision changes the arguments: keep the last answer
  // meanwhile, so an open panel doesn't flash to loading and remount.
  const last = useRef(fresh);
  useEffect(() => { if (fresh) last.current = fresh; });
  const result = fresh ?? last.current;
  const acknowledge = useMutation(api.commerce.paymentCutover.acknowledge);
  const [refused, setRefused] = useState(false);
  if (result) pinLoadedAccess(result.paymentsMode, result.cutoverRevision);
  const revision = pinned.revision;
  // This answer pinned a revision the query didn't ask with: ask again with it.
  useEffect(() => { if (typeof revision === "number" && revision !== askedRevision) accessChanged(); }, [revision, askedRevision]);
  const unready = Boolean(result && pinned.mode === "attempts" && result.paymentsMode === "attempts" && typeof revision === "number" &&
    result.cutoverRevision === revision && !result.tillReady && !refused);
  const needsAck = unready && acknowledgedRevision !== revision;
  // Acknowledged, and the reader for the returned till is still loading: loading, not reload.
  const catchingUp = unready && acknowledgedRevision === revision && fresh === undefined;
  useEffect(() => {
    if (!needsAck || acknowledging || typeof revision !== "number") return;
    acknowledging = true;
    acknowledge({ deviceKey: deviceKey(), ...(till ? { tillId: till } : {}), loadedMode: "attempts", loadedRevision: revision })
      .then((ack) => { rememberTill(ack.tillId); acknowledgedRevision = revision; accessChanged(); })
      .catch(() => setRefused(true))
      .finally(() => { acknowledging = false; });
  }, [needsAck, acknowledge, till, revision]);
  return useMemo((): CommerceAccess | undefined => {
    if (!result || needsAck || catchingUp) return undefined;
    const { cutoverRevision: _revision, ...access } = result;
    void _revision;
    return access;
  }, [result, needsAck, catchingUp]);
}
/* eslint-enable react-hooks/refs */

/** The cutover's access and what the pay panel can do on this till now (pinned per Convex client: one per page load). */
export function usePayMode() {
  const access = useCommerceAccess();
  return { access, mode: payMode(access, useConvex()) };
}

/**
 * The order's live attempt; null when it has none. Pass the order's active attempt id: another
 * till's attempt is known only by it ("Payment in progress on Till 1 · Ploy").
 */
export function usePaymentAttempt(orderId: OrderId | null, activeAttemptId?: Id<"paymentAttempts">): PaymentAttemptView | null | undefined {
  // Loading until this tab's key is claimed (whether the payment is this tab's depends on it)
  // and the attempt flow has loaded.
  const flow = useAttempts(Boolean(orderId));
  const tabKey = useSyncExternalStore(flow?.subscribeTab ?? noSubscribe, flow?.currentTab ?? noTab, noTab);
  const result = useQuery(api.pos.commands.resumePaymentAttempt.resumePaymentAttempt, orderId && tabKey ? { orderId, tillId: tillId(), tabKey } : "skip");
  return useMemo(() => {
    if (!orderId) return null;
    if (result === undefined || !tabKey || !flow) return undefined;
    return flow.attemptReading(result, orderId, activeAttemptId);
  }, [result, orderId, activeAttemptId, tabKey, flow]);
}

/**
 * The order's payer's prepaid credit at its branch (Customers Phase 4c), amount only: null when credit
 * is off for this staff member or the order has no payer; `merging` while the payer's profiles merge.
 */
export function usePayerCredit(orderId: OrderId | null, branchId?: Id<"branches">) {
  const result = useQuery(api.pos.checkoutCredit.payerCredit, orderId ? { orderId, branchId } : "skip");
  return orderId ? result : null;
}

/**
 * The order's membership panel (Customers Phase 4d): plans this staff member can sell to its payer,
 * the payer's active membership and whether the rows' member prices need updating. Null when off.
 */
export function useOrderMembership(orderId: OrderId | null, customerId?: Id<"customers">, resortDate?: string) {
  const result = useQuery(api.pos.memberships.orderMembership, orderId ? { orderId, resortDate } : customerId ? { customerId, resortDate } : "skip");
  return orderId || customerId ? result : null;
}

/** The other admitted tills a payment can be handed over to, and this till's label; read only while `wanted`. */
export function useHandoverTills(wanted: boolean) {
  return useQuery(api.pos.commands.handoverPaymentAttempt.handoverTills, wanted ? { tillId: tillId() } : "skip");
}

/** Whether payments can reach the server now: the browser is online and the live connection is up. */
export function useConnected() {
  const online = useOnline();
  const state = useConvexConnectionState();
  // Before the first connection the page is still loading, not disconnected.
  return online && (!state.hasEverConnected || state.isWebSocketConnected);
}

/** The pay desk's writes: the attempt flow (loaded on first use), the direct panel, credit and memberships. Timed under ?timing=1. */
export function usePayActions(): PayDeskActions {
  // One named hook per command, so each endpoint's caller is visible where it is wired.
  const start = useMutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt);
  const change = useMutation(api.pos.commands.changePaymentPlan.changePaymentPlan);
  const arm = useMutation(api.pos.commands.armPaymentLeg.armPaymentLeg);
  const record = useMutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg);
  const settle = useMutation(api.pos.commands.settleOrder.settlePaymentAttempt);
  const cancel = useMutation(api.pos.commands.cancelPaymentAttempt.cancelPaymentAttempt);
  const preview = useMutation(api.pos.commands.recoverPaymentAttempt.previewPaymentRecovery);
  const startRecovery = useMutation(api.pos.commands.recoverPaymentAttempt.startPaymentRecovery);
  const giveBack = useMutation(api.pos.commands.recoverPaymentAttempt.armPaymentGiveBack);
  const swap = useMutation(api.pos.commands.recoverPaymentAttempt.beginPaymentSwap);
  const release = useMutation(api.pos.commands.handoverPaymentAttempt.releasePaymentAttempt);
  const takeOver = useMutation(api.pos.commands.handoverPaymentAttempt.takeOverPaymentAttempt);
  const emailChoice = useMutation(api.pos.commands.paymentEmailChoice.setPaymentEmailChoice);
  const split = useMutation(api.pos.commands.splitStayPayment.splitStayPayment);
  const openPanel = useMutation(api.commerce.paymentCutover.openDirectPanel);
  const instructPanel = useMutation(api.commerce.paymentCutover.instructDirectPanel);
  const answerPanel = useMutation(api.commerce.paymentCutover.answerDirectPanel);
  const takeOverPanel = useMutation(api.commerce.paymentCutover.takeOverDirectPanel);
  const addCreditTopUp = useMutation(api.pos.checkoutCredit.addCreditTopUp);
  const addMembershipSale = useMutation(api.pos.memberships.addMembershipSale);
  const refreshMembers = useMutation(api.pos.memberships.refreshMemberPrices);
  const actions = useMemo((): PayDeskActions => {
    const calls: AttemptCalls = { start, change, arm, record, settle, cancel, preview, startRecovery, giveBack, swap, release, takeOver, emailChoice, split, openPanel, instructPanel, answerPanel, takeOverPanel };
    return { ...lazyAttemptActions(calls), ...directPanel(calls), addCreditTopUp, addMembershipSale, refreshMemberPrices: withSwapOwner(refreshMembers) };
  }, [start, change, arm, record, settle, cancel, preview, startRecovery, giveBack, swap, release, takeOver, emailChoice, split, openPanel, instructPanel, answerPanel, takeOverPanel,
    addCreditTopUp, addMembershipSale, refreshMembers]);
  return useTimedActions(actions, "commerce.");
}

/** The direct panel's registration calls, on this device (its till) and the panel's tab. */
function directPanel(call: AttemptCalls): Pick<PayActions, DirectPanelActions> {
  const device = <A extends { tillId?: string }>(args: A) => {
    const till = args.tillId ?? serverTillId();
    return { ...args, deviceKey: deviceKey(), ...(till ? { tillId: till as Id<"tills"> } : {}) };
  };
  return {
    async openDirectPanel(args) {
      const { tillId: registered, previous } = await call.openPanel(device(args));
      rememberTill(registered);
      return previous ? { previous } : null;
    },
    instructDirectPanel: (args) => call.instructPanel(device(args)),
    answerDirectPanel: (args) => call.answerPanel({ ...device(args), outcome: "notTaken" }),
    takeOverDirectPanel: (args) => call.takeOverPanel({ ...args, deviceKey: deviceKey() }),
  };
}
