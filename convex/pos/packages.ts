import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { canAccessResortDesk, requireListed, staffMutation, staffQuery } from '../auth/model';
import { adjustmentRoute, packagePart, packageReader, partGone, readCommerceSettings } from '../commerce/model';
import { appointmentRevision } from '../shared/appointmentWindow';
import { COMMERCE_LIMITS, PACKAGE_SALE, packageContentVariant, packageSwitch, stayRowsBlock, voucherBlock } from '../shared/commerce';
import { orderSellingBranch } from '../shared/branchTypes';
import { seenOnArg } from '../shared/customerToday';
import { refuse } from '../shared/refuse';
import { linkAppointmentCustomer } from '../services/model';
import { afterRelink, relinkState } from '../visits/model';
import { canReadCheckoutOrder } from './private/checkoutAccess';
import { coversBranch, creditBranchId } from './private/creditSpend';
import { keptProfile, samePerson } from './private/customerIds';
import { reachedProfile, reachReader, requireReach, requireVisitReach } from './private/customerScope';
import { sellingBranch } from './private/deskBranch';
import { GRANT_EDITS, grantEditFits, soldTogether } from './private/grantEdits';
import { isOpenOrder } from './private/orderLinks';
import { orderLines } from './private/orderLines';
import { readOrderProjection } from './private/orderLifecycle';
import { assertRoom, CURRENCY, editableLine, lineSnapshot, logOrder, orderForWrite, refreshOrder, swapOwnerArgs } from './private/orderModel';
import { assertRetailQuantity } from './private/retailStock';
import { coversVisit, grantEnded, grantRefund, packageName, packagesFor, sessionProblem, sessionRefusal, sessionsLeft, usedOnBill, type SessionRefusal } from './private/sessionDesk';
import { assertNoPendingApprovals } from './private/staffApprovalState';
import { readOrderStockDemand } from './private/stockDemand';
import { chosenVariant } from './validators';

/**
 * Packages at the desk: sell one, use a session on a visit's bill, and one sold package's sheet (rules:
 * docs/commerce/packages.md). Paying is the ordinary payment (startPaymentAttempt), also for a bill a session
 * brings to nothing; changes to a sold package are the shared edit command (pos/commands/adjust).
 */

/**
 * The packages on sale, the cheapest first, with the products a guest may choose. The screen hides what this person can't
 * sell. A package whose sessions nobody can book, or whose product is gone, isn't offered; one that lost only some of a
 * part's services is offered for the others.
 */
export const forSale = staffQuery({
  capability: 'checkout',
  args: {},
  returns: v.array(v.object({
    packageId: v.id('packages'), versionId: v.id('packageVersions'), name: v.string(), price: v.number(), days: v.number(),
    switch: v.union(v.literal('sessionPackages'), v.literal('mixedPackages')), parts: v.array(packagePart),
  })),
  handler: async ctx => {
    const rows = await ctx.db.query('packages').withIndex('by_status_and_sort', q => q.eq('status', 'active')).take(PACKAGE_SALE.onSale);
    const read = packageReader(ctx);
    return (await Promise.all(rows.map(async row => {
      const version = row.currentVersionId ? await ctx.db.get(row.currentVersionId) : null;
      const parts = version && await read.parts(version.contents);
      return version && parts && !parts.some(partGone) ? {
        packageId: row._id, versionId: version._id, name: version.name, price: version.price, days: version.validityDays, switch: packageSwitch(version.contents),
        parts: parts.map(part => part.kind === 'session' ? { ...part, services: part.services.filter((_, index) => !part.gone.includes(part.serviceIds[index])) } : part),
      } : null;
    }))).filter(row => row !== null);
  },
});

/** The products the guest chose, one for each part that needs a choice, each still for sale. */
async function chosen(ctx: MutationCtx, contents: Doc<'packageVersions'>['contents'], choices: readonly { contentKey: string; variantId: Id<'productVariants'> }[]) {
  const open = contents.filter(content => content.kind === 'chooseProduct');
  if (choices.length !== open.length) refuse('PACKAGE_CHOICE', 'Choose a product for each choice in the package.');
  return await Promise.all(open.map(async content => {
    const choice = choices.find(row => row.contentKey === content.contentKey);
    const variant = choice && await ctx.db.get(choice.variantId);
    if (variant?.status !== 'active' || variant.productId !== content.productId) refuse('PACKAGE_CHOICE', 'Choose a product for each choice in the package.');
    return { contentKey: content.contentKey, variantId: variant._id };
  }));
}

