import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { internalMutation, staffMutation, staffQuery, type StaffActor } from '../auth/model';
import { listBranches } from '../branches/model';
import { adjustmentRoute, bumpOrderCommerceRevision, readCommerceSettings } from '../commerce/model';
import { readBudget, reserveWrites } from '../lib/readBudget';
import { getEffectiveSettings } from '../settings/model';
import { orderSellingBranch } from '../shared/branchTypes';
import { COMMERCE_LIMITS, isCredit, isVoucherAmount, voucherBlock, VOUCHER_SALE } from '../shared/commerce';
import { addDays, isIsoDate } from '../shared/dates';
import { refuse } from '../shared/refuse';
import { resortMidnight, resortTodayIso } from '../shared/time';
import { seenOnArg } from '../shared/customerToday';
import { containsVoucherCode } from '../shared/voucherCode';
import { canReadCheckoutOrder } from './private/checkoutAccess';
import { coversBranch, creditBranchId } from './private/creditSpend';
import { sellingBranch } from './private/deskBranch';
import { assertCustomerCanLink, staffCustomerLens } from './private/customerAccess';
import { guestHolds } from './private/guestHolds';
import { onlyToday, reachReader, requireReach } from './private/customerScope';
import { orderLines } from './private/orderLines';
import { assertRoom, CURRENCY, editableOrder, lineSnapshot, logOrder, orderForWrite, refreshOrder, swapOwnerArgs } from './private/orderModel';
import { readOrderProjection } from './private/orderLifecycle';
import { orderAllows } from './private/orderStates';
import { rewardsToSpend } from './private/referralCredit';
import { soldPage } from './private/soldList';
import { stillOwed } from './private/stillOwed';
import { giftVoucher, lostValue, stoppedPastEnd, voucherEnded, writeVoucherExpiry } from './private/voucherEdits';
import { voucherForCode, voucherMask, voucherProblem, voucherReceiver, voucherRefusal } from './private/voucherDesk';

/**
 * Gift vouchers at the desk: sell one, enter a code on a bill, look one up, its slip, and the nightly end
 * (rules: docs/commerce/vouchers.md). Paying is the ordinary payment (startPaymentAttempt); changes to a sold
 * voucher are the shared edit command (pos/commands/adjust).
 */

const MAX_ENTERED = COMMERCE_LIMITS.sale.distinctFundingVouchers;
const refused = v.object({ status: v.literal('refused'), refusal: voucherRefusal });

/**
 * Adds a gift voucher to a bill: a product, or a custom amount (whole baht, ฿100–฿20,000). It is for the guest
 * staff choose, or only a name, or else the bill's guest. The row pins the branch, as a credit top-up does.
 */
export const addToOrder = staffMutation({
  capability: 'checkout',
  args: {
    ...swapOwnerArgs, orderId: v.optional(v.id('orders')), customerId: v.optional(v.id('customers')), branchId: v.optional(v.id('branches')),
    item: v.union(v.object({ templateId: v.id('voucherTemplates') }), v.object({ amount: v.number() })),
    forWhom: v.optional(v.union(v.object({ customerId: v.id('customers') }), v.object({ name: v.string() }))),
  },
  returns: v.object({ orderId: v.id('orders'), lineId: v.id('orderLines') }),
  handler: async (ctx, { item, forWhom, ...args }) => {
    const settings = await readCommerceSettings(ctx);
    const flag = settings.saleSwitches.vouchers;
    if (flag === 'off') refuse('SALE_SWITCH_OFF', 'Gift vouchers are switched off.', { kind: 'vouchers' });
    if (flag === 'managers' && ctx.staff.role === 'cashier') refuse('SALE_SWITCH_MANAGERS_ONLY', 'Only managers sell gift vouchers now.', { kind: 'vouchers' });
    const template = 'templateId' in item ? await ctx.db.get(item.templateId) : null;
    if ('templateId' in item && template?.status !== 'active') refuse('ITEM_ARCHIVED', 'This voucher is no longer on sale.', { name: template?.name ?? 'Gift voucher' });
    const amount = 'amount' in item ? item.amount : template!.faceValue;
    if (!isVoucherAmount(amount)) refuse('VOUCHER_AMOUNT', 'Enter a whole amount from ฿100 to ฿20,000.');
    const name = forWhom && 'name' in forWhom ? forWhom.name.trim() : '';
    if (name.length > VOUCHER_SALE.nameMax || containsVoucherCode(name)) refuse('VOUCHER_NAME', `Enter a name of at most ${VOUCHER_SALE.nameMax} characters.`);
    const guest = forWhom && 'customerId' in forWhom ? forWhom.customerId : undefined;
    if (guest) {
      await requireReach(ctx, ctx.staff, guest, { created: true });
      assertCustomerCanLink(await ctx.db.get(guest));
    }
    const order = await orderForWrite(ctx, args, ctx.staff);
    const branch = await sellingBranch(ctx, ctx.staff, order, args.branchId);
    await assertRoom(ctx, order._id);
    if (order.creditBranchId !== branch._id) await ctx.db.patch(order._id, { creditBranchId: branch._id });
    const line = {
      kind: 'voucher' as const, name: 'Gift voucher', ...(template ? { detail: template.name } : {}),
      unitPrice: amount, catalogUnitPrice: amount, currency: CURRENCY, qty: 1,
    };
    const lineId = await ctx.db.insert('orderLines', {
      orderId: order._id, ...line, createdAt: Date.now(),
      voucherSale: { ...(template ? { templateId: template._id, validityDays: template.validityDays } : {}), ...(guest ? { customerId: guest } : name ? { name } : {}) },
    });
    await refreshOrder(ctx, order._id);
    // Who it is for stays on the row, out of the bill's history.
    await logOrder(ctx, order._id, ctx.staff.email, 'line_added', { after: { ...lineSnapshot(line), lineId } });
    return { orderId: order._id, lineId };
  },
});

