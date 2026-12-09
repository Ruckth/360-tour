import { ConvexError, v, type Infer } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { canReadCheckoutOrder, staffMutation, staffQuery } from '../auth/model';
import { reserveWrites } from '../lib/readBudget';
import {
  DIRECT_PANEL_STALE_MS, assertInstruction, assertNoOnlinePayment, deleteDirectPanel, directInstructionArgs, directPanelPage, directPanelSettled, directPanelsHold,
  directPanelTill, ensurePaymentTill, findDevicePaymentTill, findDirectPanel, findPaymentTill, isOpenOrder, matchesInstruction,
  openPaymentAttempts, orderDirectPanels, ownsPanel, stayCollectionPanel, panelInstanceId, panelOwner, panelRevision, patchDirectPanel, patchPaymentTill, paymentTillLabel,
  paymentTillsAtRevision, readDirectPanels, readPaymentOrder, receiptRecordsPanel, receiptUsed, registerDirectPanel, reserveDirectStayCollection, retirePaymentTill,
  linkReceipt, tillHasDirectPanels, validPaymentDeviceKey, type DirectPanel, type DirectInstruction as DirectPanelInstruction,
} from '../pos/model';
import { admitsNewUses, couponVersion } from '../marketing/model';
import { usesExpandedTargets } from '../shared/guestCouponScope';
import { posCouponMessage } from '../shared/posCoupons';
import { sha256 } from '../shared/displayTokens';
import { appendRecordHistory } from '../settings/model';
import { ensureDefaultBranch } from './ensureDefaultBranch';
import { checkoutPaused, cutoverRevision, cutoverStarted, refuseElsewhere, refusePaused, refuseReload } from './private/paymentAdmission';
import { readCommerceSettings } from './private/readSettings';
import { editCommerceSettings, settingsEditArgs, settingsEditResult } from './private/settings';
import { paymentsMode } from './validators';

const panelArgs = { tillId: v.optional(v.id('tills')), panelKey: v.string() };
type DirectInstructionArgs = Infer<typeof directInstructionArgs>;

function refuseAlreadySwitched(): never {
  throw new ConvexError({
    code: 'PAYMENTS_ALREADY_SWITCHED',
    message: 'New payments are already on. Resolve payment issues in the new checkout.',
  });
}

export const setPaused = staffMutation({
  capability: 'approve',
  args: { ...settingsEditArgs, paused: v.boolean() },
  returns: settingsEditResult,
  handler: async (ctx, { paused, ...edit }) => editCommerceSettings(ctx, ctx.staff, {
    ...edit, kind: 'updateSettings', input: { paused },
  }, async current => {
    if (current.paymentsMode === 'attempts') refuseAlreadySwitched();
    const cutover = paused
      ? current.cutover ?? { pausedAt: Date.now(), actor: ctx.staff.tokenIdentifier }
      : undefined;
    return paused ? { cutover, cutoverStartedAt: current.cutoverStartedAt ?? cutover!.pausedAt } : { cutover };
  }),
});

export const activate = staffMutation({
  capability: 'approve',
  args: settingsEditArgs,
  returns: settingsEditResult,
  handler: async (ctx, edit) => {
    return await editCommerceSettings(ctx, ctx.staff, {
      ...edit, kind: 'updateSettings', input: { paymentsMode: 'attempts' },
    }, async current => {
      if (current.paymentsMode === 'attempts') refuseAlreadySwitched();
      if (!current.cutover) throw new ConvexError({ code: 'PAYMENT_PAUSE_REQUIRED', message: 'Pause checkout before switching to new payments.' });
      const [registered, displayTill, { attempts, moreAttempts }] = await Promise.all([
        directPanelPage(ctx), findPaymentTill(ctx), openPaymentAttempts(ctx),
      ]);
      const panels = registered.map(({ tillId, panelKey, orderId, actor, openedAt }) =>
        ({ tillId, tillKey: paymentTillLabel({ _id: tillId }), panelKey, orderId, actor, openedAt }));
      if (displayTill) {
        panels.push(...(displayTill.paymentRollout?.panels ?? []).map(panel =>
          ({ ...panel, tillId: displayTill._id, tillKey: paymentTillLabel(displayTill) })));
      }
      if (panels.length || attempts.length) {
        throw new ConvexError({
          code: 'PAYMENTS_STILL_OPEN', message: 'Finish or reconcile open payments before switching.',
          panels, attempts, moreAttempts,
        });
      }
      return {
        paymentsMode: 'attempts',
        cutover: {
          pausedAt: current.cutover.pausedAt, activatedAt: Date.now(),
          actor: ctx.staff.tokenIdentifier, revision: current.revision + 1,
        },
      };
    }, async () => { await ensureDefaultBranch(ctx); });
  },
});