/**
 * Adds a package to a bill for the bill's guest, who owns its sessions once it is paid. The bill names the exact
 * version the screen showed: a package changed since is reviewed again. The row pins the branch the sessions are used at.
 */
export const addToOrder = staffMutation({
  capability: 'checkout',
  args: {
    ...swapOwnerArgs, orderId: v.optional(v.id('orders')), customerId: v.optional(v.id('customers')), branchId: v.optional(v.id('branches')),
    packageId: v.id('packages'), versionId: v.id('packageVersions'), choices: v.array(chosenVariant),
  },
  returns: v.object({ orderId: v.id('orders'), lineId: v.id('orderLines') }),
  handler: async (ctx, { packageId, versionId, choices, ...args }) => {
    const [settings, product, version] = await Promise.all([readCommerceSettings(ctx), ctx.db.get(packageId), ctx.db.get(versionId)]);
    if (product?.status !== 'active' || version?.packageId !== packageId) refuse('ITEM_ARCHIVED', 'This package is no longer on sale.', { name: product?.name ?? 'Package' });
    const kind = packageSwitch(version.contents), flag = settings.saleSwitches[kind];
    if (flag === 'off') refuse('SALE_SWITCH_OFF', 'Packages are switched off.', { kind });
    if (flag === 'managers' && ctx.staff.role === 'cashier') refuse('SALE_SWITCH_MANAGERS_ONLY', 'Only managers sell packages now.', { kind });
    if (product.currentVersionId !== version._id) refuse('PRICE_CHANGED', 'This package changed. Look at it again before you add it.');
    if ((await packageReader(ctx).parts(version.contents)).some(partGone)) refuse('ITEM_ARCHIVED', "Something in this package is no longer offered, so it can't be sold.", { name: version.name });
    const order = await orderForWrite(ctx, args, ctx.staff);
    if (!order.customerId) refuse('PACKAGE_NEEDS_GUEST', 'Add the guest to the bill first. The sessions will be theirs.');
    const lines = await orderLines(ctx, order._id);
    if (voucherBlock(lines, order.bookingId) === 'roomStay') refuse('PACKAGE_NOT_ALLOWED', "A stay's bill can't take a package. Sell it on its own bill.");
    if (lines.filter(line => line.kind === 'package').length >= COMMERCE_LIMITS.sale.packageRows) refuse('OVER_CAP', 'This bill has too many packages.', { cap: 'orderRows', max: COMMERCE_LIMITS.sale.packageRows });
    const branch = await sellingBranch(ctx, ctx.staff, order, args.branchId);
    if (args.orderId && !orderSellingBranch(order)) await assertNoPendingApprovals(ctx, order._id, 'choosing a selling branch');
    const packageChoices = await chosen(ctx, version.contents, choices);
    // What the package takes from stock, on top of what the bill already takes, as payment will count it.
    const units = new Map<Id<'productVariants'>, number>();
    for (const content of version.contents) {
      const variantId = packageContentVariant({ packageChoices }, content);
      if (variantId && 'units' in content) units.set(variantId, (units.get(variantId) ?? 0) + content.units);
    }
    if (units.size) {
      const demand = await readOrderStockDemand(ctx, order, lines);
      for (const [variantId, count] of units) await assertRetailQuantity(ctx, { branchId: branch._id, orderId: order._id, variantId, demand: count + (demand.get(variantId) ?? 0) });
    }
    await assertRoom(ctx, order._id);
    const line = { kind: 'package' as const, name: version.name, unitPrice: version.price, catalogUnitPrice: version.price, currency: CURRENCY, qty: 1 };
    const lineId = await ctx.db.insert('orderLines', {
      orderId: order._id, ...line, createdAt: Date.now(), packageVersionId: version._id, ...(packageChoices.length ? { packageChoices } : {}),
    });
    if (!order.stockBranchId) await ctx.db.patch(order._id, { stockBranchId: branch._id });
    await refreshOrder(ctx, order._id);
    await logOrder(ctx, order._id, ctx.staff.email, 'line_added', { after: { ...lineSnapshot(line), lineId } });
    return { orderId: order._id, lineId };
  },
});

const session = v.object({
  grantId: v.id('sessionGrants'), packageName: v.string(), left: v.number(), expiresAt: v.number(), problem: v.union(v.null(), sessionRefusal),
});

