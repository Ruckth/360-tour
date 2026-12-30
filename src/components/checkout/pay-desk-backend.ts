import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { CommerceAccess, OrderId, PayActions, PaymentAttemptView } from "./types";
import { deviceKey, rememberTill, serverTillId, tillId, useServerTillId, type PayMode } from "./pay-desk";
import { useTimedActions } from "./timing-gate";
import { useKeptQuery } from "@/shared/convex/kept-queries";

/*
 * The pay desk's hooks over Convex, kept small because every checkout loads them: what this till may
 * sell and whether it can take payment, and the connection state. The attempt flow itself
 * (pay-desk-attempts) loads on demand: once the till is ready, or the first time a command or the
 * resume reader needs it.
 */

/** The commands the pay desk calls. */
export type Fns = {
  start: typeof api.pos.commands.startPaymentAttempt.startPaymentAttempt;
  change: typeof api.pos.commands.changePaymentPlan.changePaymentPlan;
  arm: typeof api.pos.commands.armPaymentLeg.armPaymentLeg;
  startAndArm: typeof api.pos.commands.oneCallPayment.startAndArm;
  record: typeof api.pos.commands.recordPaymentLeg.recordPaymentLeg;
  settle: typeof api.pos.commands.settleOrder.settlePaymentAttempt;
  recordAndSettle: typeof api.pos.commands.oneCallPayment.recordAndSettle;
  cancel: typeof api.pos.commands.cancelPaymentAttempt.cancelPaymentAttempt;
  preview: typeof api.pos.commands.recoverPaymentAttempt.previewPaymentRecovery;
  startRecovery: typeof api.pos.commands.recoverPaymentAttempt.startPaymentRecovery;
  giveBack: typeof api.pos.commands.recoverPaymentAttempt.armPaymentGiveBack;
  swap: typeof api.pos.commands.recoverPaymentAttempt.beginPaymentSwap;
  release: typeof api.pos.commands.handoverPaymentAttempt.releasePaymentAttempt;
  takeOver: typeof api.pos.commands.handoverPaymentAttempt.takeOverPaymentAttempt;
  emailChoice: typeof api.pos.commands.paymentEmailChoice.setPaymentEmailChoice;
  split: typeof api.pos.commands.splitStayPayment.splitStayPayment;
};
type Call<K extends keyof Fns> = (args: FunctionArgs<Fns[K]>) => Promise<FunctionReturnType<Fns[K]>>;
export type AttemptCalls = { [K in keyof Fns]: Call<K> };
type Write<F extends FunctionReference<"mutation">> = (args: FunctionArgs<F>) => Promise<FunctionReturnType<F>>;
/** The pay desk's writes, beside the attempt flow: prepaid credit and memberships. */
export type PayDeskActions = PayActions & {
  /** A prepaid credit top-up row for the order's payer (Customers Phase 4c). */
  addCreditTopUp: Write<typeof api.pos.checkoutCredit.addCreditTopUp>;
  /** A membership sale row for the order's payer (Customers Phase 4d). */
  addMembershipSale: Write<typeof api.pos.memberships.addMembershipSale>;
  /** Brings the order's member prices up to date with the payer's memberships now. */
  refreshMemberPrices: Write<typeof api.pos.memberships.refreshMemberPrices>;
};
const ATTEMPT_ACTIONS = ["startAttempt", "startAndArm", "changePlan", "armLeg", "saveCashTendered", "recordLeg", "settleAttempt", "recordAndSettle", "cancelAttempt", "previewRecovery", "recover", "handOver", "takeOver", "payRoomFirst", "setEmailChoice"] as const satisfies readonly (keyof PayActions)[];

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
function lazyAttemptActions(calls: AttemptCalls): PayActions {
  let actions: PayActions | null = null;
  const get = async () => (actions ??= (await loadAttempts()).payActions(calls, tillLoad));
  return Object.fromEntries(ATTEMPT_ACTIONS.map((name) => [name, async (args: never) => ((await get())[name] as (a: never) => Promise<unknown>)(args)])) as unknown as PayActions;
}

// One acknowledgement per page, whichever reader asks first; a refusal shows on all of them.
let admission: "idle" | "asking" | "refused" = "idle";
const admissionListeners = new Set<() => void>();
function setAdmission(next: typeof admission) {
  admission = next;
  for (const fn of admissionListeners) fn();
}
const subscribeAdmission = (fn: () => void) => { admissionListeners.add(fn); return () => { admissionListeners.delete(fn); }; };
/** Tests only: a new page load. */
export const resetTillAdmission = () => setAdmission("idle");

export function withSwapOwner<A extends { swapOwner?: { tillId: string; tabKey?: string } }, R>(mutate: (args: A) => Promise<R>) {
  return async (args: A) => {
    const id = serverTillId();
    if (!id) return mutate(args);
    const { claimTabKey } = await import("./pay-desk-tab");
    return mutate({ ...args, swapOwner: { tillId: id, tabKey: await claimTabKey() } });
  };
}