const instruction = v.object({ ...directInstructionArgs.fields, at: v.number() });
const publicInstruction = ({ revision, due, tenders, at }: DirectPanelInstruction) => ({ revision, due, tenders, at });

async function admitOrderCoupon(ctx: QueryCtx, order: NonNullable<Awaited<ReturnType<typeof readPaymentOrder>>>) {
  if (!order.promotion) return { admittedCoupon: undefined, expanded: false };
  const version = await couponVersion(ctx, order.promotion.couponId, order.promotion.couponVersion);
  if (!admitsNewUses(version)) {
    const problem = { code: 'scopes_off' as const };
    throw new ConvexError({ code: 'coupon_unavailable', message: posCouponMessage(problem), problem, couponCode: order.promotion.code });
  }
  return {
    admittedCoupon: { couponId: order.promotion.couponId, couponVersion: order.promotion.couponVersion },
    expanded: usesExpandedTargets(version),
  };
}
/**
 * `check`: from the cutover's first pause on, the desk checks the earlier panel before any
 * instruction. `instruction`: what it last asked staff to collect; `matches`: the order is still
 * the one it was shown for, so Taken can record exactly that.
 */
const previousPanel = v.object({
  tillId: v.id('tills'), panelKey: v.string(), openedAt: v.number(), check: v.boolean(),
  instruction: v.optional(instruction), matches: v.boolean(), notifyGuest: v.optional(v.boolean()),
});
const deviceArgs = { deviceKey: v.optional(v.string()), tabKey: v.optional(v.string()) };

function includeInstructedStays(held: true | Id<'bookings'>[] | undefined, stays: Id<'bookings'>[]) {
  if (!stays.length || held === true) return held;
  if (!held) return true;
  return stays.some(id => !held.includes(id)) ? [...new Set([...held, ...stays])] : held;
}

/**
 * Register each direct panel before it can show a payment instruction, with that instruction. A
 * registration belongs to its cashier's till and tab: reopening the order there (a reload too)
 * continues it (`previous`). Once the cutover has started its instruction may already have been
 * paid, so the desk checks it first (`check`) and records only exactly that; another till or tab
 * sees it in progress elsewhere until a manager takes it over or reconciles it. Stay claims
 * enforce the same ownership from the first saved instruction, including before the cutover.
 */
