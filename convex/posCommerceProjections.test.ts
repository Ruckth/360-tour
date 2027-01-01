// @vitest-environment edge-runtime
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import { resolveCommerceSettings } from './commerce/model';
import { ReadBudget } from './lib/readBudget';
import schema from './schema';
import { benefitExpiresAt, DEFAULT_COMMERCE_SETTINGS, freezePackageVatBases, freezeRowVatBase, incrementalShare, splitPackagePrice } from './shared/commerce';
import { sha256 } from './shared/displayTokens';
import { orderTotals } from './shared/orderMath';
import { insertFixture } from './testing/completeFixture.test-support';

const modules = import.meta.glob('./**/*.ts');
const now = Date.parse('2026-11-19T03:00:00Z');
const businessDate = '2026-11-19';
const { revision, saleSwitches, ...terms } = resolveCommerceSettings(null);
const rawCode = 'GOLD-X17L-V54Z';
const codeMask = '•••• V54Z';

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const display = async (orderId: Id<'orders'>) => {
    const token = 'paired-test-device-with-a-long-token-0001';
    const tokenHash = await sha256(token);
    await t.run(async ctx => {
      const leaseId = 'display-lease';
      const tillId = await ctx.db.insert('tills', { key: 'default', orderId, leaseId });
      await ctx.db.insert('displayDriverLeases', { tillId, leaseId, expiresAt: now + 60_000 });
      await ctx.db.insert('displays', { tillId, name: 'Till screen', status: 'active', tokenHash, createdAt: now });
    });
    return () => t.query(api.pos.displays.current, { token });
  };
  return { t, owner, view, display };
}

function order(ctx: MutationCtx, total: number, fields: Partial<Doc<'orders'>> = {}) {
  return ctx.db.insert('orders', {
    orderNumber: 1, receiptNumber: 100, currency: 'THB', status: 'paid', itemCount: 1, hasItems: true,
    total, due: 0, revision: 1, paidAt: now, createdBy: 'owner', createdAt: now, updatedAt: now, ...fields,
  });
}

function line(ctx: MutationCtx, orderId: Id<'orders'>, kind: Doc<'orderLines'>['kind'], price: number, fields: Partial<Doc<'orderLines'>> = {}) {
  return ctx.db.insert('orderLines', {
    orderId, kind, name: kind, currency: 'THB', qty: 1, unitPrice: price, catalogUnitPrice: price, createdAt: now, ...fields,
  });
}

function allocation(paidShare: number, vatBase: number, returnedAmount = 0) {
  return { paidShare, vatBase, returnedAmount, returnedUnits: returnedAmount ? 1 : 0, tenderCells: [{ kind: 'external' as const, amount: paidShare }] };
}

function snapshot(label: string, paidShare: number, vatBase: number): NonNullable<Doc<'orderLines'>['saleSnapshot']> {
  return {
    label, settingsRevision: revision, terms, ...allocation(paidShare, vatBase),
    chosenVariants: [], contents: [], goodwillDiscounts: [],
  };
}

async function retail(ctx: MutationCtx) {
  const categoryId = await ctx.db.insert('productCategories', { name: 'Gifts', sort: 0 });
  const productId = await ctx.db.insert('products', {
    categoryId, name: 'Robe', status: 'active', vatProfile: 'standard', options: [], minPrice: 129000, maxPrice: 129000, variantCount: 1, sort: 0, revision: 0,
  });
  const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'Robe · Gold', price: 129000, status: 'active', revision: 0 });
  const branchId = await seedTestBranch(ctx);
  return { branchId, productId, variantId };
}

async function issueVoucher(ctx: MutationCtx, source: Doc<'vouchers'>['source'], branchId: Id<'branches'>) {
  const issuedExpiresAt = benefitExpiresAt(now, 'voucher', DEFAULT_COMMERCE_SETTINGS)!;
  const voucherId = await ctx.db.insert('vouchers', {
    faceValue: 50000, paidBalance: 50000, goodwillBalance: 0, issuedExpiresAt, effectiveExpiresAt: issuedExpiresAt,
    status: 'active', branchId, source, revision: 0, settingsRevision: revision, terms,
  });
  const codeId = await ctx.db.insert('voucherCodes', { voucherId, code: rawCode, mask: codeMask, status: 'active' });
  await ctx.db.patch(voucherId, { activeCodeId: codeId });
  return { voucherId, issuedExpiresAt };
}

it('preserves pre-commerce receipt and display VAT with absent or unrecognized VAT versions', async () => {
  const { t, view, display } = await setup();
  const orderId = await t.run(async ctx => {
    const orderId = await order(ctx, 60000);
    await line(ctx, orderId, 'service', 60000, { priceOverride: { price: 60000, note: 'Private note', by: 'owner', at: now } });
    return orderId;
  });
  const show = await display(orderId);
  const first = await view(orderId);
  const shown = await show();
  expect(first.totals).toEqual(orderTotals([{ unitPrice: 60000, qty: 1 }]));
  expect(first).not.toHaveProperty('commerce');
  expect(first.paymentRecord).not.toHaveProperty('allTenders');
  expect(shown).toMatchObject({ state: 'paid', total: 60000, vat: 3925, amountPaid: 60000 });
  expect(JSON.stringify(shown)).not.toContain('Private note');
  await t.run(ctx => ctx.db.patch(orderId, { vatVersion: 99 }));
  expect((await view(orderId)).totals).toEqual(first.totals);
  expect(await show()).toEqual(shown);
});