/**
 * This device's till, sent as a payment starts, is instructed, given back or taken over. Missing before
 * the till is admitted: the server then answers TILL_NEEDS_RELOAD and the reload screen shows.
 */
export function tillLoad() {
  const id = serverTillId();
  return id ? { load: { tillId: id, deviceKey: deviceKey() } } : {};
}

/**
 * What this staff member may sell here, and where (commerce/settings:getAccess), in one answer. On a
 * device that isn't a till yet it also makes it one (commerce/tills:acknowledge); selling needn't wait
 * for that, only taking payment does (`pay`).
 */
export function useCommerceAccess(): CommerceAccess | undefined {
  const remembered = useServerTillId();
  const refused = useSyncExternalStore(subscribeAdmission, () => admission === "refused", () => false);
  const result = useKeptQuery(api.commerce.settings.getAccess, { deviceKey: deviceKey() });
  const acknowledge = useMutation(api.commerce.tills.acknowledge);
  const unknown = result?.till === null;
  const till = result?.till && !result.till.retired ? result.till.tillId : null;
  useEffect(() => { if (till) rememberTill(till); }, [till]);
  useEffect(() => {
    if (!unknown || admission !== "idle") return;
    setAdmission("asking");
    acknowledge({ deviceKey: deviceKey() }).then((made) => { rememberTill(made.tillId); setAdmission("idle"); }, () => setAdmission("refused"));
  }, [unknown, acknowledge]);
  return useMemo((): CommerceAccess | undefined => {
    if (!result) return undefined;
    const { till: _till, ...access } = result;
    void _till;
    const pay: PayMode = result.till?.retired ? "retired" : till ? (till === remembered ? "ready" : "loading") : refused ? "reload" : "loading";
    return { ...access, pay };
  }, [result, till, remembered, refused]);
}

/** What the pay panel can do on this till now. */
export const usePayMode = (): PayMode => useCommerceAccess()?.pay ?? "loading";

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

/** The pay desk's writes: the attempt flow (loaded on first use), credit and memberships. Timed under ?timing=1. */
export function usePayActions(): PayDeskActions {
  // One named hook per command, so each endpoint's caller is visible where it is wired.
  const start = useMutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt);
  const change = useMutation(api.pos.commands.changePaymentPlan.changePaymentPlan);
  const arm = useMutation(api.pos.commands.armPaymentLeg.armPaymentLeg);
  const startAndArm = useMutation(api.pos.commands.oneCallPayment.startAndArm);
  const record = useMutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg);
  const settle = useMutation(api.pos.commands.settleOrder.settlePaymentAttempt);
  const recordAndSettle = useMutation(api.pos.commands.oneCallPayment.recordAndSettle);
  const cancel = useMutation(api.pos.commands.cancelPaymentAttempt.cancelPaymentAttempt);
  const preview = useMutation(api.pos.commands.recoverPaymentAttempt.previewPaymentRecovery);
  const startRecovery = useMutation(api.pos.commands.recoverPaymentAttempt.startPaymentRecovery);
  const giveBack = useMutation(api.pos.commands.recoverPaymentAttempt.armPaymentGiveBack);
  const swap = useMutation(api.pos.commands.recoverPaymentAttempt.beginPaymentSwap);
  const release = useMutation(api.pos.commands.handoverPaymentAttempt.releasePaymentAttempt);
  const takeOver = useMutation(api.pos.commands.handoverPaymentAttempt.takeOverPaymentAttempt);
  const emailChoice = useMutation(api.pos.commands.paymentEmailChoice.setPaymentEmailChoice);
  const split = useMutation(api.pos.commands.splitStayPayment.splitStayPayment);
  const addCreditTopUp = useMutation(api.pos.checkoutCredit.addCreditTopUp);
  const addMembershipSale = useMutation(api.pos.memberships.addMembershipSale);
  const refreshMembers = useMutation(api.pos.memberships.refreshMemberPrices);
  const actions = useMemo((): PayDeskActions => {
    const calls: AttemptCalls = { start, change, arm, startAndArm, record, settle, recordAndSettle, cancel, preview, startRecovery, giveBack, swap, release, takeOver, emailChoice, split };
    return { ...lazyAttemptActions(calls), addCreditTopUp, addMembershipSale, refreshMemberPrices: withSwapOwner(refreshMembers) };
  }, [start, change, arm, startAndArm, record, settle, recordAndSettle, cancel, preview, startRecovery, giveBack, swap, release, takeOver, emailChoice, split,
    addCreditTopUp, addMembershipSale, refreshMembers]);
  return useTimedActions(actions, "commerce.");
}