export const openDirectPanel = staffMutation({
  capability: 'checkout',
  args: { ...panelArgs, ...deviceArgs, orderId: v.id('orders'), instruction: v.optional(directInstructionArgs) },
  returns: v.object({ tillId: v.id('tills'), previous: v.optional(previousPanel) }),
  handler: async (ctx, { tillId, orderId, panelKey, deviceKey, tabKey, instruction }) => {
    if (!panelKey.trim() || panelKey.length > 128) throw new ConvexError({ code: 'INVALID_PAY_PANEL', message: 'Reopen the pay panel.' });
    if ((deviceKey !== undefined && !validPaymentDeviceKey(deviceKey)) || (tabKey !== undefined && !validPaymentDeviceKey(tabKey))) refuseReload();
    if (instruction) assertInstruction(instruction);
    const order = await readPaymentOrder(ctx, orderId);
    if (!order || !isOpenOrder(order) || !canReadCheckoutOrder(ctx.staff, order)) {
      throw new ConvexError({ code: 'PAY_PANEL_ORDER_UNAVAILABLE', message: 'This order is unavailable for payment.' });
    }
    // A guest paying online holds the bill: no panel opens on it, instructed or not (onlinePayment.ts openDeskInstruction).
    assertNoOnlinePayment(order);
    const settings = await readCommerceSettings(ctx);
    if (settings.paymentsMode !== 'direct') refuseReload();
    const till = deviceKey ? await findDevicePaymentTill(ctx, deviceKey) : await findPaymentTill(ctx, tillId);
    if (!deviceKey && till?.key === 'payment') refuseReload();
    const owner = await panelOwner(ctx.staff.tokenIdentifier, till, tabKey);
    const existing = till && await findDirectPanel(ctx, till, panelKey);
    if (existing && (existing.orderId !== orderId || !ownsPanel(existing, owner))) {
      throw new ConvexError({ code: 'KEY_CONFLICT', message: 'This pay panel key is already in use.' });
    }
    const panels = await orderDirectPanels(ctx, orderId, till, 'all');
    const holder = stayCollectionPanel(panels);
    if (holder && !ownsPanel(holder, owner)) await refusePanelElsewhere(ctx, holder, ctx.staff.capabilities.approve);
    if (existing && !holder) {
      const saved = 'instruction' in existing ? existing.instruction : undefined;
      if (!instruction || sameInstruction(saved, instruction)) return { tillId: existing.tillId };
    }
    const started = cutoverStarted(settings) || Boolean(holder);
    const reserveInstruction = () => instruction?.due ? reserveDirectStayCollection(ctx, order, instruction) : [];
    const admitInstruction = async (at: number) => {
      if (instruction) {
        if (order.revision !== instruction.revision || order.due !== instruction.due) {
          throw new ConvexError('Review the current order before taking payment.');
        }
        const { admittedCoupon } = await admitOrderCoupon(ctx, order);
        return { ...instruction, at, ...(admittedCoupon ? { admittedCoupon } : {}) };
      }
      await admitOrderCoupon(ctx, order);
      return undefined;
    };
    const mine = holder ?? existing ?? panels.find(panel => ownsPanel(panel, owner));
    if (mine) {
      // Reopened after the cutover started: only exactly its instruction, or a recorded Not taken, follows.
      const revision = panelRevision(mine) + 1;
      if (started && !('listed' in mine) && !mine.checking) await patchDirectPanel(ctx, mine._id, { checking: true, revision });
      // Before it, the reopened panel shows this opening instruction instead: the registration keeps that.
      if (!started && !('listed' in mine) && !sameInstruction(mine.instruction, instruction)) {
        const nextInstruction = await admitInstruction(Date.now());
        const stays = await reserveInstruction();
        await patchDirectPanel(ctx, mine._id, { stayCollection: includeInstructedStays(mine.stayCollection ?? true, stays), instruction: nextInstruction, revision });
        return { tillId: mine.tillId, previous: { tillId: mine.tillId, panelKey: mine.panelKey, openedAt: mine.openedAt, check: false, matches: false } };
      }
      if (!started && !('listed' in mine) && !mine.instruction && !instruction) {
        await admitOrderCoupon(ctx, order);
      }
      const shown = 'instruction' in mine ? mine.instruction : undefined;
      return {
        tillId: mine.tillId,
        previous: {
          tillId: mine.tillId, panelKey: mine.panelKey, openedAt: mine.openedAt, check: directPanelsHold(started, panels),
          ...(shown ? { instruction: publicInstruction(shown) } : {}),
          ...('notifyGuest' in mine && mine.notifyGuest !== undefined ? { notifyGuest: mine.notifyGuest } : {}),
          matches: shown !== undefined && shown.revision === order.revision && shown.due === order.due,
        },
      };
    }
    if (directPanelsHold(started, panels)) await refusePanelElsewhere(ctx, panels[0], ctx.staff.capabilities.approve);
    if (checkoutPaused(settings)) refusePaused();
    const now = Date.now();
    const nextInstruction = await admitInstruction(now);
    const stays = await reserveInstruction();
    const registeredTill = till?._id ?? await ensurePaymentTill(ctx, deviceKey);
    await registerDirectPanel(ctx, {
      tillId: registeredTill, panelKey, orderId, actor: ctx.staff.tokenIdentifier, actorEmail: ctx.staff.email, openedAt: now,
      stayCollection: stays,
      ...(owner.tab ? { ownerTab: owner.tab } : {}), ...(nextInstruction ? { instruction: nextInstruction } : {}),
    });
    return { tillId: registeredTill };
  },
});