it('reads Gold Wellness at the D1 split and ฿418.69 VAT, with issued terms and masked codes', async () => {
  expect(saleSwitches).toEqual({ products: 'off', vouchers: 'off', sessionPackages: 'off', mixedPackages: 'off' });
  const { t, view, display } = await setup();
  const { orderId, draftId, voucherExpiry, grantExpiry, handoverId } = await t.run(async ctx => {
    const { branchId, productId, variantId } = await retail(ctx);
    const orderId = await order(ctx, 690000, { vatVersion: 2, returnedTotal: 113251 });
    const lineId = await line(ctx, orderId, 'package', 690000, { detail: 'Private package note' });
    const packageId = await ctx.db.insert('packages', { name: 'Gold Wellness', status: 'active', sort: 0, revision: 1 });
    const serviceId = await ctx.db.insert('services', {
      slug: 'spa', name: 'Massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 120000,
      currency: 'THB', staffIds: [], status: 'active', createdAt: now, updatedAt: now,
    });
    const packageVersionId = await ctx.db.insert('packageVersions', {
      packageId, version: 1, name: 'Gold Wellness', price: 690000, validityDays: 180, allowTransfer: true,
      contents: [
        { kind: 'session', contentKey: 'massage', units: 5, serviceIds: [serviceId] },
        { kind: 'chooseProduct', contentKey: 'robe', units: 1, productId },
        { kind: 'voucher', contentKey: 'gift', faceValue: 50000 },
      ],
      estimatedSplit: [{ contentKey: 'massage', amount: 526749 }, { contentKey: 'robe', amount: 113251 }, { contentKey: 'gift', amount: 50000 }],
    });
    const draftId = await order(ctx, 690000, { orderNumber: 2, status: 'draft', due: 690000, paidAt: undefined, receiptNumber: undefined });
    await line(ctx, draftId, 'package', 690000, { name: 'Gold Wellness', packageVersionId });
    const ownerId = await ctx.db.insert('customers', { name: 'Payer', createdBy: 'owner', createdAt: now, updatedAt: now });
    const grantExpiry = benefitExpiresAt(now, 'sessions', DEFAULT_COMMERCE_SETTINGS)!;
    const grantId = await ctx.db.insert('sessionGrants', {
      ownerId, orderId, lineId, contentKey: 'massage', branchId, packageVersionId,
      total: 5, used: 2, paidUnits: 5, goodwillUnits: 0, returnedUnits: 0, paidShare: 526749,
      expiresAt: grantExpiry + 86400000, issuedTerms: { expiresAt: grantExpiry, serviceIds: [], allowTransfer: true },
      settingsRevision: revision, terms, grantServiceIds: [], revision: 1,
    });
    const { voucherId, issuedExpiresAt: voucherExpiry } = await issueVoucher(ctx, { kind: 'package', orderId, lineId, contentKey: 'gift', packageVersionId }, branchId);
    const { shares } = splitPackagePrice({ price: 690000, contents: [
      { contentKey: 'massage', kind: 'sessions', units: 5, serviceUnitPrices: [120000, 150000] },
      { contentKey: 'robe', kind: 'product', quantity: 1, variantUnitPrice: 129000, chooseAtSale: true },
      { contentKey: 'gift', kind: 'voucher', face: 50000 },
    ] }, DEFAULT_COMMERCE_SETTINGS);
    const bases = freezePackageVatBases(shares, DEFAULT_COMMERCE_SETTINGS);
    const counts = { quantity: 1, withGuest: 0, backSellable: 1, backDamaged: 0, unpaid: 0, paid: 1 };
    const movementId = await ctx.db.insert('stockMovements', { fingerprint: 'seed', branchId, variantId, delta: -1, before: 3, after: 2, kind: 'sale', sourceKey: 'robe', actor: 'owner', createdAt: now });
    const handoverId = await ctx.db.insert('handovers', {
      orderId, lineId, kind: 'recollect', status: 'closed', unitPrice: 113251, ...counts,
      contents: [{ contentKey: 'robe', variantId, originalMovementId: movementId, allocatedPrice: 113251, ...counts }],
      movementIds: [movementId], clientKey: 'recollect-robe', revision: 1,
    });
    await ctx.db.insert('commerceAdjustments', {
      targetType: 'handover', targetId: handoverId, kind: 'takeBack',
      before: { withGuest: 1 }, after: { backSellable: 1 }, revisionBefore: 0, revisionAfter: 1,
      paidLiabilityDelta: 0, goodwillFaceValueDelta: 0, quantityDelta: 1,
      actor: 'owner', actorLabel: 'Manager', requesterKey: 'owner', clientKey: 'take-back',
      fingerprint: 'take-back', recordedAt: now, businessDate, reasonText: 'Private inventory note',
    });
    const { amount: robeReturn } = incrementalShare(shares[1].paidShare, { unitsSold: 1, unitsBefore: 0, unitsThrough: 1 });
    await ctx.db.patch(lineId, { packageVersionId, saleSnapshot: {
      ...snapshot('Gold Wellness', 690000, bases.vatBase), returnedAmount: robeReturn, chosenVariants: [{ contentKey: 'robe', variantId }],
      contents: shares.map((content, i) => ({
        contentKey: content.contentKey, label: content.contentKey, units: content.kind === 'voucher' ? 1 : content.units,
        vatProfile: content.kind === 'voucher' ? 'exempt' as const : 'standard' as const,
        ...allocation(content.paidShare, bases.contents[i].vatBase, content.kind === 'product' ? robeReturn : 0),
        ...(content.kind === 'sessions' ? { grantId } : content.kind === 'voucher' ? { voucherId } : { stockMovementId: movementId }),
      })),
    } });
    await ctx.db.insert('orderPayments', { orderId, method: 'card', amount: 690000, createdAt: now, createdBy: 'owner', idempotencyKey: 'gold-payment' });
    return { orderId, draftId, voucherExpiry, grantExpiry, handoverId };
  });
  expect((await view(draftId)).lines[0].draftPackage).toMatchObject({
    contents: [{ kind: 'session', units: 5 }, { kind: 'chooseProduct', units: 1 }, { kind: 'voucher', faceValue: 50000 }],
    estimatedSplit: [{ amount: 526749 }, { amount: 113251 }, { amount: 50000 }],
  });
  const receipt = await view(orderId);
  expect(receipt.totals).toMatchObject({ total: 690000, vatBase: 640000, vat: 41869 });
  expect(receipt.refundedAmountSatang).toBe(113251);
  expect(receipt.lines[0]).toMatchObject({ kind: 'package', name: 'Gold Wellness', refundedAmountSatang: 113251, remainingRefundableSatang: 0 });
  expect(receipt.lines[0].saleSnapshot?.contents.map(({ paidShare, vatBase, returnedAmount }) => [paidShare, vatBase, returnedAmount]))
    .toEqual([[526749, 526749, 0], [113251, 113251, 113251], [50000, 0, 0]]);
  expect(receipt.commerce).toMatchObject({
    returnedAmountSatang: 113251, editHistory: { targetType: 'order', targetId: orderId },
    issuedBenefits: [{ contentKey: 'massage', issuedExpiresAt: grantExpiry }, { contentKey: 'gift', issuedExpiresAt: voucherExpiry, codeMask }],
    handovers: [{ editHistory: { targetType: 'handover', targetId: handoverId }, contents: [{ contentKey: 'robe', backSellable: 1, paid: 1, unpaid: 0 }] }],
  });
  const show = await display(orderId);
  const shown = await show();
  expect(shown).toMatchObject({ state: 'paid', vat: 41869, voucherCodeMasks: [codeMask] });
  expect(JSON.stringify(shown)).not.toContain(rawCode);
  expect(JSON.stringify(shown)).not.toContain('Private package note');
  expect(JSON.stringify(shown)).not.toContain('Private inventory note');
});

