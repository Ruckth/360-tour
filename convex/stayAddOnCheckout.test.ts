// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { resolveCommerceSettings, writeStockMovement } from './commerce/model';
import { termsOf } from './pos/private/paymentCommerce';
import { MAX_TRIP_STAY_ORDERS } from './pos/private/orderModel';
import { projectOrderSale } from './shared/tenderProjection';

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
      detail: 'per stay',
      staffNote: 'Sat 16 Jan',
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
    expect(paidView.order.tripBookingCode).toBe('CONF-2026-UNPAID');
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

    // Deleting the booking later still preserves the frozen tripBookingCode on the paid receipt.
    await s.t.run((ctx) => ctx.db.delete(s.unpaidStayId));
    const afterDelete = await s.getOrder(orderId);
    expect(afterDelete.tripStay).toBeNull();
    expect(afterDelete.order.tripBookingCode).toBe('CONF-2026-UNPAID');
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

  it('v2 settles a mixed stay_addon + spa order with an addon-only coupon, leaving spa untouched and freezing vat/vatExempt/vatBase/projectOrderSale', async () => {
    const s = await setup();
    const settings = resolveCommerceSettings(null);
    const serviceId = await s.t.run(async (ctx) => {
      await ctx.db.insert('commerceSettings', {
        key: 'default',
        ...settings,
        paymentsMode: 'attempts',
      });
      return await ctx.db.insert('services', {
        slug: 'thai-massage',
        name: 'Thai massage',
        description: '',
        category: 'Massage',
        durationMin: 60,
        bufferMin: 15,
        price: 100_000,
        currency: 'THB',
        staffIds: [],
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
    });

    // Save an active 10% coupon targeting ONLY 'addon' (never spa services).
    const { couponId } = await s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, {
      code: 'ADDON10',
      benefit: { kind: 'percent', percent: 1000 },
      scope: 'services',
      eligibleKinds: ['addon'],
    });
    await s.owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, {
      couponId,
      status: 'active',
    });

    const { orderId, lineId: bbqLineId } = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.bbqId, qty: 1, tripBookingId: s.paidStayId },
    });
    const { lineId: celeLineId } = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      orderId,
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1 },
    });
    const { lineId: spaLineId } = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      orderId,
      item: { kind: 'service', serviceId },
    });

    await s.owner.mutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon, { orderId, code: 'ADDON10' });
    const draft = await s.getOrder(orderId);

    // BBQ (150_000) gets 15_000 off → 135_000 (taxable); Celebration (250_000) gets 25_000 off → 225_000 (exempt); Spa (100_000) untouched (taxable).
    expect(draft.lines.find((l) => l._id === bbqLineId)?.couponDiscount).toBe(15_000);
    expect(draft.lines.find((l) => l._id === celeLineId)?.couponDiscount).toBe(25_000);
    expect(draft.lines.find((l) => l._id === spaLineId)?.couponDiscount).toBeUndefined();
    // Taxable base = 135_000 + 100_000 = 235_000; 7% included VAT = round(235_000 * 7 / 107) = 15_374.
    expect(draft.totals).toMatchObject({
      subtotal: 500_000,
      coupon: 40_000,
      total: 460_000,
      vat: 15_374,
      vatExempt: 225_000,
      due: 460_000,
    });

    const deviceKey = 'test-mixed-coupon-device';
    const tabKey = 'test-mixed-coupon-tab-01';
    const ack = await s.owner.mutation(api.commerce.paymentCutover.acknowledge, {
      deviceKey,
      loadedMode: 'attempts',
      loadedRevision: 0,
    });
    const load = { tillId: ack.tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };

    const started = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId,
      expectedRevision: draft.order.revision,
      expectedDue: draft.totals.due,
      businessDate: '2026-12-14',
      customers: [],
      legs: [{ key: 'cash-1', method: 'cash', amount: draft.totals.due }],
      vouchers: [],
      clientKey: 'mixed-addon-coupon-settle',
      tillId: ack.tillId,
      tabKey,
      load,
    });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    await s.owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, {
      attemptId: started.attempt.attemptId,
      tillId: ack.tillId,
      tabKey,
      load,
      ownerRevision: started.attempt.ownerRevision,
      legKey: 'cash-1',
    });
    await s.owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, {
      attemptId: started.attempt.attemptId,
      tillId: ack.tillId,
      tabKey,
      ownerRevision: started.attempt.ownerRevision,
      legKey: 'cash-1',
      outcome: 'taken',
      received: draft.totals.due,
    });
    const settled = await s.owner.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, {
      attemptId: started.attempt.attemptId,
      tillId: ack.tillId,
      tabKey,
      ownerRevision: started.attempt.ownerRevision,
    });
    expect(settled.status).toBe('settled');

    const paid = await s.getOrder(orderId);
    expect(paid.totals).toMatchObject({ total: 460_000, vat: 15_374, vatExempt: 225_000 });
    expect(paid.lines.find((l) => l._id === bbqLineId)?.saleSnapshot?.vatBase).toBe(135_000);
    expect(paid.lines.find((l) => l._id === celeLineId)?.saleSnapshot?.vatBase).toBe(0);
    expect(paid.lines.find((l) => l._id === spaLineId)?.saleSnapshot?.vatBase).toBe(100_000);

    const dbLines = await s.t.run((ctx) =>
      ctx.db.query('orderLines').withIndex('by_orderId', (q) => q.eq('orderId', orderId)).collect(),
    );
    expect(projectOrderSale(dbLines)).toMatchObject({
      saleValue: 460_000,
      vatBase: 235_000,
      vat: 15_374,
    });
  });

  it('releases per-stay units on both partial v2 returnItems and full refundLine refunds', async () => {
    const s = await setup();
    const settings = resolveCommerceSettings(null);
    const variantId = await s.t.run(async (ctx) => {
      await ctx.db.insert('commerceSettings', {
        key: 'default',
        ...settings,
        paymentsMode: 'attempts',
        saleSwitches: { ...settings.saleSwitches, products: 'everyone' },
      });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
      const productId = await ctx.db.insert('products', {
        categoryId, name: 'Sunscreen', status: 'active', vatProfile: 'standard', options: [], minPrice: 30_000, maxPrice: 30_000, variantCount: 1, sort: 0, revision: 0,
      });
      const vId = await ctx.db.insert('productVariants', {
        productId, label: 'SPF50', sku: 'SUN50', normalizedSku: 'sun50', productName: 'Sunscreen', productStatus: 'active', searchText: 'Sunscreen SPF50', price: 30_000, status: 'active', optionValueIds: [], revision: 0,
      });
      await writeStockMovement(ctx, {
        branchId: s.branchId,
        variantId: vId,
        delta: 10,
        kind: 'opening',
        actor: 'seed',
        sourceKey: 'opening-sunscreen-test',
      });
      return vId;
    });

    const deviceKey = 'test-return-release-dev';
    const tabKey = 'test-return-release-tab';
    const ack = await s.owner.mutation(api.commerce.paymentCutover.acknowledge, {
      deviceKey,
      loadedMode: 'attempts',
      loadedRevision: 0,
    });
    const load = { tillId: ack.tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };

    // Celebration set has limit: per_stay max 2. Put it on a commerce receipt (with a retail product) so v2 returnItems runs!
    const { orderId } = await s.owner.mutation(api.pos.retail.add, {
      branchId: s.branchId,
      variantId,
      quantity: 1,
      expectedPrice: 30_000,
      clientKey: 'retail-with-cele-01',
    });
    const { lineId } = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      orderId,
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 2, tripBookingId: s.paidStayId },
    });
    const draft = await s.getOrder(orderId);
    const started = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId,
      expectedRevision: draft.order.revision,
      expectedDue: draft.totals.due,
      businessDate: '2026-12-14',
      customers: [],
      legs: [{ key: 'cash-1', method: 'cash', amount: draft.totals.due }],
      vouchers: [],
      clientKey: 'return-release-settle',
      tillId: ack.tillId,
      tabKey,
      load,
    });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    await s.owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, {
      attemptId: started.attempt.attemptId, tillId: ack.tillId, tabKey, load, ownerRevision: started.attempt.ownerRevision, legKey: 'cash-1',
    });
    await s.owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, {
      attemptId: started.attempt.attemptId, tillId: ack.tillId, tabKey, ownerRevision: started.attempt.ownerRevision, legKey: 'cash-1', outcome: 'taken', received: draft.totals.due,
    });
    await s.owner.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, {
      attemptId: started.attempt.attemptId, tillId: ack.tillId, tabKey, ownerRevision: started.attempt.ownerRevision,
    });

    // At max 2: cannot add another unit to paidStayId.
    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1, tripBookingId: s.paidStayId },
      }),
    ).rejects.toThrow('At most 2 of Celebration set');

    // Partially return 1 unit of the exempt Celebration set via v2 returnItems.
    const paid = await s.getOrder(orderId);
    const authorized = await s.owner.mutation(api.pos.commands.returnItems.authorize, {
      orderId,
      tillId: ack.tillId,
      reason: 'Only needed one',
      clientKey: 'partial-return-cele-1',
      expectedRevision: paid.order.revision,
      expectedCorrectionRevision: paid.paymentRecord.correctionRevision,
      parts: [{ kind: 'line', lineId, units: 1 }],
    });
    if (authorized.status !== 'authorized') throw new Error(JSON.stringify(authorized));
    await s.owner.mutation(api.pos.commands.returnItems.recordPayout, {
      returnId: authorized.returnId,
      tillId: ack.tillId,
      operatorRevision: authorized.operatorRevision,
      destinationKey: authorized.claims[0].key,
      outcome: 'given',
    });

    // 1 unit is now released: usage reports 1, adding 1 succeeds, adding 2 refuses.
    const usage = await s.cashier.query(api.pos.sourceReads.stayAddOnUsage, { tripBookingId: s.paidStayId });
    expect(usage).toEqual([{ stayAddOnId: s.celebrationId, qty: 1 }]);
    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 2, tripBookingId: s.paidStayId },
      }),
    ).rejects.toThrow('At most 2 of Celebration set');
    const oneMore = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1, tripBookingId: s.paidStayId },
    });
    expect(oneMore.lineId).toBeTruthy();

    // Direct-settle an Extra bed (max 1) on paidStayId, then refund in full via refundLine -> releases unit!
    await s.t.run(async (ctx) => {
      const doc = await ctx.db.query('commerceSettings').withIndex('by_key', (q) => q.eq('key', 'default')).unique();
      if (doc) await ctx.db.patch(doc._id, { paymentsMode: 'direct' });
    });
    const bedOrder = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.paidStayId },
    });
    const bedDraft = await s.getOrder(bedOrder.orderId);
    await s.owner.mutation(api.pos.commands.settleOrder.settleOrder, {
      orderId: bedOrder.orderId,
      idempotencyKey: 'bed-direct-settle-01',
      expectedDue: bedDraft.totals.due,
      expectedRevision: bedDraft.order.revision,
      tenders: [{ method: 'cash', amount: bedDraft.totals.due }],
    });
    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.paidStayId },
      }),
    ).rejects.toThrow('At most 1 of Extra bed');

    await s.owner.mutation(api.pos.commands.refundLine.refundLine, {
      orderId: bedOrder.orderId,
      lineId: bedOrder.lineId,
      amount: 80_000,
      currency: 'THB',
      method: 'cash',
      reason: 'Guest cancelled bed',
      idempotencyKey: 'refund-bed-release-01',
    });

    // Full refund via refundLine released the unit, so a new Extra bed can now be added!
    const replacement = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.paidStayId },
    });
    expect(replacement.lineId).toBeTruthy();
  });

  it('blocks restoring a discarded order that exceeds per-stay limits or references a cancelled stay', async () => {
    const s = await setup();

    // Order 1 takes the single Extra bed on paidStayId, then is discarded.
    const first = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.paidStayId },
    });
    const firstView = await s.getOrder(first.orderId);
    await s.owner.mutation(api.pos.commands.discardOrder.discardOrder, {
      orderId: first.orderId,
      expectedRevision: firstView.order.revision,
      idempotencyKey: 'discard-extra-bed-01',
      reason: 'Hold',
    });

    // Order 2 takes the single Extra bed on paidStayId (succeeds because Order 1 is discarded).
    await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.paidStayId },
    });

    // restoreCheck flags a blocking conflict, and restoreOrder refuses!
    const check = await s.owner.query(api.pos.orders.restoreCheck, { orderId: first.orderId });
    expect(check?.blocking).toBe(1);
    expect(check?.rowsLeft).toBe(0);
    expect(check?.conflicts[0]).toMatchObject({ blocking: true, lineId: first.lineId });

    const discardedFirst = await s.getOrder(first.orderId);
    await expect(
      s.owner.mutation(api.pos.commands.restoreOrder.restoreOrder, {
        orderId: first.orderId,
        expectedRevision: discardedFirst.order.revision,
        idempotencyKey: 'restore-extra-bed-blocked',
      }),
    ).rejects.toThrow('At most 1 of Extra bed');

    // Now test restoring a discarded order whose linked stay was cancelled meanwhile.
    const bbqOrder = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.bbqId, qty: 1, tripBookingId: s.unpaidStayId },
    });
    const bbqView = await s.getOrder(bbqOrder.orderId);
    await s.owner.mutation(api.pos.commands.discardOrder.discardOrder, {
      orderId: bbqOrder.orderId,
      expectedRevision: bbqView.order.revision,
      idempotencyKey: 'discard-bbq-stay-01',
      reason: 'Hold',
    });
    await s.t.run((ctx) => ctx.db.patch(s.unpaidStayId, { status: 'cancelled' }));

    const cancelledCheck = await s.owner.query(api.pos.orders.restoreCheck, { orderId: bbqOrder.orderId });
    expect(cancelledCheck?.blocking).toBe(1);
    expect(cancelledCheck?.rowsLeft).toBe(0);
    const discardedBbq = await s.getOrder(bbqOrder.orderId);
    await expect(
      s.owner.mutation(api.pos.commands.restoreOrder.restoreOrder, {
        orderId: bbqOrder.orderId,
        expectedRevision: discardedBbq.order.revision,
        idempotencyKey: 'restore-cancelled-stay-01',
        removeConflictingRows: true,
      }),
    ).rejects.toThrow('linked stay was cancelled');
  });

  it('refuses linking/adding against a cancelled stay and re-checks limits & stay status at direct and v2 payment', async () => {
    const s = await setup();

    // Linking to a cancelled stay is refused.
    const { orderId } = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.bbqId, qty: 1 },
    });
    await expect(
      s.cashier.mutation(api.pos.commands.linkTripStay.linkTripStay, {
        orderId,
        tripBookingId: s.cancelledStayId,
      }),
    ).rejects.toThrow('cancelled');

    // Order linked to a live stay; stay is then cancelled -> adding another stay_addon is refused.
    const linked = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.bbqId, qty: 1, tripBookingId: s.unpaidStayId },
    });
    await s.t.run((ctx) => ctx.db.patch(s.unpaidStayId, { status: 'cancelled' }));
    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        orderId: linked.orderId,
        item: { kind: 'stay_addon', stayAddOnId: s.bbqId, qty: 1 },
      }),
    ).rejects.toThrow('cancelled');

    // Direct settlement refuses when the linked stay is cancelled.
    const linkedDraft = await s.getOrder(linked.orderId);
    await expect(
      s.owner.mutation(api.pos.commands.settleOrder.settleOrder, {
        orderId: linked.orderId,
        idempotencyKey: 'direct-pay-cancelled-stay',
        expectedDue: linkedDraft.totals.due,
        expectedRevision: linkedDraft.order.revision,
        tenders: [{ method: 'cash', amount: linkedDraft.totals.due }],
      }),
    ).rejects.toThrow('cancelled');

    // Reopen unpaidStayId and switch to v2 attempts to test checkPaymentCart re-checking limits & cancelled stays.
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.unpaidStayId, { status: 'confirmed' });
      const settings = resolveCommerceSettings(null);
      await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts' });
    });
    const deviceKey = 'test-pay-recheck-dev';
    const tabKey = 'test-pay-recheck-tab';
    const ack = await s.owner.mutation(api.commerce.paymentCutover.acknowledge, {
      deviceKey,
      loadedMode: 'attempts',
      loadedRevision: 0,
    });
    const load = { tillId: ack.tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };

    // Order A takes Extra bed (max 1) on paidStayId. Simulate a concurrent order bypassing draft limit in DB so limit is exceeded at pay time.
    const bedA = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.paidStayId },
    });
    await s.t.run(async (ctx) => {
      const competingOrderId = await ctx.db.insert('orders', {
        status: 'paid',
        orderNumber: 9100,
        tripBookingId: s.paidStayId,
        currency: 'THB',
        itemCount: 1,
        total: 80_000,
        due: 0,
        hasItems: true,
        revision: 1,
        createdBy: 'owner@example.com',
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert('orderLines', {
        orderId: competingOrderId,
        kind: 'stay_addon',
        stayAddOnId: s.extraBedId,
        vatProfile: 'standard',
        name: 'Extra bed',
        detail: 'per night',
        unitPrice: 80_000,
        catalogUnitPrice: 80_000,
        currency: 'THB',
        qty: 1,
        createdAt: now,
      });
    });

    const bedDraft = await s.getOrder(bedA.orderId);
    const overLimitPay = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId: bedA.orderId,
      expectedRevision: bedDraft.order.revision,
      expectedDue: bedDraft.totals.due,
      businessDate: '2026-12-14',
      customers: [],
      legs: [{ key: 'cash-1', method: 'cash', amount: bedDraft.totals.due }],
      vouchers: [],
      clientKey: 'recheck-limit-exceeded',
      tillId: ack.tillId,
      tabKey,
      load,
    });
    expect(overLimitPay).toMatchObject({ status: 'refused', code: 'stay_addon_limit' });

    // v2 checkPaymentCart also refuses when linked stay is cancelled before payment.
    await s.t.run((ctx) => ctx.db.patch(s.unpaidStayId, { status: 'cancelled' }));
    const cancelledPay = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId: linked.orderId,
      expectedRevision: linkedDraft.order.revision,
      expectedDue: linkedDraft.totals.due,
      businessDate: '2026-12-14',
      customers: [],
      legs: [{ key: 'cash-1', method: 'cash', amount: linkedDraft.totals.due }],
      vouchers: [],
      clientKey: 'recheck-cancelled-stay',
      tillId: ack.tillId,
      tabKey,
      load,
    });
    expect(cancelledPay).toMatchObject({ status: 'refused', code: 'trip_stay_cancelled' });
  });

  it('refuses switching stay link from stay A to stay B at a different villa when add-on is restricted to selected villas', async () => {
    const s = await setup();
    // Extra bed is restricted to Pool Villa (paidStayId). Link to Pool Villa first, then attempt switching to Garden Villa (unpaidStayId).
    const { orderId } = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.extraBedId, qty: 1, tripBookingId: s.paidStayId },
    });
    await expect(
      s.cashier.mutation(api.pos.commands.linkTripStay.linkTripStay, {
        orderId,
        tripBookingId: s.unpaidStayId,
      }),
    ).rejects.toThrow('not offered for this villa');
    // Original stay link remains unchanged.
    expect((await s.getOrder(orderId)).order.tripBookingId).toBe(s.paidStayId);
  });

  it('allows two qty-1 rows against max: 2 and refuses a third row, and blocks cashier overrideLinePrice without customPrice', async () => {
    const s = await setup();
    // Celebration set has per_stay max: 2. Test both unlinked (propertyId === undefined) and linked.
    const r1 = await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1 },
    });
    await s.cashier.mutation(api.pos.commands.addItem.addItem, {
      orderId: r1.orderId,
      item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1 },
    });
    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        orderId: r1.orderId,
        item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1 },
      }),
    ).rejects.toThrow('At most 2 of Celebration set');

    // Cashier without customPrice permission trying overrideLinePrice on a stay_addon is refused!
    await expect(
      s.cashier.mutation(api.pos.commands.overrideLinePrice.overrideLinePrice, {
        lineId: r1.lineId,
        price: 100_000,
        note: 'VIP discount',
      }),
    ).rejects.toMatchObject({ data: expect.objectContaining({ code: 'NEEDS_APPROVAL', kind: 'customPrice' }) });
  });

  it('preserves voucher spend on villa_menu orders without stay_addon and refuses linkTripStay unlink/relink when guestSource is present', async () => {
    const s = await setup();
    const settings = resolveCommerceSettings(null);
    const terms = termsOf(settings);
    const { voucherId, villaMenuOrderId } = await s.t.run(async (ctx) => {
      await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts' });
      const dummyOrderId = await ctx.db.insert('orders', {
        status: 'paid',
        orderNumber: 9200,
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
      const vId = await ctx.db.insert('vouchers', {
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
      const orderId = await ctx.db.insert('orders', {
        status: 'draft',
        orderNumber: 9201,
        saleOrigin: 'guest_villa_menu',
        guestSource: { kind: 'villa_menu', tripBookingId: s.paidStayId },
        tripBookingId: s.paidStayId,
        currency: 'THB',
        itemCount: 1,
        total: 50_000,
        due: 50_000,
        hasItems: true,
        revision: 1,
        createdBy: 'guest@example.com',
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert('orderLines', {
        orderId,
        kind: 'extra',
        name: 'Room service pad thai',
        unitPrice: 50_000,
        catalogUnitPrice: 50_000,
        currency: 'THB',
        qty: 1,
        createdAt: now,
      });
      return { voucherId: vId, villaMenuOrderId: orderId };
    });

    // Unlink and relink on a guestSource order are both refused!
    await expect(
      s.owner.mutation(api.pos.commands.linkTripStay.linkTripStay, {
        orderId: villaMenuOrderId,
        tripBookingId: null,
      }),
    ).rejects.toThrow('fixed to its stay');
    await expect(
      s.owner.mutation(api.pos.commands.linkTripStay.linkTripStay, {
        orderId: villaMenuOrderId,
        tripBookingId: s.unpaidStayId,
      }),
    ).rejects.toThrow('fixed to its stay');

    // Voucher spend on this villa_menu order (which has tripBookingId but NO stay_addon row) is ALLOWED!
    const deviceKey = 'test-villa-menu-voucher';
    const tabKey = 'test-villa-menu-tab-01';
    const ack = await s.owner.mutation(api.commerce.paymentCutover.acknowledge, {
      deviceKey,
      loadedMode: 'attempts',
      loadedRevision: 0,
    });
    const load = { tillId: ack.tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };
    const view = await s.getOrder(villaMenuOrderId);
    const started = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId: villaMenuOrderId,
      expectedRevision: view.order.revision,
      expectedDue: view.totals.due,
      businessDate: '2026-12-14',
      customers: [],
      legs: [],
      vouchers: [{ voucherId, paid: 50_000, goodwill: 0 }],
      clientKey: 'villa-menu-voucher-ok',
      tillId: ack.tillId,
      tabKey,
      load,
    });
    expect(started.status).toBe('ready');

    // Even if the guest's stay is cancelled, a villa-menu order with no stay_addon rows can still be
    // paid via startPaymentAttempt and restored if discarded.
    const cancelledStayOrderId = await s.t.run(async (ctx) => {
      const orderId = await ctx.db.insert('orders', {
        status: 'draft',
        orderNumber: 9012,
        tripBookingId: s.cancelledStayId,
        guestSource: { kind: 'villa_menu', tripBookingId: s.cancelledStayId },
        currency: 'THB',
        itemCount: 1,
        total: 50_000,
        due: 50_000,
        hasItems: true,
        revision: 1,
        createdBy: 'owner@example.com',
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert('orderLines', {
        orderId,
        kind: 'extra',
        name: 'Pad Thai',
        unitPrice: 50_000,
        catalogUnitPrice: 50_000,
        qty: 1,
        currency: 'THB',
        createdAt: now,
      });
      return orderId;
    });
    await s.owner.mutation(api.pos.commands.discardOrder.discardOrder, {
      orderId: cancelledStayOrderId,
      expectedRevision: 1,
      idempotencyKey: 'discard-villa-menu-cancelled-stay',
      reason: 'Guest asked to hold',
    });
    const restorePreview = await s.owner.query(api.pos.orders.restoreCheck, { orderId: cancelledStayOrderId });
    expect(restorePreview?.blocking).toBe(0);
    await s.owner.mutation(api.pos.commands.restoreOrder.restoreOrder, {
      orderId: cancelledStayOrderId,
      expectedRevision: restorePreview!.revision,
      idempotencyKey: 'restore-villa-menu-cancelled-stay',
    });
    const restoredView = await s.getOrder(cancelledStayOrderId);
    const paidAttempt = await s.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId: cancelledStayOrderId,
      expectedRevision: restoredView.order.revision,
      expectedDue: restoredView.totals.due,
      businessDate: '2026-12-14',
      customers: [],
      legs: [{ key: 'cash-1', method: 'cash', amount: restoredView.totals.due }],
      vouchers: [],
      clientKey: 'villa-menu-cancelled-stay-pay',
      tillId: ack.tillId,
      tabKey,
      load,
    });
    expect(paidAttempt.status).toBe('ready');
  });

  it('refuses explicitly instead of silently truncating when a stay has more than MAX_TRIP_STAY_ORDERS paid orders', async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i <= MAX_TRIP_STAY_ORDERS; i++) {
        await ctx.db.insert('orders', {
          status: 'paid',
          orderNumber: 9500 + i,
          tripBookingId: s.paidStayId,
          currency: 'THB',
          itemCount: 1,
          total: 10_000,
          due: 0,
          hasItems: true,
          revision: 1,
          createdBy: 'owner@example.com',
          createdAt: now + i,
          updatedAt: now + i,
        });
      }
    });

    await expect(
      s.cashier.mutation(api.pos.commands.addItem.addItem, {
        item: { kind: 'stay_addon', stayAddOnId: s.celebrationId, qty: 1, tripBookingId: s.paidStayId },
      }),
    ).rejects.toThrow('Too many orders on this stay');
  });

  it('prioritizes in-house stays before upcoming arriving stays in listStayReferences when search is empty', async () => {
    const s = await setup();
    // `now` is 2026-12-14 (Bangkok). paidStayId is 2027-01-14, unpaidStayId is 2027-01-20.
    // Insert an in-house stay (2026-12-13 -> 2026-12-16) and a past stay (2026-11-01 -> 2026-11-03).
    await s.t.run(async (ctx) => {
      await ctx.db.insert('bookings', {
        propertyId: s.poolVillaId,
        guestName: 'In House Guest',
        guestPhone: '+66811112222',
        guestPhoneDigits: '66811112222',
        checkIn: '2026-12-13',
        checkOut: '2026-12-16',
        stayStatus: 'checked_in',
        guests: 2,
        nights: 3,
        subtotal: 1_800_000,
        discountAmount: 0,
        total: 1_800_000,
        amountPaid: 1_800_000,
        amountRefunded: 0,
        currency: 'THB',
        paymentStatus: 'paid',
        confirmationCode: 'CONF-IN-HOUSE',
        accessToken: 'test-in-house',
        status: 'confirmed',
        createdAt: now - 1000,
      });
      await ctx.db.insert('bookings', {
        propertyId: s.gardenVillaId,
        guestName: 'Past Guest',
        guestPhone: '+66833334444',
        guestPhoneDigits: '66833334444',
        checkIn: '2026-11-01',
        checkOut: '2026-11-03',
        guests: 2,
        nights: 2,
        subtotal: 900_000,
        discountAmount: 0,
        total: 900_000,
        amountPaid: 900_000,
        amountRefunded: 0,
        currency: 'THB',
        paymentStatus: 'paid',
        confirmationCode: 'CONF-PAST',
        accessToken: 'test-past',
        status: 'confirmed',
        createdAt: now + 9999,
      });
    });

    const stays = await s.cashier.query(api.pos.sourceReads.listStayReferences, {});
    const codes = stays.map((row) => row.confirmationCode);
    // In-house first, then upcoming in checkIn order, then past last.
    expect(codes.indexOf('CONF-IN-HOUSE')).toBe(0);
    expect(codes.indexOf('CONF-2026-4KD7QM')).toBeLessThan(codes.indexOf('CONF-2026-UNPAID'));
    expect(codes.indexOf('CONF-2026-UNPAID')).toBeLessThan(codes.indexOf('CONF-PAST'));
  });
});