/** Another till or tab holds the order's open instruction. A manager is given what Take over names. */
async function refusePanelElsewhere(ctx: QueryCtx, panel: DirectPanel, manager: boolean): Promise<never> {
  const till = await findPaymentTill(ctx, panel.tillId);
  refuseElsewhere({
    tillKey: till ? paymentTillLabel(till) : 'Till', openedAt: panel.openedAt,
    ...(manager ? { tillId: panel.tillId, panelKey: panel.panelKey } : {}),
  });
}

/** This operator's registration for the order, by its key, on this device and tab. */
async function ownRegistration(
  ctx: QueryCtx, actor: string, { orderId, panelKey, tillId, deviceKey, tabKey }: { orderId: Id<'orders'>; panelKey: string; tillId?: Id<'tills'>; deviceKey?: string; tabKey?: string },
) {
  const till = await directPanelTill(ctx, { deviceKey, tillId });
  const panel = till && await findDirectPanel(ctx, till, panelKey);
  if (!panel || 'listed' in panel || panel.orderId !== orderId || !ownsPanel(panel, await panelOwner(actor, till, tabKey))) return undefined;
  return panel;
}

const registrationArgs = { ...panelArgs, ...deviceArgs, orderId: v.id('orders') };

/** The saved instruction is `instruction` (both none, or the same order revision, due and tenders). */
const sameInstruction = (saved: DirectPanelInstruction | undefined, instruction: DirectInstructionArgs | null | undefined) =>
  instruction ? matchesInstruction(saved, instruction) : saved === undefined;

/**
 * The instruction the panel shows now (another tender, a split's parts; `null` while it shows none,
 * such as a split whose parts don't cover the bill yet) and its booking email choice. Best effort
 * before the cutover starts. From then on the panel shows an instruction only once this saved it,
 * and a panel this can't find is refused. A registration being checked keeps its earlier
 * instruction until staff record Not taken (answerDirectPanel), so a reopened panel never replaces
 * what may have been paid; its email choice can still change.
 */
export const instructDirectPanel = staffMutation({
  capability: 'checkout',
  args: { ...registrationArgs, instruction: v.optional(v.union(directInstructionArgs, v.null())), notifyGuest: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { instruction, notifyGuest, ...registration }) => {
    if (instruction) assertInstruction(instruction);
    const panel = await ownRegistration(ctx, ctx.staff.tokenIdentifier, registration);
    const changed = instruction !== undefined && !sameInstruction(panel?.instruction, instruction);
    if (panel && changed && panel.checking) throw new ConvexError({ code: 'PAY_PANEL_CHECK_FIRST', message: 'Check the previous payment first.' });
    const order = await readPaymentOrder(ctx, registration.orderId);
    // A panel never shows or keeps an instruction while a guest pays the bill online.
    if (order) assertNoOnlinePayment(order);
    let stays: Id<'bookings'>[] = [];
    let admittedCoupon: { couponId: Id<'coupons'>; couponVersion: number } | undefined;
    let expandedCoupon = false;
    if (instruction) {
      if (!order || !isOpenOrder(order) || !canReadCheckoutOrder(ctx.staff, order)) throw new ConvexError('This order is unavailable for payment.');
      if (order.revision !== instruction.revision || order.due !== instruction.due) {
        throw new ConvexError('Review the current order before taking payment.');
      }
      if (!panel || changed) {
        const admitted = await admitOrderCoupon(ctx, order);
        admittedCoupon = admitted.admittedCoupon;
        expandedCoupon = admitted.expanded;
      }
      if (instruction.due) {
        const holder = stayCollectionPanel(await orderDirectPanels(ctx, order._id, undefined, 'all'));
        if (holder && (!panel || holder.panelKey !== panel.panelKey || holder.tillId !== panel.tillId)) {
          await refusePanelElsewhere(ctx, holder, ctx.staff.capabilities.approve);
        }
        stays = await reserveDirectStayCollection(ctx, order, instruction, { catalogueInstructed: matchesInstruction(panel?.instruction, instruction) });
      }
    }
    if (!panel) {
      if (stays.length || expandedCoupon || cutoverStarted(await readCommerceSettings(ctx))) {
        throw new ConvexError({ code: 'PAY_PANEL_UNREGISTERED', message: "This payment wasn't saved. Go back to the order and open it again." });
      }
      return null;
    }
    const stayCollection = includeInstructedStays(panel.stayCollection, stays);
    const claimChanged = stayCollection !== panel.stayCollection;
    const patch = {
      ...(claimChanged ? { stayCollection } : {}),
      ...(changed ? { instruction: instruction ? { ...instruction, at: Date.now(), ...(admittedCoupon ? { admittedCoupon } : {}) } : undefined } : {}),
      ...(changed || claimChanged ? { revision: panelRevision(panel) + 1 } : {}),
      ...(notifyGuest !== undefined && notifyGuest !== panel.notifyGuest ? { notifyGuest } : {}),
    };
    if (Object.keys(patch).length) await patchDirectPanel(ctx, panel._id, patch);
    return null;
  },
});