/**
 * The visits on a bill a package can pay for: the session in use, or the guest's packages that cover the visit, also one
 * that can't be used now and why. `confirm`: the visit names no guest yet, so staff say it is the bill's guest. A package
 * of a guest this person may not open is not mentioned.
 */
export const sessionsFor = staffQuery({
  capability: 'checkout',
  args: { orderId: v.id('orders'), branchId: v.optional(v.id('branches')), ...seenOnArg },
  returns: v.union(v.null(), v.object({
    block: v.union(v.null(), v.literal('roomStay')),
    visits: v.array(v.object({
      lineId: v.id('orderLines'), guest: v.string(), confirm: v.boolean(), using: v.union(v.null(), session), options: v.array(session),
    })),
  })),
  handler: async (ctx, { orderId, branchId: preferred }) => {
    const order = await readOrderProjection(ctx, () => ctx.db.get(orderId));
    if (!order || !isOpenOrder(order) || !canReadCheckoutOrder(ctx.staff, order)) return null;
    const lines = await readOrderProjection(ctx, () => orderLines(ctx, order._id));
    const visits = lines.filter(line => line.appointmentId);
    if (!visits.length) return { block: null, visits: [] };
    // eslint-disable-next-line convex-queries/no-clock -- package expiry: which sessions this bill may use
    const now = Date.now(), reach = reachReader(ctx, ctx.staff), branchId = await creditBranchId(ctx, order, preferred);
    const view = async (grant: Doc<'sessionGrants'>, lineId: Id<'orderLines'>) => {
      const name = await packageName(ctx, grant), left = sessionsLeft(grant) - usedOnBill(lines, grant._id, lineId);
      return { grantId: grant._id, packageName: name, left, expiresAt: grant.expiresAt, problem: await sessionProblem(ctx, grant, name, branchId, left, now) };
    };
    const rows = await Promise.all(visits.map(async line => {
      const visit = await readOrderProjection(ctx, () => ctx.db.get(line.appointmentId!));
      const guestId = visit?.attendeeId ?? order.customerId;
      const guest = guestId ? await reachedProfile(ctx, reach, guestId) : null;
      const { coverage } = line;
      if (coverage) {
        const grant = await readOrderProjection(ctx, () => ctx.db.get(coverage.grantId));
        const using = grant && await view(grant, line._id);
        // The visit was given to someone else since (its bill was discarded and brought back).
        const changed = using && visit?.attendeeId !== coverage.attendeeId ? { ...using, problem: { code: 'SESSION_UNAVAILABLE' as const } } : using;
        return { lineId: line._id, guest: guest?.name ?? '', confirm: false, using: changed, options: [] };
      }
      if (!visit || !guest || visit.coverage) return null;
      const options = await Promise.all((await packagesFor(ctx, guest._id, visit, now)).map(grant => view(grant, line._id)));
      return options.length ? { lineId: line._id, guest: guest.name, confirm: !visit.attendeeId, using: null, options } : null;
    }));
    return { block: stayRowsBlock(lines) ? 'roomStay' as const : null, visits: rows.filter(row => row !== null) };
  },
});

const SAID: Record<SessionRefusal['code'], string> = {
  SESSION_UNAVAILABLE: 'This session can no longer be used.', RETURN_IN_PROGRESS: 'Finish the open return on this package first.',
  SESSION_EXPIRED: 'This package has expired. A manager can extend it.', SESSION_PAUSED: 'This package is paused. Resume it first.',
  NO_SESSIONS_LEFT: 'This package has no sessions left.', SESSION_WRONG_BRANCH: 'This package is used at the branch that sold it.',
};

/** A visit row staff may still change, with its visit. */
async function visitRow(ctx: MutationCtx & { staff: Parameters<typeof editableLine>[2] }, args: { lineId: Id<'orderLines'>; swapOwner?: Parameters<typeof editableLine>[3] }) {
  const { line, order } = await editableLine(ctx, args.lineId, ctx.staff, args.swapOwner);
  const visit = line.appointmentId ? await ctx.db.get(line.appointmentId) : null;
  if (!visit) refuse('SESSION_UNAVAILABLE', 'A session pays for a booked visit. Book it first.');
  return { line, order, visit };
}

/**
 * Pays one visit on the bill with a session of the guest's package: the row costs nothing. Nothing is taken from the
 * package until the bill is closed, where the same checks run again. A visit without a guest is linked to the package's
 * owner once staff confirm it is them; a visit of someone else is refused.
 */