/** Puts a voucher on the bill by its code. The bill then pays with it (at most two); nothing is spent until payment. */
export const enterCode = staffMutation({
  capability: 'checkout',
  args: { ...swapOwnerArgs, orderId: v.id('orders'), code: v.string(), branchId: v.optional(v.id('branches')) },
  returns: v.union(v.object({ status: v.literal('entered'), voucherId: v.id('vouchers') }), refused),
  handler: async (ctx, args) => {
    const order = await editableOrder(ctx, args.orderId, ctx.staff, args.swapOwner);
    const no = (refusal: typeof voucherRefusal.type) => ({ status: 'refused' as const, refusal });
    const reason = voucherBlock(await orderLines(ctx, order._id), order.bookingId);
    if (reason) return no({ code: 'VOUCHER_NOT_ALLOWED', reason });
    const branchId = await creditBranchId(ctx, order, args.branchId);
    const found = await voucherForCode(ctx, ctx.staff, args.code, branchId, Date.now(), true);
    if ('refused' in found) return no(found.refused);
    const { voucher, codeId } = found;
    if (order.enteredVouchers?.some(entry => entry.voucherId === voucher._id && entry.codeId === codeId)) return { status: 'entered' as const, voucherId: voucher._id };
    const others = (order.enteredVouchers ?? []).filter(entry => entry.voucherId !== voucher._id);
    if (others.length >= MAX_ENTERED) return no({ code: 'VOUCHER_LIMIT', max: MAX_ENTERED });
    await ctx.db.patch(order._id, {
      enteredVouchers: [...others, { voucherId: voucher._id, codeId }],
      ...(orderSellingBranch(order) ? {} : { creditBranchId: voucher.branchId }),
    });
    await logOrder(ctx, order._id, ctx.staff.email, 'voucher_entered', { after: { voucher: await voucherMask(ctx, voucher) } });
    return { status: 'entered' as const, voucherId: voucher._id };
  },
});

/** Takes a voucher off the bill. Its code has to be entered again to use it. */
export const removeFromOrder = staffMutation({
  capability: 'checkout',
  args: { ...swapOwnerArgs, orderId: v.id('orders'), voucherId: v.id('vouchers') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await editableOrder(ctx, args.orderId, ctx.staff, args.swapOwner);
    const enteredVouchers = (order.enteredVouchers ?? []).filter(entry => entry.voucherId !== args.voucherId);
    if (enteredVouchers.length === (order.enteredVouchers?.length ?? 0)) return null;
    await ctx.db.patch(order._id, { enteredVouchers: enteredVouchers.length ? enteredVouchers : undefined });
    await refreshOrder(ctx, order._id);
    const voucher = await ctx.db.get(args.voucherId);
    await logOrder(ctx, order._id, ctx.staff.email, 'voucher_taken_off', { before: { voucher: voucher ? await voucherMask(ctx, voucher) : '••••' } });
    return null;
  },
});

