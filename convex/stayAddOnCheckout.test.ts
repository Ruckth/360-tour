// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { resolveCommerceSettings } from './commerce/model';
import { termsOf } from './pos/private/paymentCommerce';

const modules = import.meta.glob('./**/*.ts');
const now = Date.parse('2026-12-14T03:00:00Z');

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, {
    emailVerified: true,
    email: 'owner@example.com',
    tokenIdentifier: 'issuer|owner',
  });
  const branchId = await owner.run((ctx) => seedTestBranch(ctx));
  const cashier = t.withIdentity({
    emailVerified: true,
    email: 'cashier@example.com',
    tokenIdentifier: 'issuer|cashier',
  });
  await owner.mutation(api.auth.staffAccess.setGrant, {
    expectedGrant: null,
    email: 'cashier@example.com',
    role: 'cashier',
    branchIds: [branchId],
  });
  await cashier.mutation(api.auth.staffAccess.claimInvite, {});

  // Require manager approval for custom prices so we prove stay_addon skips customPrice permission.
  const currentRules = await owner.query(api.settings.cashierRules.getCashierRules, {});
  await owner.mutation(api.settings.cashierRules.updateCashierRules, {
    expectedRevision: currentRules.revision,
    discountLimitPercent: currentRules.discountLimitPercent,
    customPrice: 'manager',
    voidPaidSale: currentRules.voidPaidSale,
    paymentFix: currentRules.paymentFix,
    refund: currentRules.refund,
  });

  const seeded = await t.run(async (ctx) => {
    const poolVillaId = await ctx.db.insert('properties', {
      slug: 'pool-villa',
      name: 'Pool Villa',
      tagline: '',
      description: '',
      pricePerNight: 600_000,
      currency: 'THB',
      maxGuests: 4,
      bedrooms: 2,
      bathrooms: 2,
      area: 120,
      images: [],
      amenities: [],
      tourRoomIds: [],
      directDiscountPercent: 0,
      status: 'active',
    });
    const gardenVillaId = await ctx.db.insert('properties', {
      slug: 'garden-villa',
      name: 'Garden Villa',
      tagline: '',
      description: '',
      pricePerNight: 450_000,
      currency: 'THB',
      maxGuests: 2,
      bedrooms: 1,
      bathrooms: 1,
      area: 80,
      images: [],
      amenities: [],
      tourRoomIds: [],
      directDiscountPercent: 0,
      status: 'active',
    });

    const paidStayId = await ctx.db.insert('bookings', {
      propertyId: poolVillaId,
      guestName: 'Ploy S.',
      guestPhone: '+66812345678',
      guestPhoneDigits: '66812345678',
      guestEmail: 'ploy@example.com',
      guestEmailNormalized: 'ploy@example.com',
      checkIn: '2027-01-14',
      checkOut: '2027-01-17',
      guests: 4,
      nights: 3,
      subtotal: 1_800_000,
      discountAmount: 0,
      total: 1_800_000,
      amountPaid: 1_800_000,
      amountRefunded: 0,
      currency: 'THB',
      paymentStatus: 'paid',
      confirmationCode: 'CONF-2026-4KD7QM',
      accessToken: 'test-paid-stay',
      status: 'confirmed',
      createdAt: now,
    });

    const unpaidStayId = await ctx.db.insert('bookings', {
      propertyId: gardenVillaId,
      guestName: 'Mark T.',
      guestPhone: '+66899990000',
      guestPhoneDigits: '66899990000',
      checkIn: '2027-01-20',
      checkOut: '2027-01-22',
      guests: 2,
      nights: 2,
      subtotal: 900_000,
      discountAmount: 0,
      total: 900_000,
      amountPaid: 0,
      amountRefunded: 0,
      currency: 'THB',
      paymentStatus: 'pending',
      confirmationCode: 'CONF-2026-UNPAID',
      accessToken: 'test-unpaid-stay',
      status: 'confirmed',
      createdAt: now + 1,
    });

    const cancelledStayId = await ctx.db.insert('bookings', {
      propertyId: poolVillaId,
      guestName: 'Cancelled Guest',
      guestPhone: '+66800001111',
      guestPhoneDigits: '66800001111',
      checkIn: '2027-02-01',
      checkOut: '2027-02-03',
      guests: 2,
      nights: 2,
      subtotal: 1_200_000,
      discountAmount: 0,
      total: 1_200_000,
      amountPaid: 0,
      amountRefunded: 0,
      currency: 'THB',
      paymentStatus: 'pending',
      confirmationCode: 'CONF-CANCELLED',
      accessToken: 'test-cancelled',
      status: 'cancelled',
      createdAt: now + 2,
    });

    const bbqId = await ctx.db.insert('stayAddOns', {
      name: 'BBQ set',
      description: 'Charcoal grill setup in your villa.',
      price: 150_000,
      currency: 'THB',
      chargeUnit: 'per_evening',
      vatProfile: 'standard',
      noticeHours: 24,
      limit: { kind: 'none' },
      propertyScope: 'all',
      propertyIds: [],
      requiresConfirmation: false,
      questionPreferences: {},
      status: 'active',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    });

    const celebrationId = await ctx.db.insert('stayAddOns', {
      name: 'Celebration set',
      description: 'Cake and room decoration.',
      price: 250_000,
      currency: 'THB',
      chargeUnit: 'per_stay',
      vatProfile: 'exempt',
      noticeHours: 48,
      limit: { kind: 'per_stay', max: 2 },
      propertyScope: 'all',
      propertyIds: [],
      requiresConfirmation: true,
      questionPreferences: {},
      status: 'active',
      revision: 1,
      createdAt: now + 1,
      updatedAt: now + 1,
    });

    const extraBedId = await ctx.db.insert('stayAddOns', {
      name: 'Extra bed',
      description: 'Rollaway bed.',
      price: 80_000,
      currency: 'THB',
      chargeUnit: 'per_night',
      vatProfile: 'standard',
      noticeHours: 24,
      limit: { kind: 'per_property', byPropertyId: { [poolVillaId]: 1 } },
      propertyScope: 'selected',
      propertyIds: [poolVillaId],
      requiresConfirmation: false,
      questionPreferences: {},
      status: 'active',
      revision: 1,
      createdAt: now + 2,
      updatedAt: now + 2,
    });

    const archivedId = await ctx.db.insert('stayAddOns', {
      name: 'Old sunset cruise',
      description: 'Retired.',
      price: 300_000,
      currency: 'THB',
      chargeUnit: 'per_stay',
      vatProfile: 'standard',
      noticeHours: 24,
      limit: { kind: 'none' },
      propertyScope: 'all',
      propertyIds: [],
      requiresConfirmation: false,
      questionPreferences: {},
      status: 'archived',
      archivedAt: now,
      revision: 2,
      createdAt: now + 3,
      updatedAt: now + 3,
    });

    return {
      poolVillaId,
      gardenVillaId,
      paidStayId,
      unpaidStayId,
      cancelledStayId,
      bbqId,
      celebrationId,
      extraBedId,
      archivedId,
    };
  });

  const getOrder = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;

  return { t, owner, cashier, branchId, getOrder, ...seeded };
}