/**
 * Check previous payment → Not taken, outside the pause: the earlier instruction took nothing, so
 * the panel can show a new one. During the pause a manager reconciles instead.
 */
export const answerDirectPanel = staffMutation({
  capability: 'checkout',
  args: { ...registrationArgs, outcome: v.literal('notTaken') },
  returns: v.null(),
  handler: async (ctx, { outcome, ...registration }) => {
    const settings = await readCommerceSettings(ctx);
    if (settings.paymentsMode !== 'direct') refuseReload();
    const panel = await ownRegistration(ctx, ctx.staff.tokenIdentifier, registration);
    if (!panel?.checking) return null;
    if (checkoutPaused(settings)) refusePaused();
    await patchDirectPanel(ctx, panel._id, { checking: false, instruction: undefined, stayCollection: [], revision: panelRevision(panel) + 1 });
    reserveWrites(ctx, 1);
    await appendRecordHistory(ctx, {
      entityType: 'till', entityId: panel.tillId, actor: ctx.staff.email, kind: 'direct_panel_checked',
      after: { panelKey: panel.panelKey, orderId: panel.orderId, outcome, instruction: panel.instruction ?? null },
    });
    return null;
  },
});

/**
 * A manager moves an open direct registration to this till and tab after checking the terminal and
 * drawer and confirming its operator has stopped. Its instruction stays, so this till checks it
 * before anything else.
 */
export const takeOverDirectPanel = staffMutation({
  capability: 'approve',
  args: { orderId: v.id('orders'), tillId: v.id('tills'), panelKey: v.string(), deviceKey: v.string(), tabKey: v.string(), stoppedPreviousOperator: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { orderId, tillId, panelKey, deviceKey, tabKey, stoppedPreviousOperator }) => {
    if (!validPaymentDeviceKey(deviceKey) || !validPaymentDeviceKey(tabKey)) refuseReload();
    if (!stoppedPreviousOperator) throw new ConvexError({ code: 'OPERATOR_NOT_STOPPED', message: 'Confirm the other till has stopped first.' });
    const settings = await readCommerceSettings(ctx);
    if (settings.paymentsMode !== 'direct') refuseReload();
    const order = await readPaymentOrder(ctx, orderId);
    if (!order || !canReadCheckoutOrder(ctx.staff, order)) throw new ConvexError({ code: 'PAY_PANEL_ORDER_UNAVAILABLE', message: 'This order is unavailable for payment.' });
    const from = await findPaymentTill(ctx, tillId);
    const panel = from && await findDirectPanel(ctx, from, panelKey);
    if (!panel || panel.orderId !== orderId) return null;
    const to = await ensurePaymentTill(ctx, deviceKey);
    const owner = { actor: ctx.staff.tokenIdentifier, tillId: to, tab: await sha256(tabKey) };
    if (ownsPanel(panel, owner)) return null;
    const moved = { tillId: to, actor: owner.actor, actorEmail: ctx.staff.email, ownerTab: owner.tab, checking: true, revision: panelRevision(panel) + 1 };
    if ('listed' in panel) {
      await deleteDirectPanel(ctx, panel);
      await registerDirectPanel(ctx, { ...moved, openedAt: panel.openedAt, panelKey, orderId });
    } else {
      await patchDirectPanel(ctx, panel._id, moved);
    }
    reserveWrites(ctx, 1);
    await appendRecordHistory(ctx, {
      entityType: 'till', entityId: panel.tillId, actor: ctx.staff.email, kind: 'direct_panel_taken_over',
      before: { tillId: panel.tillId, panelActor: panel.actor }, after: { tillId: to, panelKey, orderId, panelActor: owner.actor },
    });
    return null;
  },
});