/** Invite rewards for the bill's guest: only where payment would take them, and only to staff who may open this guest. */
async function billRewards(ctx: QueryCtx, actor: StaffActor, order: Doc<'orders'>, now: number) {
  if (!order.customerId || !orderAllows('pay', order.status)) return [];
  const branchId = await creditBranchId(ctx, order);
  if (!branchId || !coversBranch(actor, branchId) || !await reachReader(ctx, actor).customer(order.customerId)) return [];
  return (await rewardsToSpend(ctx, order.customerId, branchId, now)).slice(0, MAX_ENTERED)
    .map(voucher => ({ voucherId: voucher._id, paid: voucher.paidBalance, goodwill: voucher.goodwillBalance, expiresAt: voucher.effectiveExpiresAt }));
}

/**
 * The vouchers entered on a bill with what they hold now, and why the bill can't take one (`block`). `offered`:
 * whether Checkout shows the button at all: vouchers are on sale, or one was ever given a code.
 */
export const onOrder = staffQuery({
  capability: 'checkout',
  // `seenOn`: the visits offered are today's, so a new day is a new question.
  args: { orderId: v.id('orders'), ...seenOnArg },
  returns: v.union(v.null(), v.object({
    offered: v.boolean(), max: v.number(), block: v.union(v.null(), v.literal('roomStay'), v.literal('sellsVoucherValue')),
    vouchers: v.array(v.object({
      voucherId: v.id('vouchers'), maskedCode: v.string(), paid: v.number(), goodwill: v.number(),
      expiresAt: v.union(v.number(), v.null()), problem: v.union(v.null(), voucherRefusal),
    })),
    /** The bill's own guest's invite rewards that can pay here now, the soonest end first. Offered, never applied by itself. Absent: none. */
    rewards: v.optional(v.array(v.object({ voucherId: v.id('vouchers'), paid: v.number(), goodwill: v.number(), expiresAt: v.union(v.number(), v.null()) }))),
    /** What the bill's guest already holds, for one quiet line under them. Absent: nothing, no guest, or not this person's to see. */
    holds: v.optional(v.object({
      packages: v.array(v.object({ name: v.string(), left: v.number(), visits: v.array(v.object({ appointmentId: v.id('appointments'), time: v.string() })) })),
      vouchers: v.object({ count: v.number(), amount: v.number() }),
    })),
  })),
  handler: async (ctx, { orderId }) => {
    const order = await readOrderProjection(ctx, () => ctx.db.get(orderId));
    if (!order || !canReadCheckoutOrder(ctx.staff, order)) return null;
    const [settings, code, lines] = await Promise.all([
      readCommerceSettings(ctx), readOrderProjection(ctx, () => ctx.db.query('voucherCodes').first()), readOrderProjection(ctx, () => orderLines(ctx, order._id)),
    ]);
    // eslint-disable-next-line convex-queries/no-clock -- voucher expiry: what this bill may use
    const now = Date.now();
    const vouchers = await Promise.all((order.enteredVouchers ?? []).map(async entry => {
      const voucher = await readOrderProjection(ctx, () => ctx.db.get(entry.voucherId));
      if (!voucher) return null;
      const row = await readOrderProjection(ctx, () => ctx.db.get(entry.codeId));
      const maskedCode = row?.mask ?? '••••';
      return {
        voucherId: voucher._id, maskedCode, paid: voucher.paidBalance, goodwill: voucher.goodwillBalance, expiresAt: voucher.effectiveExpiresAt,
        problem: entry.codeId === voucher.activeCodeId ? voucherProblem(voucher, maskedCode, now) : { code: 'VOUCHER_REPLACED' as const, maskedCode },
      };
    }));
    const rewards = await billRewards(ctx, ctx.staff, order, now);
    const holds = orderAllows('pay', order.status) ? await guestHolds(ctx, ctx.staff, order, now) : undefined;
    return {
      offered: settings.saleSwitches.vouchers !== 'off' || code !== null, max: MAX_ENTERED, block: voucherBlock(lines, order.bookingId),
      vouchers: vouchers.filter(row => row !== null),
      ...(rewards.length ? { rewards } : {}),
      ...(holds ? { holds } : {}),
    };
  },
});