it('keeps corrected external money, voucher paid value and goodwill separate through receipt and display', async () => {
  const { t, view, display } = await setup();
  const { orderId, voucherId, attemptId, issueOrder } = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const issueOrder = await order(ctx, 50000, { vatVersion: 2, orderNumber: 2 });
    const issueLine = await line(ctx, issueOrder, 'voucher', 50000, { detail: rawCode });
    const { voucherId } = await issueVoucher(ctx, { kind: 'sale', orderId: issueOrder, lineId: issueLine }, branchId);
    const issueVat = freezeRowVatBase({ kind: 'voucher', net: 50000 });
    await ctx.db.patch(issueLine, { saleSnapshot: {
      ...snapshot('Gift voucher', 50000, issueVat.vatBase),
      contents: [{ ...allocation(50000, 0), contentKey: 'gift', label: 'Gift voucher', units: 1, vatProfile: 'exempt', voucherId }],
    } });
    const orderId = await order(ctx, 50000, { vatVersion: 2, amendedTenders: [{ method: 'transfer', amount: 30000 }] });
    const appointmentVat = freezeRowVatBase({ kind: 'taxable', net: 60000, goodwillDiscount: 10000 });
    await line(ctx, orderId, 'appointment', 60000, { saleSnapshot: {
      ...snapshot('Aroma massage', 50000, appointmentVat.vatBase),
      goodwillDiscounts: [{ voucherId, amount: 10000 }],
      tenderCells: [{ kind: 'voucher', voucherId, amount: 20000 }, { kind: 'external', amount: 30000 }],
    } });
    const paid = { orderId, createdAt: now, createdBy: 'owner', idempotencyKey: 'spa-payment' };
    await ctx.db.insert('orderPayments', { ...paid, method: 'voucher', voucherId, amount: 20000 });
    await ctx.db.insert('orderPayments', { ...paid, method: 'cash', amount: 30000, received: 40000 });
    const attemptId = await ctx.db.insert('paymentAttempts', {
      orderId, key: 'attempt', fingerprint: 'request fingerprint', status: 'settled',
      reviewedRequest: { revision: 1, due: 50000, customers: [], vouchers: [{ voucherId, paid: 20000, goodwill: 10000 }], businessDate, settingsRevision: 0 },
      legs: [{ key: 'cash', method: 'cash', amount: 30000, state: 'taken', received: 40000, change: 10000 }],
      owner: 'owner', tillId: 'Till 1', ownerRevision: 1, createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(orderId, { activeAttemptId: attemptId });
    return { orderId, voucherId, attemptId, issueOrder };
  });
  const issued = await view(issueOrder);
  expect(issued.lines[0]).toMatchObject({ kind: 'voucher', name: 'Gift voucher', net: 50000 });
  expect(issued.totals).toMatchObject({ total: 50000, vatBase: 0, vat: 0 });
  const receipt = await view(orderId);
  expect(receipt.payments).toMatchObject([{ method: 'cash', amount: 30000, received: 40000 }]);
  expect(receipt.voucherPayments).toMatchObject([{ method: 'voucher', voucherId, amount: 20000, codeMask }]);
  expect(JSON.stringify(receipt.voucherPayments)).not.toContain(rawCode);
  expect(receipt.paymentRecord).toMatchObject({
    tenders: [{ method: 'transfer', amount: 30000 }],
    allTenders: [{ method: 'transfer', amount: 30000 }, { method: 'voucher', voucherId, amount: 20000 }],
  });
  expect(receipt.paymentAttempt).toMatchObject({
    _id: attemptId, status: 'settled', tillId: 'Till 1', due: 50000, legs: [{ state: 'taken', received: 40000, change: 10000 }],
  });
  expect(receipt.paymentAttempt).not.toHaveProperty('fingerprint');
  expect(receipt.lines[0]).toMatchObject({ kind: 'appointment', net: 50000, goodwillDiscount: 10000 });
  expect(receipt.totals).toMatchObject({ total: 50000, goodwillDiscount: 10000, vatBase: 50000, vat: 3271 });
  const show = await display(orderId);
  expect(await show()).toMatchObject({ state: 'paid', total: 50000, amountPaid: 50000, goodwillDiscount: 10000 });
  await t.run(async ctx => {
    const till = (await ctx.db.query('tills').withIndex('by_key', q => q.eq('key', 'default')).unique())!;
    await ctx.db.patch(till._id, { orderId: issueOrder });
    await ctx.db.patch(issueOrder, { status: 'draft' });
  });
  const voucherDraft = await show();
  expect(voucherDraft).toMatchObject({ state: 'order', lines: [{ name: 'Gift voucher', detail: null }], vat: 0 });
  expect(JSON.stringify(voucherDraft)).not.toContain(rawCode);
});