describe('Stay add-on desk checkout (PR 2)', () => {
  it('lists active THB stay add-ons in stableCatalog and omits archived ones', async () => {
    const s = await setup();
    const catalog = await s.cashier.query(api.pos.catalog.stableCatalog, {});
    expect(catalog.stayAddOns.map((a) => a.name)).toEqual(['BBQ set', 'Celebration set', 'Extra bed']);
    expect(catalog.stayAddOns.find((a) => a.name === 'Celebration set')).toMatchObject({
      price: 250_000,
      vatProfile: 'exempt',
      requiresConfirmation: true,
    });
  });

  it('lets a cashier without customPrice permission sell active stay add-ons directly, refuses archived ones, and never merges rows', async () => {
    const s = await setup();
    // Sanity check: cashier still needs manager approval for hand-typed custom items.
    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        item: { kind: 'extra', name: 'Hand-typed', price: 50_000 },
      }),
    ).rejects.toMatchObject({ data: expect.objectContaining({ code: 'NEEDS_APPROVAL', kind: 'customPrice' }) });

    // Cashier CAN add active stay add-ons (including requiresConfirmation items) directly.
    const first = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1, note: 'Sat 16 Jan' },
    });
    const second = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      orderId: first.orderId,
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1 },
    });

    // Separate rows: MERGES_QTY.stay_addon === false.
    expect(second.lineId).not.toBe(first.lineId);
    const view = await s.getOrder(first.orderId);
    expect(view.lines).toHaveLength(2);
    expect(view.lines[0]).toMatchObject({
      kind: 'stay_addon',
      stayAddOnId: s.celebrationId,
      vatProfile: 'exempt',
      unitPrice: 250_000,
      qty: 1,
      detail: 'per stay · Sat 16 Jan',
    });
    expect(view.lines[0].bookingId).toBeUndefined();

    // Qty stepping on an existing stay_addon line is refused (must remove and re-add from sheet).
    await expect(
      s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: first.lineId, qtyChange: 1 }),
    ).rejects.toThrow('Remove this stay add-on');

    // Archived stay add-on is refused.
    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        orderId: first.orderId,
        item: { kind: 'stay_addon', stayAddOnId: s.archivedId, qty: 1 },
      }),
    ).rejects.toThrow('no longer offered');
  });

  it('D2: paying a stay add-on order linked via tripBookingId NEVER sets bookingId or mutates booking.amountPaid / paymentStatus', async () => {
    const s = await setup();

    // Test against an UNPAID stay (total ฿9,000, amountPaid ฿0, paymentStatus 'pending') so any accidental
    // markBookingPaid call would immediately flip amountPaid and paymentStatus.
    const { orderId } = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.bbqId, qty: 1, note: 'Thu 14 Jan', tripBookingId: s.unpaidStayId },
    });
    await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      orderId,
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1, note: 'Fri 15 Jan' },
    });

    const draft = await s.getOrder(orderId);
    expect(draft.order.tripBookingId).toBe(s.unpaidStayId);
    expect(draft.order.bookingId).toBeUndefined();
    expect(draft.tripStay).toMatchObject({
      bookingId: s.unpaidStayId,
      name: 'Stay · Garden Villa',
      confirmationCode: 'CONF-2026-UNPAID',
      balanceOwed: 900_000,
    });
    // Mixed taxable (฿1,500) + exempt (฿2,500): VAT 7% on ฿1,500 = ฿98.13 (9813 satang), vatExempt = ฿2,500 (250_000).
    expect(draft.totals).toMatchObject({
      subtotal: 400_000,
      total: 400_000,
      vat: 9813,
      vatExempt: 250_000,
      due: 400_000,
    });

    await s.owner.mutation(api.pos.commands.settleOrder.settleOrder, {
      orderId,
      idempotencyKey: 'pay-stay-addon-d2-001',
      expectedDue: draft.totals.due,
      expectedRevision: draft.order.revision,
      tenders: [{ method: 'cash', amount: draft.totals.due }],
    });

    const paidView = await s.getOrder(orderId);
    expect(paidView.order.status).toBe('paid');
    expect(paidView.order.bookingId).toBeUndefined();
    expect(paidView.lines.every((line) => line.bookingId === undefined)).toBe(true);
    expect(paidView.totals).toMatchObject({ total: 400_000, vat: 9813, vatExempt: 250_000 });
    expect(paidView.tripStay?.confirmationCode).toBe('CONF-2026-UNPAID');

    // Verify the stay booking was NOT touched in any way!
    const stayAfter = await s.t.run((ctx) => ctx.db.get(s.unpaidStayId));
    expect(stayAfter).toMatchObject({
      total: 900_000,
      amountPaid: 0,
      amountRefunded: 0,
      paymentStatus: 'pending',
    });
    const stayPayments = await s.t.run((ctx) =>
      ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', (q) => q.eq('bookingId', s.unpaidStayId)).take(10),
    );
    expect(stayPayments).toHaveLength(0);
  });

  it('enforces per-stay and per-property limits and villa scope across addItem and linkTripStay', async () => {
    const s = await setup();

    // Extra bed is only offered in Pool Villa (max 1). Refused for Garden Villa stay.
    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.unpaidStayId },
      }),
    ).rejects.toThrow('not offered for this villa');

    // Allowed once for Pool Villa stay (paidStayId).
    const firstOrder = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.paidStayId },
    });

    // Adding a second Extra bed on the same order is refused.
    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        orderId: firstOrder.orderId,
        item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1 },
      }),
    ).rejects.toThrow('At most 1 of Extra bed');

    // Settle the first order, then try buying another Extra bed for the same Pool Villa stay on a SECOND order: refused!
    const firstView = await s.getOrder(firstOrder.orderId);
    await s.owner.mutation(api.pos.commands.settleOrder.settleOrder, {
      orderId: firstOrder.orderId,
      idempotencyKey: 'pay-extra-bed-limit-01',
      expectedDue: firstView.totals.due,
      expectedRevision: firstView.order.revision,
      tenders: [{ method: 'cash', amount: firstView.totals.due }],
    });

    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.paidStayId },
      }),
    ).rejects.toThrow('At most 1 of Extra bed');

    // Adding Extra bed unlinked, then attempting to link to Pool Villa stay via linkTripStay is also refused!
    const unlinked = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1 },
    });
    await expect(
      s.cashier.mutation(api.pos.commands.linkTripStay.linkTripStay, {
        orderId: unlinked.orderId,
        tripBookingId: s.paidStayId,
      }),
    ).rejects.toThrow('At most 1 of Extra bed');

    // Voiding the first order releases the limit.
    await s.owner.mutation(api.pos.commands.voidOrder.voidOrder, {
      orderId: firstOrder.orderId,
      reason: 'Mistaken sale',
    });
    await s.cashier.mutation(api.pos.commands.linkTripStay.linkTripStay, {
      orderId: unlinked.orderId,
      tripBookingId: s.paidStayId,
    });
    expect((await s.getOrder(unlinked.orderId)).tripStay?.bookingId).toBe(s.paidStayId);

    // Unlinking clears tripBookingId.
    await s.cashier.mutation(api.pos.commands.linkTripStay.linkTripStay, {
      orderId: unlinked.orderId,
      tripBookingId: null,
    });
    expect((await s.getOrder(unlinked.orderId)).tripStay).toBeNull();
  });

  it('refunds a paid stay_addon line via refundLine without touching bookingRefunds or booking balances', async () => {
    const s = await setup();
    const { orderId, lineId } = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1, tripBookingId: s.paidStayId },
    });
    const draft = await s.getOrder(orderId);
    await s.owner.mutation(api.pos.commands.settleOrder.settleOrder, {
      orderId,
      idempotencyKey: 'pay-stay-addon-refund-1',
      expectedDue: draft.totals.due,
      expectedRevision: draft.order.revision,
      tenders: [{ method: 'cash', amount: draft.totals.due }],
    });

    const refund = await s.owner.mutation(api.pos.commands.refundLine.refundLine, {
      orderId,
      lineId,
      amount: 250_000,
      currency: 'THB',
      method: 'cash',
      reason: 'Guest cancelled celebration',
      idempotencyKey: 'refund-stay-addon-001',
    });
    expect(refund.replayed).toBe(false);
    expect(refund.refund.amount).toBe(250_000);

    const afterView = await s.getOrder(orderId);
    expect(afterView.fullyRefunded).toBe(true);
    expect(afterView.lines[0].remainingRefundableSatang).toBe(0);

    // Stay booking and bookingRefunds are completely untouched.
    const stay = await s.t.run((ctx) => ctx.db.get(s.paidStayId));
    expect(stay).toMatchObject({ amountPaid: 1_800_000, amountRefunded: 0, paymentStatus: 'paid' });
    const stayRefunds = await s.t.run((ctx) =>
      ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', (q) => q.eq('bookingId', s.paidStayId)).take(10),
    );
    expect(stayRefunds).toHaveLength(0);
  });

  it('lists both paid and unpaid live stays in listStayReferences and excludes cancelled stays', async () => {
    const s = await setup();
    const all = await s.cashier.query(api.pos.sourceReads.listStayReferences, {});
    const codes = all.map((row) => row.confirmationCode);
    expect(codes).toContain('CONF-2026-4KD7QM');
    expect(codes).toContain('CONF-2026-UNPAID');
    expect(codes).not.toContain('CONF-CANCELLED');

    const byCode = await s.cashier.query(api.pos.sourceReads.listStayReferences, { query: 'CONF-2026-4KD7QM' });
    expect(byCode).toHaveLength(1);
    expect(byCode[0]).toMatchObject({
      bookingId: s.paidStayId,
      name: 'Stay · Pool Villa',
      balanceOwed: 0,
    });
  });

  it('blocks vouchers on stay_addon orders, freezes exempt vatBase in payment attempts, and splits stay_addon off room orders', async () => {
    const s = await setup();
    const settings = resolveCommerceSettings(null);
    const terms = termsOf(settings);
    const voucherId = await s.t.run(async (ctx) => {
      await ctx.db.insert('commerceSettings', {
        key: 'default',
        ...settings,
        paymentsMode: 'attempts',
      });
      const dummyOrderId = await ctx.db.insert('orders', {
        status: 'paid',
        orderNumber: 9001,
        currency: 'THB',
        itemCount: 1,
        total: 500_000,
        due: 0,
        hasItems: true,
        revision: 1,
        createdBy: 'owner@example.com',
        createdAt: now,
        updatedAt: now,
      });
      const dummyLineId = await ctx.db.insert('orderLines', {
        orderId: dummyOrderId,
        kind: 'voucher',
        name: 'Gift voucher',
        unitPrice: 500_000,
        catalogUnitPrice: 500_000,
        currency: 'THB',
        qty: 1,
        createdAt: now,
      });
      return await ctx.db.insert('vouchers', {
        branchId: s.branchId,
        faceValue: 500_000,
        paidBalance: 500_000,
        goodwillBalance: 0,
        status: 'active',
        source: { kind: 'sale', orderId: dummyOrderId, lineId: dummyLineId },
        issuedExpiresAt: now + 86_400_000 * 30,
        effectiveExpiresAt: now + 86_400_000 * 30,
        settingsRevision: settings.revision,
        terms,
        revision: 1,
      });
    });

    const deviceKey = 'test-stay-addon-device-a';
    const tabKey = 'test-stay-addon-tab-aaaa';
    const ack = await s.owner.mutation(api.commerce.paymentCutover.acknowledge, {
      deviceKey,
      loadedMode: 'attempts',
      loadedRevision: 0,
    });
    const load = { tillId: ack.tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };

    const { orderId } = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1, tripBookingId: s.paidStayId },
    });
    const draft = await s.getOrder(orderId);

    // Attempting to spend a voucher on a stay_addon order is refused.
    const voucherTry = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId,
      expectedRevision: draft.order.revision,
      expectedDue: draft.totals.due,
      businessDate: '2026-12-14',
      customers: [],
      legs: [],
      vouchers: [{ voucherId, paid: draft.totals.due, goodwill: 0 }],
      clientKey: 'voucher-stay-addon-attempt',
      tillId: ack.tillId,
      tabKey,
      load,
    });
    expect(voucherTry).toMatchObject({ status: 'refused', code: 'voucher_not_allowed' });

    // Paying with cash via payment attempts succeeds and freezes vatBase === 0 for the exempt stay add-on.
    const started = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId,
      expectedRevision: draft.order.revision,
      expectedDue: draft.totals.due,
      businessDate: '2026-12-14',
      customers: [],
      legs: [{ key: 'cash-1', method: 'cash', amount: draft.totals.due }],
      vouchers: [],
      clientKey: 'cash-stay-addon-attempt',
      tillId: ack.tillId,
      tabKey,
      load,
    });
    expect(started.status).toBe('ready');
    if (started.status !== 'ready') throw new Error('expected ready');
    const armed = await s.owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, {
      attemptId: started.attempt.attemptId,
      tillId: ack.tillId,
      tabKey,
      load,
      ownerRevision: started.attempt.ownerRevision,
      legKey: 'cash-1',
    });
    expect(armed.status).toBe('instruct');
    const recorded = await s.owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, {
      attemptId: started.attempt.attemptId,
      tillId: ack.tillId,
      tabKey,
      ownerRevision: started.attempt.ownerRevision,
      legKey: 'cash-1',
      outcome: 'taken',
      received: draft.totals.due,
    });
    expect(recorded.status).toBe('recorded');
    const settled = await s.owner.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, {
      attemptId: started.attempt.attemptId,
      tillId: ack.tillId,
      tabKey,
      ownerRevision: started.attempt.ownerRevision,
    });
    expect(settled.status).toBe('settled');

    const paid = await s.getOrder(orderId);
    expect(paid.lines[0].saleSnapshot?.vatBase).toBe(0);
    expect(paid.totals).toMatchObject({ total: 250_000, vat: 0, vatExempt: 250_000 });

    // splitStayPayment: a stay_addon on a room order moves out to the Shop & spa bill, never riding on the stay payment.
    const stayOrder = await s.owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, {
      bookingId: s.unpaidStayId,
    });
    await s.owner.mutation(api.pos.commands.addItem.addItem, {
      orderId: stayOrder.orderId,
      item: { kind: 'stay_addon', stayAddOnId: s.bbqId, qty: 1 },
    });
    const beforeSplit = await s.getOrder(stayOrder.orderId);
    const split = await s.owner.mutation(api.pos.commands.splitStayPayment.splitStayPayment, {
      orderId: stayOrder.orderId,
      expectedRevision: beforeSplit.order.revision,
      clientKey: 'split-stay-addon-test-01',
    });
    expect(split.status).toBe('split');
    if (split.status !== 'split') throw new Error('expected split');
    const roomBill = await s.getOrder(split.roomOrderId);
    const shopBill = await s.getOrder(split.shopOrderId);
    expect(roomBill.lines.map((l) => l.kind)).toEqual(['booking']);
    expect(shopBill.lines.map((l) => l.kind)).toEqual(['stay_addon']);
  });
});