/** Finds a voucher by its code, also one that has ended or is paused: "how much is left?" Counts wrong codes like `enterCode`. */
export const find = staffMutation({
  capability: 'checkout',
  args: { code: v.string(), branchId: v.optional(v.id('branches')) },
  returns: v.union(v.object({ status: v.literal('found'), voucherId: v.id('vouchers') }), refused),
  handler: async (ctx, { code, branchId }) => {
    const found = await voucherForCode(ctx, ctx.staff, code, await creditBranchId(ctx, {}, branchId), Date.now(), false);
    return 'refused' in found ? { status: 'refused' as const, refusal: found.refused } : { status: 'found' as const, voucherId: found.voucher._id };
  },
});

const EDITS = ['rename', 'extend', 'pause', 'resume', 'addGoodwill', 'removeGoodwill', 'reissue', 'disable', 'shorten'] as const;
const route = v.union(v.literal('direct'), v.literal('approval'));

/** The voucher page's list of what was sold (pos/private/soldList). */
export const sold = staffQuery({
  capability: 'operations',
  args: { date: v.optional(v.string()), amount: v.optional(v.number()), name: v.optional(v.string()), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts, ...search }) => {
    // eslint-disable-next-line convex-queries/no-clock -- expiry: what a sold one can still pay
    const now = Date.now();
    return soldPage(ctx, ctx.staff, search, paginationOpts, now);
  },
});

/** The full code may be shown again: to a manager any day, to a cashier on the day the code was made. */
const canOpenSlip = (actor: StaffActor, code: Doc<'voucherCodes'>, now: number) =>
  actor.role !== 'cashier' || resortTodayIso(code._creationTime) === resortTodayIso(now);

/** One sold voucher for its sheet: what is left, until when, whose it is, and what this person may do. Never the code. */
export const detail = staffQuery({
  capability: 'checkout',
  args: { voucherId: v.id('vouchers') },
  returns: v.union(v.null(), v.object({
    voucherId: v.id('vouchers'), revision: v.number(), maskedCode: v.string(), branchName: v.string(),
    state: v.union(v.literal('active'), v.literal('paused'), v.literal('expired'), v.literal('disabled'), v.literal('usedUp'), v.literal('held')),
    faceValue: v.number(), paid: v.number(), goodwill: v.number(), soldAt: v.number(), expiresAt: v.union(v.number(), v.null()), pausedAt: v.union(v.null(), v.number()),
    name: v.union(v.string(), v.null()), guest: v.union(v.null(), v.object({ customerId: v.id('customers'), name: v.string() })),
    /** What bringing it back would add as goodwill; 0 unless it ended. */
    lost: v.number(), slip: v.boolean(),
    /** It has a slip, which only a manager may open now. */
    slipNeedsManager: v.optional(v.literal(true)),
    edits: v.array(v.object({ kind: v.union(...EDITS.map(kind => v.literal(kind))), route })),
  })),
  handler: async (ctx, { voucherId }) => {
    const voucher = await readOrderProjection(ctx, () => ctx.db.get(voucherId));
    if (!voucher || isCredit(voucher) || !voucher.activeCodeId || !coversBranch(ctx.staff, voucher.branchId)) return null;
    const [code, branch] = await Promise.all([
      readOrderProjection(ctx, () => ctx.db.get(voucher.activeCodeId!)), readOrderProjection(ctx, () => ctx.db.get(voucher.branchId)),
    ]);
    const { customer, name } = await voucherReceiver(ctx, voucher);
    const guest = customer && await reachReader(ctx, ctx.staff).customer(customer._id) ? { customerId: customer._id, name: customer.name } : null;
    // eslint-disable-next-line convex-queries/no-clock -- voucher expiry: what is still worth something
    const now = Date.now();
    const ended = voucherEnded(voucher, now);
    const lost = ended ? await lostValue(ctx, voucher) : { paid: 0, goodwill: 0 };
    const stopped = voucher.status === 'disabled' || voucher.status === 'revoked';
    const live = !ended && !stopped;
    const fits: Record<(typeof EDITS)[number], boolean> = {
      rename: true, extend: voucher.effectiveExpiresAt !== null && (live || ((ended || stoppedPastEnd(voucher, now)) && ctx.staff.capabilities.approve)),
      pause: live && !voucher.pause, resume: live && !!voucher.pause, addGoodwill: live, removeGoodwill: live && voucher.goodwillBalance > 0,
      reissue: live || voucher.status === 'disabled', disable: live, shorten: live,
    };
    const edits = voucher.pendingReturnId ? [] : (await Promise.all(EDITS.filter(kind => fits[kind]).map(async kind => {
      const how = await adjustmentRoute(ctx, ctx.staff, { target: { targetType: 'voucher', targetId: voucher._id }, kind });
      return how ? { kind, route: how } : null;
    }))).filter(edit => edit !== null);
    const state = ended ? 'expired' as const : stopped ? 'disabled' as const : voucher.pendingReturnId ? 'held' as const : voucher.pause ? 'paused' as const
      : voucher.paidBalance + voucher.goodwillBalance > 0 ? 'active' as const : 'usedUp' as const;
    const hasSlip = live && voucher.paidBalance + voucher.goodwillBalance > 0 && !!code;
    return {
      voucherId: voucher._id, revision: voucher.revision, maskedCode: await voucherMask(ctx, voucher), branchName: branch?.name ?? '', state,
      faceValue: voucher.faceValue, paid: voucher.paidBalance, goodwill: voucher.goodwillBalance, soldAt: voucher._creationTime, expiresAt: voucher.effectiveExpiresAt, pausedAt: voucher.pause?.startedAt ?? null,
      name, guest,
      lost: lost.paid + lost.goodwill,
      slip: hasSlip && canOpenSlip(ctx.staff, code, now), ...(hasSlip && !canOpenSlip(ctx.staff, code, now) ? { slipNeedsManager: true as const } : {}), edits,
    };
  },
});