/** Older clients may still call this on navigation. Only settlement or reconciliation releases an admission. */
export const closeDirectPanel = staffMutation({
  capability: 'checkout',
  args: panelArgs,
  returns: v.null(),
  handler: async (ctx, { tillId, panelKey }) => {
    const till = await findPaymentTill(ctx, tillId);
    const panel = till && await findDirectPanel(ctx, till, panelKey);
    if (!panel) return null;
    if (panel.actor !== ctx.staff.tokenIdentifier) {
      throw new ConvexError({ code: 'NEEDS_MANAGER', message: 'Ask a manager to reconcile this pay panel.' });
    }
    throw new ConvexError({ code: 'PAY_PANEL_UNVERIFIED', message: 'Record the sale or ask a manager to verify what was taken.' });
  },
});

const panelRow = v.object({
  tillId: v.id('tills'), tillKey: v.string(), panelKey: v.string(), orderId: v.id('orders'),
  orderNumber: v.union(v.number(), v.null()), orderStatus: v.union(v.literal('draft'), v.literal('paid'), v.literal('void'), v.literal('discarded'), v.null()),
  receiptNumber: v.union(v.number(), v.null()), receiptUsed: v.boolean(),
  actor: v.string(), actorEmail: v.optional(v.string()), openedAt: v.number(),
  instruction: v.optional(instruction), settled: v.boolean(), stale: v.boolean(),
  /** Which registration this row is, which reconcileDirectPanel's `expectedInstanceId` names. */
  instanceId: v.string(),
  /** The registration's review revision, which reconcileDirectPanel's `expectedRevision` names. */
  revision: v.number(),
  /** Recorded would succeed: the receipt records exactly this instruction and accounts for no other panel. */
  canRecord: v.boolean(),
});

/** First page of open admissions. Reconciliation removes rows and makes the next ones visible. */
export const directPanels = staffQuery({
  capability: 'approve',
  args: {},
  returns: v.array(panelRow),
  handler: async ctx => {
    const now = Date.now();
    const [panels, displayTill] = await Promise.all([directPanelPage(ctx), findPaymentTill(ctx)]);
    const rows = await Promise.all(panels.map(async panel => {
      const [order, till] = await Promise.all([readPaymentOrder(ctx, panel.orderId), findPaymentTill(ctx, panel.tillId)]);
      return projectPanel(ctx, panel, order, till ? paymentTillLabel(till) : 'Till', now);
    }));
    if (displayTill) {
      for (const { panel, order } of await readDirectPanels(ctx, displayTill)) {
        rows.push(await projectPanel(ctx, { ...panel, tillId: displayTill._id, listed: true }, order, paymentTillLabel(displayTill), now));
      }
    }
    return rows;
  },
});

async function projectPanel(
  ctx: QueryCtx, panel: DirectPanel, order: Awaited<ReturnType<typeof readPaymentOrder>>, tillKey: string, now: number,
) {
  const shown = 'instruction' in panel ? panel.instruction : undefined;
  return {
    tillId: panel.tillId, tillKey, panelKey: panel.panelKey, orderId: panel.orderId,
    orderNumber: order?.orderNumber ?? null, orderStatus: order?.status ?? null,
    receiptNumber: order?.receiptNumber ?? null, receiptUsed: Boolean(order && receiptUsed(order)),
    actor: panel.actor, ...('actorEmail' in panel && panel.actorEmail ? { actorEmail: panel.actorEmail } : {}),
    openedAt: panel.openedAt, ...(shown ? { instruction: publicInstruction(shown) } : {}), instanceId: panelInstanceId(panel), revision: panelRevision(panel),
    settled: directPanelSettled(order), stale: now - panel.openedAt > DIRECT_PANEL_STALE_MS,
    canRecord: Boolean(order && !receiptUsed(order) && await receiptRecordsPanel(ctx, panel, order)),
  };
}