it('uses frozen balances with zero refund ledger reads on a receipt with 900 earlier refunds', async () => {
  const { t, owner, view } = await setup();
  const { orderId, lineId } = await t.run(async ctx => {
    const { variantId } = await retail(ctx);
    const orderId = await order(ctx, 60000, { vatVersion: 2, returnedTotal: 900 });
    const lineId = await line(ctx, orderId, 'product', 60000, {
      variantId, saleSnapshot: { ...snapshot('Robe', 60000, 60000), returnedUnits: 1, returnedAmount: 900 },
    });
    for (let i = 0; i < 900; i++) await ctx.db.insert('orderRefunds', {
      orderId, lineId, amount: 1, currency: 'THB', method: 'cash', reason: 'Earlier refund', idempotencyKey: `old-refund-${i}`,
      createdBy: 'owner', createdByEmail: 'owner@example.com', createdAt: now, businessDate,
    });
    return { orderId, lineId };
  });
  const documents = vi.spyOn(ReadBudget.prototype, 'document');
  const ranges = vi.spyOn(ReadBudget.prototype, 'range');
  const receipt = await view(orderId);
  expect(receipt).toMatchObject({ refundedAmountSatang: 900, posRefunds: [], lines: [{ _id: lineId, refundedAmountSatang: 900 }] });
  expect(documents.mock.calls.map(([doc]) => doc)).toEqual([expect.objectContaining({ _id: orderId }), expect.objectContaining({ _id: lineId })]);
  // 11, plus one index range asking whether a completed return issued gift slips (none here: no document read).
  expect(ranges).toHaveBeenCalledTimes(12);
  const budget = ranges.mock.instances[0];
  if (!(budget instanceof ReadBudget)) throw new Error('No receipt read budget recorded');
  expect(budget.documents).toBe(2);
  expect(budget.bytes).toBeLessThan(4096);
  const history = await owner.query(api.pos.orderHistoryPages.orderRefunds, { orderId, paginationOpts: { numItems: 20, cursor: null } });
  expect(history.page).toHaveLength(20);
  expect(history.isDone).toBe(false);
});