export const useSession = staffMutation({
  capability: 'checkout',
  args: { ...swapOwnerArgs, lineId: v.id('orderLines'), grantId: v.id('sessionGrants'), confirmGuest: v.optional(v.boolean()), branchId: v.optional(v.id('branches')) },
  returns: v.null(),
  handler: async (ctx, { grantId, confirmGuest, branchId: preferred, ...args }) => {
    const { line, order, visit } = await visitRow(ctx, args);
    if (line.coverage?.grantId === grantId) return null;
    const lines = await orderLines(ctx, order._id);
    if (stayRowsBlock(lines)) refuse('PACKAGE_NOT_ALLOWED', "Pay the stay on its own bill. A stay's bill can't take a session.");
    const grant = await ctx.db.get(grantId);
    if (!grant) refuse('SESSION_UNAVAILABLE', SAID.SESSION_UNAVAILABLE);
    await requireReach(ctx, ctx.staff, grant.ownerId);
    const owner = await keptProfile(ctx, grant.ownerId);
    if (!owner || !coversVisit(grant, visit) || visit.coverage) refuse('SESSION_UNAVAILABLE', 'This package is not for this treatment.');
    if (visit.attendeeId && !await samePerson(ctx, visit.attendeeId, owner._id)) refuse('ATTENDEE_MISMATCH', 'This package belongs to another guest.', { ownerName: owner.name });
    // Without its branch in reach there is no desk to use it at.
    const deskId = coversBranch(ctx.staff, grant.branchId) ? await creditBranchId(ctx, order, preferred) : undefined;
    const problem = await sessionProblem(ctx, grant, await packageName(ctx, grant), deskId, sessionsLeft(grant) - usedOnBill(lines, grantId, line._id), Date.now());
    if (problem) refuse(problem.code, SAID[problem.code], problem);
    if (!visit.attendeeId) {
      if (!confirmGuest) refuse('SESSION_CONFIRM_GUEST', 'Confirm who this visit is for.', { ownerName: owner.name });
      // The same rights and steps as linking the guest from the visit itself (setAppointmentAttendee).
      if (!await canAccessResortDesk(ctx, 'bookings')) refuse('not_authorized', 'Not authorized');
      requireListed(ctx.staff, 'book');
      await requireVisitReach(ctx, ctx.staff, visit);
      const before = await relinkState(ctx, visit);
      await linkAppointmentCustomer(ctx, { appointmentId: visit._id, expectedRevision: appointmentRevision(visit), customerId: owner._id, reason: 'Confirmed at Checkout to use a package session' }, ctx.staff.email);
      await afterRelink(ctx, visit._id, before, ctx.staff.email);
    }
    // One price for the row: what the visit costs is kept with the session, everything that changed it goes.
    await ctx.db.patch(line._id, {
      coverage: { grantId, attendeeId: visit.attendeeId ?? owner._id, priceBefore: visit.price }, unitPrice: 0, catalogUnitPrice: 0,
      discount: undefined, priceOverride: undefined, couponDiscount: undefined, memberDiscount: undefined,
    });
    if (!orderSellingBranch(order)) await ctx.db.patch(order._id, { creditBranchId: grant.branchId });
    await refreshOrder(ctx, order._id);
    await logOrder(ctx, order._id, ctx.staff.email, 'session_added', { after: { lineId: line._id, package: await packageName(ctx, grant), unitPrice: 0 }, before: { unitPrice: line.unitPrice } });
    return null;
  },
});

/** Takes the session off the row: the visit costs its own price again. */
export const undoSession = staffMutation({
  capability: 'checkout',
  args: { ...swapOwnerArgs, lineId: v.id('orderLines') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { line, order, visit } = await visitRow(ctx, args);
    if (!line.coverage) return null;
    await ctx.db.patch(line._id, { coverage: undefined, unitPrice: visit.price, catalogUnitPrice: visit.price });
    await refreshOrder(ctx, order._id);
    await logOrder(ctx, order._id, ctx.staff.email, 'session_removed', { before: { lineId: line._id, unitPrice: 0 }, after: { unitPrice: visit.price } });
    return null;
  },
});

const route = v.union(v.literal('direct'), v.literal('approval'));

const refundNow = v.union(v.null(), v.object({ sessions: v.number(), amount: v.number() }));