/**
 * A manager resolves an open registration after checking the terminal and drawer and confirming
 * its operator has stopped (`stoppedPreviousOperator`). `expectedInstanceId` and `expectedRevision`
 * name the reviewed registration and its revision; if it was replaced under the same key, or the
 * till changed its instruction, checked state or owner since, nothing is resolved. Recorded
 * needs the receipt that records exactly this registration's instruction, issued by its cashier;
 * a receipt from another panel never resolves it. Collected without receipt records an audited
 * note for externally collected money that no receipt accounts for (e.g. a duplicate collection).
 */
export const reconcileDirectPanel = staffMutation({
  capability: 'approve',
  args: {
    tillId: v.id('tills'), panelKey: v.string(),
    outcome: v.union(v.literal('recorded'), v.literal('nothing_taken'), v.literal('collected_unrecorded')),
    note: v.optional(v.string()),
    expectedInstanceId: v.string(),
    expectedRevision: v.number(),
    stoppedPreviousOperator: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, { tillId, panelKey, outcome, note, expectedInstanceId, expectedRevision, stoppedPreviousOperator }) => {
    if (!stoppedPreviousOperator) throw new ConvexError({ code: 'OPERATOR_NOT_STOPPED', message: 'Confirm the other till has stopped first.' });
    const cleanNote = note?.trim();
    if (outcome === 'collected_unrecorded' && (!cleanNote || cleanNote.length > 500)) {
      throw new ConvexError({
        code: 'RECONCILE_NOTE_REQUIRED',
        message: 'Describe what the terminal or drawer showed and how it was resolved (1–500 characters).',
      });
    }
    const till = await findPaymentTill(ctx, tillId);
    const panel = till && await findDirectPanel(ctx, till, panelKey);
    if (!panel) return null;
    if (panelInstanceId(panel) !== expectedInstanceId || panelRevision(panel) !== expectedRevision) {
      throw new ConvexError({ code: 'PAY_PANEL_CHANGED', message: 'This pay panel changed on the till. Review the current instruction first.' });
    }
    const order = outcome === 'recorded' ? await readPaymentOrder(ctx, panel.orderId) : undefined;
    if (outcome === 'recorded') {
      if (!directPanelSettled(order)) throw new ConvexError({ code: 'PAY_PANEL_NOT_PAID', message: 'Record the payment before reconciling this panel.' });
      if (!await receiptRecordsPanel(ctx, panel, order)) {
        throw new ConvexError({ code: 'PAY_PANEL_OTHER_RECEIPT', message: "This receipt doesn't record this panel's payment. Check the terminal and drawer for it." });
      }
      if (receiptUsed(order!)) {
        throw new ConvexError({
          code: 'PAY_PANEL_RECEIPT_USED',
          message: "This receipt already records another pay panel's payment. Check the terminal and drawer for this one.",
        });
      }
    }
    await deleteDirectPanel(ctx, panel);
    // The receipt accounts for this registration only: it can't clear another one.
    if (order) await linkReceipt(ctx, order._id, panel, 'manager');
    reserveWrites(ctx, 1);
    await appendRecordHistory(ctx, {
      entityType: 'till', entityId: till._id, actor: ctx.staff.email, kind: 'direct_panel_reconciled',
      after: {
        panelKey, orderId: panel.orderId, panelActor: panel.actor, openedAt: panel.openedAt, outcome,
        ...(cleanNote ? { note: cleanNote } : {}),
        instruction: ('instruction' in panel ? panel.instruction : undefined) ?? null,
        ...(order ? { receiptNumber: order.receiptNumber, settleKey: order.settleKey } : {}),
      },
    });
    return null;
  },
});

/**
 * Retires a replaced payment till once all of its direct panels and payment attempts are resolved,
 * so it no longer blocks sale switches after the payments cutover.
 */