it('projects an open return with custody and gives link and correction previews typed refusals', async () => {
  const { t, owner, view } = await setup();
  const { orderId, lineId, returnId, oldLineId, voucherId } = await t.run(async ctx => {
    const { branchId, variantId } = await retail(ctx);
    const propertyId = await ctx.db.insert('properties', {
      slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB',
      maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    });
    const bookingId = await insertFixture(ctx, 'bookings', {
      propertyId, guestName: 'Guest', guestPhone: '+66811112222', checkIn: businessDate, checkOut: '2026-11-20',
      guests: 1, nights: 1, subtotal: 10000, discountAmount: 0, total: 10000, amountPaid: 5000, currency: 'THB',
      paymentStatus: 'pending', status: 'confirmed', createdAt: now,
    });
    const orderId = await order(ctx, 40000, { vatVersion: 2, itemCount: 3, returnedTotal: 0, bookingId });
    const order2 = await order(ctx, 50000, { orderNumber: 2, vatVersion: 2 });
    const voucherLine = await line(ctx, order2, 'voucher', 50000, { saleSnapshot: snapshot('Gift voucher', 50000, 0) });
    const { voucherId } = await issueVoucher(ctx, { kind: 'sale', orderId: order2, lineId: voucherLine }, branchId);
    const oldLineId = await line(ctx, orderId, 'service', 10000);
    await line(ctx, orderId, 'booking', 10000, { bookingId, propertyId, deposit: 5000, saleSnapshot: snapshot('Pool villa', 5000, 10000) });
    const lineId = await line(ctx, orderId, 'product', 20000, { variantId, saleSnapshot: snapshot('Robe', 20000, 20000) });
    const returnId = await ctx.db.insert('orderReturns', {
      orderId, key: 'return', fingerprint: 'return request', status: 'authorized',
      parts: [{ kind: 'line', lineId, units: 1, disposition: 'sellable' }], effectsApplied: [],
      claims: [{ key: 'card', method: 'card', amount: 20000, state: 'instructed', operator: 'cashier', dueAt: now, instructedAt: now }],
      voucherCredits: [], operator: 'cashier', tillId: 'Till 1', operatorRevision: 1, reason: 'Size', createdAt: now,
    });
    await ctx.db.insert('handovers', {
      kind: 'room_bill', orderId, bookingId, lineId, variantId, unitPrice: 20000, quantity: 1, withGuest: 1, backDamaged: 0,
      backSellable: 0, unpaid: 0, paid: 1, status: 'open', movementIds: [], clientKey: 'room-post', revision: 2, pendingReturnId: returnId,
    });
    return { orderId, lineId, returnId, oldLineId, voucherId };
  });
  const receipt = await view(orderId);
  expect(receipt.lines.map(row => row.kind)).toEqual(['service', 'booking', 'product']);
  expect(receipt.totals).toMatchObject({ deposit: 5000, due: 35000, total: 40000 });
  expect(receipt.activeReturn).toMatchObject({ _id: returnId, status: 'authorized', claims: [{ state: 'instructed', amount: 20000 }] });
  expect(receipt.commerce?.handovers).toMatchObject([{ lineId, kind: 'room_bill', withGuest: 1, unpaid: 0, paid: 1, pendingReturnId: returnId }]);
  const email = 'cashier@example.com';
  const cashier = t.withIdentity({ emailVerified: true, email, tokenIdentifier: 'cashier' });
  await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role: 'cashier', branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
  await cashier.mutation(api.auth.staffAccess.claimInvite, {});
  const link = (id: Id<'orderLines'>) => owner.query(api.pos.sourceReads.linkCandidates, { orderId, lineId: id });
  const correct = () => cashier.mutation(api.pos.staffApprovals.create, {
    orderId, reason: 'Change settlement', payload: { kind: 'paymentFix', action: 'amendOrderPayment', tenders: [{ method: 'transfer', amount: 35000 }] },
  });
  const inProgress = { data: { code: 'RETURN_IN_PROGRESS', message: 'Return in progress', returnId } };
  expect(receipt.correctionBlocker).toEqual(inProgress.data);
  await expect(link(oldLineId)).rejects.toMatchObject(inProgress);
  await expect(correct()).rejects.toMatchObject(inProgress);
  await t.run(ctx => ctx.db.patch(orderId, { paymentEffectiveAt: now - 86400000 }));
  expect((await cashier.query(api.pos.orders.getOrder, { orderId }))?.activeReturn?._id).toBe(returnId);

  await t.run(async ctx => {
    await ctx.db.patch(returnId, { status: 'cancelled' });
    const completed = await ctx.db.insert('orderReturns', {
      orderId, key: 'completed', fingerprint: 'completed request', status: 'completed', parts: [], effectsApplied: [], claims: [],
      voucherCredits: [{ voucherId, paid: 1000, goodwill: 0 }], operator: 'cashier', tillId: 'Till 1', operatorRevision: 1,
      reason: 'Return', createdAt: now, completedAt: now,
    });
    await ctx.db.insert('orderRefunds', { orderId, lineId, amount: 1000, currency: 'THB', method: 'voucher', voucherId, returnId: completed,
      reason: 'Voucher credit', idempotencyKey: 'refund-credit', createdBy: 'cashier', createdByEmail: email, createdAt: now, businessDate });
  });
  expect((await view(orderId)).activeReturn).toBeUndefined();
  expect(await cashier.query(api.pos.orders.getOrder, { orderId })).toBeNull();
  await t.run(ctx => ctx.db.patch(orderId, { paymentEffectiveAt: now }));
  const unsupported = { data: { code: 'COMMERCE_CORRECTION_UNAVAILABLE' } };
  await expect(link(lineId)).rejects.toMatchObject(unsupported);
  await expect(correct()).rejects.toMatchObject(unsupported);
  await expect(link(oldLineId)).rejects.toMatchObject(unsupported);
  const history = await owner.query(api.pos.orderHistoryPages.orderRefunds, { orderId, paginationOpts: { numItems: 20, cursor: null } });
  expect(history.page).toMatchObject([{ method: 'voucher', voucherId, returnId: expect.any(String), amount: 1000 }]);
});