/** The gift slip, the only place with the full code. Opening it is written in the bill's history, with who opened it. */
export const openSlip = staffMutation({
  capability: 'checkout',
  args: { voucherId: v.id('vouchers') },
  returns: v.object({ businessName: v.string(), code: v.string(), amount: v.number(), expiresAt: v.union(v.number(), v.null()), name: v.union(v.string(), v.null()), branchName: v.string() }),
  handler: async (ctx, { voucherId }) => {
    const voucher = await giftVoucher(ctx, ctx.staff, voucherId);
    const code = await ctx.db.get(voucher.activeCodeId!);
    if (!code || voucher.status !== 'active' || voucherEnded(voucher, Date.now())) refuse('SLIP_CLOSED', 'This voucher is no longer in use.');
    if (!(voucher.paidBalance + voucher.goodwillBalance)) refuse('SLIP_CLOSED', 'Nothing is left on this voucher.');
    if (!canOpenSlip(ctx.staff, code, Date.now())) refuse('NEEDS_MANAGER', 'Ask a manager to open the slip again.');
    const { source } = voucher;
    if ('orderId' in source) await logOrder(ctx, source.orderId, ctx.staff.email, 'voucher_slip', { after: { voucher: code.mask } });
    return {
      businessName: (await getEffectiveSettings(ctx)).businessName,
      code: code.code, amount: voucher.paidBalance + voucher.goodwillBalance, expiresAt: voucher.effectiveExpiresAt,
      name: (await voucherReceiver(ctx, voucher)).name, branchName: (await ctx.db.get(voucher.branchId))?.name ?? '',
    };
  },
});

/** Vouchers one month's figure adds up; past it the figure says "more". */
const MONTH_ROWS = 300;
const month = v.object({ paid: v.number(), count: v.number(), more: v.boolean() });

/**
 * "Expired, unused": the paid value vouchers lost at their last day, in the month of that day, for this month and the
 * last. It adds up the ledger's `expire` entries, and the vouchers that have ended and wait for the nightly job. What
 * happens to a voucher later changes nothing here: one brought back returns as goodwill, and the money stays counted
 * once. No VAT is written for it (docs/commerce/vouchers.md).
 */