export const retireTill = staffMutation({
  capability: 'approve',
  args: { tillId: v.id('tills'), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { tillId, reason }) => {
    const clean = reason.trim();
    if (!clean || clean.length > 500) {
      throw new ConvexError({ code: 'INVALID_ADJUSTMENT_REASON', message: 'Enter a reason (1–500 characters).' });
    }
    const settings = await readCommerceSettings(ctx);
    if (settings.paymentsMode !== 'attempts') {
      throw new ConvexError({ code: 'PAYMENT_ATTEMPTS_DISABLED', message: 'Switch to new payments before retiring a till.' });
    }
    const till = await findPaymentTill(ctx, tillId);
    if (!till || till.key === 'default') {
      throw new ConvexError({ code: 'TILL_NOT_RETIREABLE', message: 'This till cannot be retired.' });
    }
    if (till.key === 'retired') return null;
    const [hasPanels, { attempts, moreAttempts }] = await Promise.all([
      tillHasDirectPanels(ctx, till), openPaymentAttempts(ctx),
    ]);
    if (hasPanels || moreAttempts || attempts.some(attempt => attempt.tillId === till._id)) {
      throw new ConvexError({ code: 'PAYMENTS_STILL_OPEN', message: 'Finish or reconcile this till’s open payments before retiring it.' });
    }
    const at = Date.now();
    await retirePaymentTill(ctx, till, { at, actor: ctx.staff.email, reason: clean });
    reserveWrites(ctx, 1);
    await appendRecordHistory(ctx, {
      entityType: 'till', entityId: till._id, actor: ctx.staff.email, kind: 'till_retired',
      after: { tillKey: paymentTillLabel(till), reason: clean, retiredAt: at },
    });
    return null;
  },
});

export const acknowledge = staffMutation({
  capability: 'checkout',
  args: { tillId: v.optional(v.id('tills')), deviceKey: v.optional(v.string()), loadedMode: paymentsMode, loadedRevision: v.number() },
  returns: v.object({ tillId: v.id('tills'), revision: v.number(), acknowledgedAt: v.number() }),
  handler: async (ctx, { deviceKey, loadedMode, loadedRevision }) => {
    const settings = await readCommerceSettings(ctx);
    const revision = cutoverRevision(settings);
    if (revision === null || loadedMode !== 'attempts' || loadedRevision !== revision || !validPaymentDeviceKey(deviceKey)) refuseReload();
    const till = await findPaymentTill(ctx, await ensurePaymentTill(ctx, deviceKey));
    if (!till || till.key === 'retired') refuseReload();
    const existing = till.paymentRollout?.acknowledged;
    if (existing?.mode === 'attempts' && existing.revision === revision) {
      return { tillId: till._id, revision, acknowledgedAt: existing.at };
    }
    const acknowledgedAt = Date.now();
    await patchPaymentTill(ctx, till, { acknowledged: { mode: 'attempts', revision, at: acknowledgedAt } });
    return { tillId: till._id, revision, acknowledgedAt };
  },
});

const tillStatus = { tillId: v.id('tills'), key: v.string() };
/** Which tills have reloaded since the cutover: the owner and managers who run it read this. */
export const status = staffQuery({
  capability: 'operations',
  args: {},
  returns: v.object({
    mode: paymentsMode, settingsRevision: v.number(), paused: v.boolean(),
    cutoverAt: v.union(v.number(), v.null()), cutoverRevision: v.union(v.number(), v.null()),
    acknowledged: v.array(v.object({ ...tillStatus, at: v.number() })),
    pending: v.array(v.object(tillStatus)), moreTills: v.boolean(),
  }),
  handler: async ctx => {
    const settings = await readCommerceSettings(ctx);
    const revision = cutoverRevision(settings);
    const tills = revision === null ? { acknowledged: [], pending: [], moreTills: false } : await paymentTillsAtRevision(ctx, revision);
    const summarize = (till: (typeof tills.pending)[number]) => ({ tillId: till._id, key: paymentTillLabel(till) });
    return {
      mode: settings.paymentsMode, settingsRevision: settings.revision, paused: checkoutPaused(settings),
      cutoverAt: settings.cutover?.activatedAt ?? null, cutoverRevision: revision, moreTills: tills.moreTills,
      acknowledged: tills.acknowledged.map(till => ({ ...summarize(till), at: till.paymentRollout!.acknowledged!.at })),
      pending: tills.pending.map(summarize),
    };
  },
});