it('refuses direct and approved paid-sale voids on voucher receipts and preserves an authorized return', async () => {
  const { t, owner, view } = await setup();
  const email = 'cashier@example.com';
  const cashier = t.withIdentity({ emailVerified: true, email, tokenIdentifier: 'cashier' });
  await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role: 'cashier', branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
  await cashier.mutation(api.auth.staffAccess.claimInvite, {});
  const { orderId, lineId, voucherId } = await t.run(async ctx => {
    const { branchId } = await retail(ctx);
    const orderId = await order(ctx, 60000);
    const lineId = await line(ctx, orderId, 'service', 60000);
    const issueOrder = await order(ctx, 50000, { orderNumber: 2 });
    const issueLine = await line(ctx, issueOrder, 'voucher', 50000);
    const { voucherId } = await issueVoucher(ctx, { kind: 'sale', orderId: issueOrder, lineId: issueLine }, branchId);
    return { orderId, lineId, voucherId };
  });
  const input = { orderId, reason: 'Mistaken sale' };
  const requestVoid = () => cashier.mutation(api.pos.staffApprovals.create, { ...input, payload: { kind: 'voidPaidSale' } });
  const { requestId } = await requestVoid();
  const approveVoid = () => owner.mutation(api.pos.staffApprovals.approve, { requestId });
  const directVoid = () => owner.mutation(api.pos.commands.voidOrder.voidOrder, input);
  await t.run(ctx => ctx.db.insert('orderPayments', {
    orderId, method: 'voucher', voucherId, amount: 50000, createdBy: 'cashier', createdAt: now, idempotencyKey: 'voucher-tender',
  }));
  const unsupported = { data: { code: 'COMMERCE_CORRECTION_UNAVAILABLE' } };
  await expect(directVoid()).rejects.toMatchObject({ data: { code: 'USE_RETURN_ITEMS' } });
  await expect(approveVoid()).rejects.toMatchObject(unsupported);
  const returnId = await t.run(async ctx => {
    await ctx.db.patch(orderId, { revision: 2, returnedTotal: 0 });
    return await ctx.db.insert('orderReturns', {
      orderId, key: 'open-return', fingerprint: 'return request', status: 'authorized',
      parts: [{ kind: 'line', lineId, units: 1 }], effectsApplied: [], claims: [],
      voucherCredits: [{ voucherId, paid: 50000, goodwill: 0 }], operator: 'cashier', tillId: 'Till 1', operatorRevision: 0,
      reason: 'Guest return', createdAt: now,
    });
  });
  const inProgress = { data: { code: 'RETURN_IN_PROGRESS', returnId } };
  await expect(directVoid()).rejects.toMatchObject(inProgress);
  await expect(approveVoid()).rejects.toMatchObject(inProgress);
  expect(await view(orderId)).toMatchObject({
    order: { status: 'paid' }, activeReturn: { _id: returnId, status: 'authorized' }, voucherPayments: [{ voucherId, amount: 50000 }],
  });
  expect(await t.run(ctx => ctx.db.get(returnId))).toMatchObject({ status: 'authorized' });
});

it('projects existing goodwill credit even without a voucher tender or code mask and reserves newVoucher for replacements', async () => {
  const { t, view } = await setup();
  const { orderId, returnId, voucherId, expiredVoucherId } = await t.run(async ctx => {
    const { branchId } = await retail(ctx);
    const issueOrder = await order(ctx, 50000);
    const issueLine = await line(ctx, issueOrder, 'voucher', 50000);
    const source = { kind: 'sale' as const, orderId: issueOrder, lineId: issueLine };
    const { voucherId } = await issueVoucher(ctx, source, branchId);
    const { voucherId: expiredVoucherId } = await issueVoucher(ctx, source, branchId);
    await ctx.db.patch(expiredVoucherId, { status: 'expired' });
    const orderId = await order(ctx, 60000, { orderNumber: 2, returnedTotal: 0 });
    const lineId = await line(ctx, orderId, 'service', 60000);
    const returnId = await ctx.db.insert('orderReturns', {
      orderId, key: 'goodwill-return', fingerprint: 'return request', status: 'authorized',
      parts: [{ kind: 'line', lineId, units: 1 }], effectsApplied: [], claims: [],
      voucherCredits: [
        { voucherId, paid: 0, goodwill: 10000 },
        { voucherId: expiredVoucherId, paid: 50000, goodwill: 0, destination: { kind: 'newVoucher' } },
      ],
      operator: 'cashier', tillId: 'Till 1', operatorRevision: 0, reason: 'Guest return', createdAt: now,
    });
    return { orderId, returnId, voucherId, expiredVoucherId };
  });
  const first = await view(orderId);
  expect(first.voucherPayments).toBeUndefined();
  expect(first.activeReturn?.voucherCredits).toEqual([
    { voucherId, paid: 0, goodwill: 10000, destination: { kind: 'existingVoucher', voucherId, codeMask } },
    { voucherId: expiredVoucherId, paid: 50000, goodwill: 0, destination: { kind: 'newVoucher' } },
  ]);
  await t.run(async ctx => {
    await ctx.db.patch(voucherId, { activeCodeId: undefined });
    await ctx.db.patch(returnId, { voucherCredits: [
      { voucherId, paid: 0, goodwill: 10000, destination: { kind: 'existingVoucher', voucherId, codeMask: rawCode } },
    ] });
  });
  const second = await view(orderId);
  expect(second.activeReturn?.voucherCredits[0].destination).toEqual({ kind: 'existingVoucher', voucherId, codeMask: null });
  expect(JSON.stringify(second)).not.toContain(rawCode);
});