export const expiredUnused = staffQuery({
  capability: 'operations',
  args: {},
  returns: v.object({ thisMonth: month, lastMonth: month }),
  handler: async ctx => {
    // eslint-disable-next-line convex-queries/no-clock -- report for this month and last, as of when it was opened
    const now = Date.now(), today = resortTodayIso(now);
    const first = `${today.slice(0, 7)}-01`, before = `${addDays(first, -1).slice(0, 7)}-01`;
    // Archived branches too: closing one takes nothing out of a month.
    const branchIds = ctx.staff.companyScope ? (await listBranches(ctx)).map(branch => branch._id) : ctx.staff.branchIds;
    // A voucher ends at 00:00 after its last day, so the month's own first midnight belongs to the month before.
    const endedIn = async (from: number, through: number) => {
      const written = (await Promise.all(branchIds.map(branchId => ctx.db.query('voucherEntries')
        .withIndex('by_lostPaid', q => q.eq('lostPaid.branchId', branchId).gt('lostPaid.endedAt', from).lte('lostPaid.endedAt', through)).take(MONTH_ROWS + 1)))).flat();
      const lost = written.map(entry => ({ voucherId: entry.voucherId, paid: entry.before.paid - entry.after.paid }));
      for await (const voucher of ctx.db.query('vouchers')
        .withIndex('by_status_and_effectiveExpiresAt', q => q.eq('status', 'active').gt('effectiveExpiresAt', from).lte('effectiveExpiresAt', through))) {
        if (lost.length > MONTH_ROWS) break;
        if (!coversBranch(ctx.staff, voucher.branchId) || !voucherEnded(voucher, now)) continue;
        const { paid } = await lostValue(ctx, voucher);
        if (paid > 0) lost.push({ voucherId: voucher._id, paid });
      }
      const counted = lost.slice(0, MONTH_ROWS);
      return { paid: counted.reduce((sum, row) => sum + row.paid, 0), count: new Set(counted.map(row => row.voucherId)).size, more: lost.length > MONTH_ROWS };
    };
    return { thisMonth: await endedIn(resortMidnight(first), now), lastMonth: await endedIn(resortMidnight(before), resortMidnight(first)) };
  },
});

const owedPart = { owed: v.number(), sold: v.number(), used: v.number(), givenBack: v.number() };

/**
 * "Still owed": what guests paid for and haven't used, with this month's sold and used (pos/private/stillOwed). `day` is
 * the resort day on the page: a last day ends at midnight, so the next day is a new question. Null for who may not see
 * amounts, or only those of today's guests: the sum is about everyone.
 */
export const owed = staffQuery({
  capability: 'operations',
  args: { day: v.string() },
  returns: v.union(v.null(), v.object({
    vouchers: v.object(owedPart), sessions: v.object({ ...owedPart, count: v.number() }), credit: v.object(owedPart),
    /** Given by the resort, never counted above. */
    goodwill: v.object({ amount: v.number(), sessions: v.number() }),
    /** Paid value that packages keep after their last day. */
    kept: v.number(),
    /** More than one answer reads: the amounts are "at least". */
    more: v.boolean(),
  })),
  handler: async (ctx, { day }) => {
    if (!isIsoDate(day)) throw new ConvexError('Choose a day.');
    if (!staffCustomerLens(ctx.staff).quickBalances || onlyToday(ctx.staff)) return null;
    return stillOwed(ctx, ctx.staff, day);
  },
});

const EXPIRY_BATCH = 50;

/**
 * Nightly: ends the vouchers whose last day has passed. A paused one waits, and so does one an open return holds;
 * prepaid credit has no end. Checkout already refuses an ended voucher, so a late run changes no money.
 */
export const expireVouchers = internalMutation({
  args: { cursor: v.optional(v.string()), through: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const through = args.through ?? now;
    const budget = readBudget(ctx);
    budget.range();
    const { page, isDone, continueCursor } = await ctx.db.query('vouchers')
      .withIndex('by_status_and_effectiveExpiresAt', q => q.eq('status', 'active').gt('effectiveExpiresAt', 0).lte('effectiveExpiresAt', through))
      .paginate({ numItems: EXPIRY_BATCH, cursor: args.cursor ?? null });
    const orders = new Set<Id<'orders'>>();
    for (const voucher of page) {
      budget.document(voucher);
      if (voucher.pause || voucher.pendingReturnId) continue;
      reserveWrites(ctx, 2);
      await writeVoucherExpiry(ctx, voucher, now);
      if ('orderId' in voucher.source) orders.add(voucher.source.orderId);
    }
    budget.assert();
    await bumpOrderCommerceRevision(ctx, orders);
    if (!isDone) await ctx.scheduler.runAfter(0, internal.pos.vouchers.expireVouchers, { cursor: continueCursor, through });
    return null;
  },
});