/** One sold package for its sheet: whose it is, what is left, until when, and what this person may do. */
export const detail = staffQuery({
  capability: 'checkout',
  args: { grantId: v.id('sessionGrants'), ...seenOnArg },
  returns: v.union(v.null(), v.object({
    grantId: v.id('sessionGrants'), revision: v.number(), name: v.string(), branchName: v.string(),
    services: v.array(v.object({ serviceId: v.id('services'), name: v.string() })), durationMins: v.union(v.null(), v.array(v.number())),
    guest: v.union(v.null(), v.object({ customerId: v.id('customers'), name: v.string() })),
    state: v.union(v.literal('active'), v.literal('paused'), v.literal('expired'), v.literal('usedUp'), v.literal('held')),
    total: v.number(), paid: v.number(), goodwill: v.number(), used: v.number(), returned: v.number(),
    soldAt: v.number(), expiresAt: v.number(), pausedAt: v.union(v.null(), v.number()), passedOnAt: v.union(v.null(), v.number()),
    /** The money of unused paid sessions after the last day: kept and still refundable, or lost. */
    keepsValue: v.boolean(),
    /** The paid sessions a return gives money for now, and how much. Null while a return is open, and for who can't open the receipt. */
    refund: refundNow,
    /** Passing on moves these too: the other unused sessions of the same sold package. */
    together: v.array(v.object({ services: v.array(v.string()), left: v.number(), paid: v.number(), goodwill: v.number(), refund: refundNow })),
    /** A gift voucher sold in the package still has value: it stays with whoever holds its code. */
    voucherInside: v.boolean(),
    edits: v.array(v.object({ kind: v.union(...GRANT_EDITS.map(kind => v.literal(kind))), route })),
  })),
  handler: async (ctx, { grantId }) => {
    const grant = await readOrderProjection(ctx, () => ctx.db.get(grantId));
    const reach = reachReader(ctx, ctx.staff);
    if (!grant || !coversBranch(ctx.staff, grant.branchId) || !await reach.customer(grant.ownerId)) return null;
    // eslint-disable-next-line convex-queries/no-clock -- package expiry: whether its sessions can still be used
    const now = Date.now(), read = packageReader(ctx);
    const names = async (ids: readonly Id<'services'>[]) => await Promise.all(ids.map(async serviceId => ({ serviceId, name: (await read.service(serviceId))?.name ?? 'Service' })));
    const [name, branch, owner, services, sold, order] = await Promise.all([
      packageName(ctx, grant), readOrderProjection(ctx, () => ctx.db.get(grant.branchId)), reachedProfile(ctx, reach, grant.ownerId),
      names(grant.issuedTerms.serviceIds), soldTogether(ctx, grant), readOrderProjection(ctx, () => ctx.db.get(grant.orderId)),
    ]);
    const paidAt = canReadCheckoutOrder(ctx.staff, order) ? order?.paidAt : undefined;
    const refund = (row: typeof grant) => paidAt === undefined || row.pendingReturnId ? null : grantRefund(row, paidAt, now);
    const ended = grantEnded(grant, now), left = sessionsLeft(grant);
    const others = sold.grants.filter(row => row._id !== grant._id && sessionsLeft(row) > 0);
    const edits = grant.pendingReturnId ? [] : (await Promise.all(GRANT_EDITS.filter(kind => grantEditFits(kind, grant, ctx.staff, now)).map(async kind => {
      const how = await adjustmentRoute(ctx, ctx.staff, { target: { targetType: 'grant', targetId: grant._id }, kind });
      return how ? { kind, route: how } : null;
    }))).filter(edit => edit !== null);
    return {
      grantId: grant._id, revision: grant.revision, name, branchName: branch?.name ?? '', services, durationMins: grant.issuedTerms.durationMins ?? null,
      guest: owner && { customerId: owner._id, name: owner.name },
      state: ended ? 'expired' as const : grant.pendingReturnId ? 'held' as const : grant.pause ? 'paused' as const : left > 0 ? 'active' as const : 'usedUp' as const,
      total: grant.total, paid: grant.paidUnits, goodwill: grant.goodwillUnits, used: grant.used, returned: grant.returnedUnits,
      soldAt: grant._creationTime, expiresAt: grant.expiresAt, pausedAt: grant.pause?.startedAt ?? null, passedOnAt: grant.passedOnAt ?? null, keepsValue: grant.terms.preserveExpiredPackageValue, refund: refund(grant),
      together: await Promise.all(others.map(async row => ({ services: (await names(row.issuedTerms.serviceIds)).map(service => service.name), left: sessionsLeft(row), paid: row.paidUnits, goodwill: row.goodwillUnits, refund: refund(row) }))),
      voucherInside: sold.voucherLeft, edits,
    };
  },
});