it('blocks receipt correction, link candidates and direct amendments on a mixed product and service receipt', async () => {
  const { t, owner, view } = await setup();
  const { orderId, lineId } = await t.run(async ctx => {
    const orderId = await order(ctx, 80_000, { itemCount: 2 });
    const lineId = await line(ctx, orderId, 'service', 60_000);
    await line(ctx, orderId, 'product', 20_000);
    return { orderId, lineId };
  });
  const blocker = (await view(orderId)).correctionBlocker;
  expect(blocker).toMatchObject({ code: 'COMMERCE_CORRECTION_UNAVAILABLE' });
  await expect(owner.query(api.pos.sourceReads.linkCandidates, { orderId, lineId })).rejects.toMatchObject({ data: blocker });
  await expect(owner.mutation(api.pos.commands.amendOrderPayment.amendOrderPayment, {
    orderId, expectedCorrectionRevision: 0, idempotencyKey: 'mixed-order-amend', reason: 'Correct the payment day',
    effectiveAt: now - 86_400_000,
  })).rejects.toMatchObject({ data: blocker });
  expect((await view(orderId)).paymentRecord.correctionRevision).toBe(0);
});

it('says what is left on the vouchers and packages a receipt was paid with, not on an open or void bill', async () => {
  const { t, view } = await setup();
  const { orderId, voucherId, voucherExpiry, grantId } = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const sold = await order(ctx, 50000, { orderNumber: 2 });
    const soldLine = await line(ctx, sold, 'voucher', 50000);
    const { voucherId, issuedExpiresAt: voucherExpiry } = await issueVoucher(ctx, { kind: 'sale', orderId: sold, lineId: soldLine }, branchId);
    await ctx.db.patch(voucherId, { paidBalance: 30000 });
    const ownerId = await ctx.db.insert('customers', { name: 'Holder', createdBy: 'owner', createdAt: now, updatedAt: now });
    const packageId = await ctx.db.insert('packages', { name: 'Five massages', status: 'active', sort: 0, revision: 1 });
    const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: 'Five massages', price: 500000, validityDays: 180, allowTransfer: true, contents: [], estimatedSplit: [] });
    const grantId = await ctx.db.insert('sessionGrants', {
      ownerId, orderId: sold, lineId: soldLine, contentKey: 'massage', branchId, packageVersionId,
      total: 5, used: 2, paidUnits: 3, goodwillUnits: 0, returnedUnits: 0, paidShare: 500000, expiresAt: now + 86400000,
      issuedTerms: { expiresAt: now + 86400000, serviceIds: [], allowTransfer: true }, settingsRevision: revision, terms, grantServiceIds: [], revision: 1,
    });
    const orderId = await order(ctx, 20000);
    await line(ctx, orderId, 'appointment', 0, { coverage: { grantId, attendeeId: ownerId, priceBefore: 100000 } });
    await line(ctx, orderId, 'service', 20000);
    await ctx.db.insert('orderPayments', { orderId, createdAt: now, createdBy: 'owner', idempotencyKey: 'part', method: 'voucher', voucherId, amount: 20000 });
    return { orderId, voucherId, voucherExpiry, grantId };
  });
  const paid = await view(orderId);
  expect(paid.voucherPayments).toMatchObject([{ voucherId, amount: 20000, left: { amount: 30000, of: 50000, expiresAt: voucherExpiry } }]);
  expect(paid.packagesLeft).toEqual([{ name: 'Five massages', left: 3, total: 5, expiresAt: now + 86400000 }]);
  // Printed again later: what is paused, or whose last day has passed, is no longer offered.
  await t.run(ctx => ctx.db.patch(grantId, { pause: { startedAt: now } }));
  expect(await view(orderId)).not.toHaveProperty('packagesLeft');
  await t.run(async ctx => {
    await ctx.db.patch(grantId, { pause: undefined, expiresAt: now - 1 });
    await ctx.db.patch(voucherId, { effectiveExpiresAt: now - 1 });
  });
  const later = await view(orderId);
  expect(later).not.toHaveProperty('packagesLeft');
  expect(later.voucherPayments![0]).not.toHaveProperty('left');
  await t.run(ctx => ctx.db.patch(orderId, { status: 'void' }));
  const voided = await view(orderId);
  expect(voided.voucherPayments![0]).not.toHaveProperty('left');
  expect(voided).not.toHaveProperty('packagesLeft');
});

it('says on an open bill what its guest already holds, with a visit of today a package could pay for', async () => {
  const { t, owner } = await setup();
  const { orderId, visitId, bare } = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const ownerId = await ctx.db.insert('customers', { name: 'Holder', createdBy: 'owner', createdAt: now, updatedAt: now });
    const sold = await order(ctx, 50000, { orderNumber: 2 });
    const soldLine = await line(ctx, sold, 'voucher', 50000);
    const { voucherId } = await issueVoucher(ctx, { kind: 'sale', orderId: sold, lineId: soldLine }, branchId);
    await ctx.db.patch(voucherId, { customerId: ownerId, paidBalance: 30000 });
    const serviceId = await ctx.db.insert('services', {
      slug: 'thai', name: 'Thai massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 100000,
      currency: 'THB', staffIds: [], status: 'active', createdAt: now, updatedAt: now,
    });
    const packageId = await ctx.db.insert('packages', { name: 'Five massages', status: 'active', sort: 0, revision: 1 });
    const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: 'Five massages', price: 500000, validityDays: 180, allowTransfer: true, contents: [], estimatedSplit: [] });
    await ctx.db.insert('sessionGrants', {
      ownerId, orderId: sold, lineId: soldLine, contentKey: 'massage', branchId, packageVersionId,
      total: 5, used: 0, paidUnits: 5, goodwillUnits: 0, returnedUnits: 0, paidShare: 500000, expiresAt: now + 86400000,
      issuedTerms: { expiresAt: now + 86400000, serviceIds: [serviceId], allowTransfer: true }, settingsRevision: revision, terms, grantServiceIds: [], revision: 1,
    });
    const staffId = await ctx.db.insert('staff', { name: 'Nok', role: 'Therapist', color: '#000000', status: 'active', workingHours: [], breaks: [], createdAt: now, updatedAt: now });
    const visitId = await insertFixture(ctx, 'appointments', { source: 'admin', serviceId, staffId, attendeeId: ownerId, guestName: 'Holder', guestPhone: '', price: 100000, currency: 'THB', confirmationCode: 'V-1', start: now + 3600000, end: now + 7200000, blockedUntil: now + 7200000, accessToken: 'holder-visit', status: 'booked', paymentStatus: 'unpaid', createdAt: now } as never);
    const orderId = await order(ctx, 20000, { status: 'draft', due: 20000, customerId: ownerId, paidAt: undefined, receiptNumber: undefined });
    await line(ctx, orderId, 'service', 20000);
    const bare = await order(ctx, 20000, { orderNumber: 3, status: 'draft', due: 20000, paidAt: undefined, receiptNumber: undefined });
    await line(ctx, bare, 'service', 20000);
    return { orderId, visitId, bare };
  });
  const onOrder = (id: Id<'orders'>) => owner.query(api.pos.vouchers.onOrder, { orderId: id });
  expect((await onOrder(orderId))?.holds).toEqual({
    packages: [{ name: 'Five massages', left: 5, visits: [{ appointmentId: visitId, time: '11:00' }] }],
    vouchers: { count: 1, amount: 30000 },
  });
  expect(await onOrder(bare)).not.toHaveProperty('holds');
});

it('lists what was sold, newest first, and finds one by name, price or day without ever saying its code', async () => {
  const { t, owner } = await setup();
  const code = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const guest = await ctx.db.insert('customers', { name: 'Malee', createdBy: 'owner', createdAt: now, updatedAt: now });
    const sold = await order(ctx, 50000, { orderNumber: 2 });
    const first = await issueVoucher(ctx, { kind: 'sale', orderId: sold, lineId: await line(ctx, sold, 'voucher', 50000) }, branchId);
    await ctx.db.patch(first.voucherId, { customerId: guest, paidBalance: 30000 });
    const second = await issueVoucher(ctx, { kind: 'sale', orderId: sold, lineId: await line(ctx, sold, 'voucher', 50000) }, branchId);
    await ctx.db.patch(second.voucherId, { name: 'Aunt Dao' });
    const packageId = await ctx.db.insert('packages', { name: 'Five massages', status: 'active', sort: 0, revision: 1 });
    const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: 'Five massages', price: 500000, validityDays: 180, allowTransfer: true, contents: [], estimatedSplit: [] });
    await ctx.db.insert('sessionGrants', {
      ownerId: guest, orderId: sold, lineId: await line(ctx, sold, 'package', 500000), contentKey: 'massage', branchId, packageVersionId,
      total: 5, used: 2, paidUnits: 3, goodwillUnits: 0, returnedUnits: 0, paidShare: 381000, expiresAt: now + 86400000,
      issuedTerms: { expiresAt: now + 86400000, serviceIds: [], allowTransfer: true }, settingsRevision: revision, terms, grantServiceIds: [], revision: 1,
    });
    return (await ctx.db.query('voucherCodes').first())!.code;
  });
  // The package's price, though these sessions are only a part of what it holds (`paidShare`).
  const list = async (search: { date?: string; amount?: number; name?: string }) => (await owner.query(api.pos.vouchers.sold, { ...search, paginationOpts: { cursor: null, numItems: 20 } })).page;
  const all = await list({});
  expect(all.map(row => [row.kind, row.who, row.amount, row.left])).toEqual([['package', 'Malee', 500000, 3], ['voucher', 'Aunt Dao', 50000, 50000], ['voucher', 'Malee', 50000, 30000]]);
  expect(JSON.stringify(all)).not.toContain(code);
  expect(JSON.stringify(all)).not.toContain(code.slice(-4));
  expect((await list({ name: 'dao' })).map(row => row.who)).toEqual(['Aunt Dao']);
  expect((await list({ name: 'five' })).map(row => row.kind)).toEqual(['package']);
  expect((await list({ amount: 500000 })).map(row => row.kind)).toEqual(['package']);
  const day = new Date(all[0].soldAt + 7 * 3600000).toISOString().slice(0, 10);
  expect(await list({ date: day })).toHaveLength(3);
  expect(await list({ date: '2001-01-01' })).toEqual([]);
});

it('shows an open bill with a package on the customer display, though its VAT is not known yet', async () => {
  const { t, display } = await setup();
  const id = await t.run(async ctx => {
    const packageId = await ctx.db.insert('packages', { name: 'Five massages', status: 'active', sort: 0, revision: 1 });
    const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: 'Five massages', price: 500000, validityDays: 180, allowTransfer: true,
      contents: [{ kind: 'session', contentKey: 'massage', units: 5, serviceIds: [] }], estimatedSplit: [{ contentKey: 'massage', amount: 500000 }] });
    const draft = await order(ctx, 500000, { status: 'draft', due: 500000, paidAt: undefined, receiptNumber: undefined });
    await line(ctx, draft, 'package', 500000, { name: 'Five massages', packageVersionId });
    return draft;
  });
  expect(await (await display(id))()).toMatchObject({ state: 'order', vatUnknown: true, total: 500000 });
});
