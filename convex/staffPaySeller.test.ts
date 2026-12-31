// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { holdForTransferCheck } from './testing/transferCheck.test-support';
import { resolveCommerceSettings, writeStockMovement } from './commerce/model';
import { resortTodayIso } from './shared/time';
import { fillDefaultSellers, finishPaidOrder, type GuestSaleSource, type PaymentActor } from './pos/private/finalizeOrderPayment';
import { reserveOnlineAttempt } from './pos/private/onlinePayment';
import { takePayment } from './testing/takePayment.test-support';

const modules = import.meta.glob('./**/*.ts');
const now = Date.parse('2026-12-16T03:00:00Z');
const refusal = (code: string) => ({ data: expect.objectContaining({ code }) });

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Owner, manager and cashier; Bee is linked to the cashier's login, Kanya to nobody, Old Hand archived. */
async function setup({ on = true } = {}) {
  vi.stubEnv('STAFF_PAY_ENABLED', on ? 'true' : 'false');
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
  const branchId = await owner.run(ctx => seedTestBranch(ctx));
  const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
  const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
  for (const [email, role, client] of [['manager@example.com', 'manager', manager], ['cashier@example.com', 'cashier', cashier]] as const) {
    await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [branchId] });
    await client.mutation(api.auth.staffAccess.claimInvite, {});
  }
  const person = (name: string, status: 'active' | 'archived' = 'active') => t.run(ctx => ctx.db.insert('staff', {
    name, role: 'Therapist', color: '#336699', workingHours: [], breaks: [], status, createdAt: now, updatedAt: now,
  }));
  const bee = await person('Bee Sukjai');
  const kanya = await person('Kanya');
  const oldHand = await person('Old Hand', 'archived');
  await owner.mutation(api.services.intake.setFulfillmentAccount, { staffId: bee, email: 'cashier@example.com' });
  const { serviceId, addOnId } = await t.run(async ctx => ({
    serviceId: await ctx.db.insert('services', {
      slug: 'massage', name: 'Massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0,
      price: 100000, currency: 'THB', staffIds: [], status: 'active', createdAt: now, updatedAt: now,
    }),
    addOnId: await ctx.db.insert('stayAddOns', {
      name: 'BBQ set', description: '', price: 150000, currency: 'THB', chargeUnit: 'per_evening', vatProfile: 'standard',
      noticeHours: 0, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [], requiresConfirmation: false,
      questionPreferences: {}, status: 'active', revision: 1, createdAt: now, updatedAt: now,
    }),
  }));
  const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const line = (lineId: Id<'orderLines'>) => t.run(ctx => ctx.db.get(lineId)) as Promise<Doc<'orderLines'>>;
  /** A draft with a walk-in service, a stay add-on and a custom extra. */
  const draft = async () => {
    const service = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
    const addOn = await owner.mutation(api.pos.commands.addItem.addItem, { orderId: service.orderId, item: { kind: 'stay_addon', stayAddOnId: addOnId, qty: 1 } });
    const extra = await owner.mutation(api.pos.commands.addItem.addItem, { orderId: service.orderId, item: { kind: 'extra', name: 'Towel', price: 10000 } });
    return { orderId: service.orderId, serviceLine: service.lineId, addOnLine: addOn.lineId, extraLine: extra.lineId };
  };
  const pay = async (client: typeof owner, orderId: Id<'orders'>) => {
    const current = await view(orderId);
    return takePayment(client, {
      orderId, idempotencyKey: `pay:${orderId}`, expectedDue: current.totals.due, expectedRevision: current.order.revision,
      tenders: [{ method: 'cash', amount: current.totals.due }],
    });
  };
  const history = (orderId: Id<'orders'>) => owner.query(api.pos.orders.orderHistory, { orderId, paginationOpts: { numItems: 20, cursor: null } });
  const corrections = (orderId: Id<'orders'>) => owner.query(api.pos.orderHistoryPages.corrections, { orderId, paginationOpts: { numItems: 20, cursor: null } });
  const sellerRows = (orderId: Id<'orders'>) => t.run(ctx => ctx.db.query('orderCorrections')
    .withIndex('by_orderId_and_sellerAfter_and_sequence', q => q.eq('orderId', orderId)).collect());
  return { t, owner, manager, cashier, bee, kanya, oldHand, branchId, view, line, draft, pay, history, corrections, sellerRows };
}

describe('staff pay seller, switch on', () => {
  it('credits the sold rows to the paying cashier’s linked person; services and plain extras get none', async () => {
    const s = await setup();
    const { orderId, serviceLine, addOnLine, extraLine } = await s.draft();
    await s.pay(s.cashier, orderId);
    expect((await s.line(addOnLine)).sellerId).toBe(s.bee);
    expect((await s.line(serviceLine)).sellerId).toBeUndefined();
    expect((await s.line(extraLine)).sellerId).toBeUndefined();
    expect(await s.view(orderId)).toMatchObject({
      sellerEnabled: true, sellers: { [s.bee]: { id: s.bee, name: 'Bee Sukjai', color: '#336699' } },
    });
  });

  it('leaves sold rows without a seller when the payer is linked to nobody', async () => {
    const s = await setup();
    const { orderId, addOnLine } = await s.draft();
    await s.pay(s.manager, orderId);
    expect((await s.line(addOnLine)).sellerId).toBeUndefined();
    expect((await s.view(orderId)).sellers).toEqual({});
  });

  it('defaults every sold kind (product, package, voucher, top-up, membership, stay add-on) and nothing else', async () => {
    const s = await setup();
    const { orderId } = await s.draft();
    const lines = await s.t.run(async ctx => {
      const planId = await ctx.db.insert('membershipPlans', { name: 'Gold', price: 300000, durationMonths: 12, discountPercent: 1000, categories: ['services'], createdAt: now, createdBy: 'owner@example.com', updatedAt: now });
      const base = { orderId, name: 'Row', unitPrice: 1000, catalogUnitPrice: 1000, currency: 'THB', qty: 1, createdAt: now };
      const rows = [
        { ...base, kind: 'product' as const }, { ...base, kind: 'package' as const }, { ...base, kind: 'voucher' as const },
        { ...base, kind: 'voucher' as const, topUp: true as const }, { ...base, kind: 'extra' as const, membershipPlanId: planId },
        { ...base, kind: 'stay_addon' as const }, { ...base, kind: 'product' as const, sellerId: s.kanya },
        { ...base, kind: 'service' as const }, { ...base, kind: 'room' as const }, { ...base, kind: 'booking' as const },
        { ...base, kind: 'appointment' as const }, { ...base, kind: 'extra' as const },
        { ...base, kind: 'extra' as const, fee: { kind: 'no_show' as const, by: 'owner@example.com', at: now } },
      ];
      const ids = [];
      for (const row of rows) ids.push(await ctx.db.insert('orderLines', row));
      const docs = (await Promise.all(ids.map(id => ctx.db.get(id)))) as Doc<'orderLines'>[];
      await fillDefaultSellers(ctx, docs, { email: 'system:stripe' });
      await fillDefaultSellers(ctx, docs, { tokenIdentifier: 'issuer|manager' });
      expect(docs.map(doc => doc.sellerId)).toEqual(docs.map((_, i) => i === 6 ? s.kanya : undefined));
      // A second grant for the same email never throws inside a payment: the first one is read.
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'cashier@example.com')).first())!;
      const { _id, _creationTime, ...copy } = grant;
      void _id; void _creationTime;
      await ctx.db.insert('staffGrants', { ...copy, tokenIdentifier: 'issuer|someone-else' });
      await fillDefaultSellers(ctx, docs, { email: 'Cashier@Example.com' });
      return await Promise.all(ids.map(id => ctx.db.get(id)));
    });
    expect(lines.map(row => row?.sellerId)).toEqual([
      s.bee, s.bee, s.bee, s.bee, s.bee, s.bee, s.kanya,
      undefined, undefined, undefined, undefined, undefined, undefined,
    ]);
  });

  it('keeps a seller chosen at the till, logs it like other row edits, and null clears it back to the default', async () => {
    const s = await setup();
    const { orderId, addOnLine } = await s.draft();
    await s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.kanya });
    await s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: null });
    expect((await s.line(addOnLine)).sellerId).toBeUndefined();
    await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.kanya });
    const changes = (await s.history(orderId)).page.filter(entry => entry.kind === 'line_updated');
    expect(changes[0]).toMatchObject({ before: { lineId: addOnLine }, after: { lineId: addOnLine, sellerId: s.kanya } });
    expect(changes[0].before).not.toHaveProperty('sellerId');
    await s.pay(s.cashier, orderId);
    expect((await s.line(addOnLine)).sellerId).toBe(s.kanya);
  });

  it('refuses a seller on a service row, an archived person, and any row of a paid order', async () => {
    const s = await setup();
    const { orderId, serviceLine, addOnLine } = await s.draft();
    await expect(s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: serviceLine, sellerId: s.bee })).rejects.toMatchObject(refusal('NOT_SELLER_LINE'));
    await expect(s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.oldHand })).rejects.toMatchObject(refusal('STAFF_NOT_ACTIVE'));
    await s.pay(s.cashier, orderId);
    await expect(s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.kanya })).rejects.toThrow('already paid');
  });

  it('adds a scanned unit to a row only when nobody was credited for that row', async () => {
    const s = await setup();
    const variantId = await s.t.run(async ctx => {
      const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
      const productId = await ctx.db.insert('products', { categoryId, name: 'Travel pouch', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: 0, revision: 0 });
      const variantId = await ctx.db.insert('productVariants', { productId, label: 'Blue', sku: 'POUCH', normalizedSku: 'pouch', productName: 'Travel pouch', productStatus: 'active', searchText: 'Travel pouch Blue POUCH', price: 30000, status: 'active', optionValueIds: [], revision: 0 });
      const settings = resolveCommerceSettings(null);
      await ctx.db.insert('commerceSettings', { key: 'default', ...settings, saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
      await writeStockMovement(ctx, { branchId: s.branchId, variantId, delta: 10, kind: 'opening', actor: 'seed', sourceKey: 'seller-opening' });
      return variantId;
    });
    const add = (clientKey: string, orderId?: Id<'orders'>) => s.owner.mutation(api.pos.retail.add, {
      branchId: s.branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey, ...(orderId ? { orderId } : {}),
    });
    const first = await add('seller-retail-0001');
    expect((await add('seller-retail-0002', first.orderId)).lineId).toBe(first.lineId);
    await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: first.lineId, sellerId: s.kanya });
    const next = await add('seller-retail-0003', first.orderId);
    expect(next.lineId).not.toBe(first.lineId);
    expect(await s.line(first.lineId)).toMatchObject({ qty: 2, sellerId: s.kanya });
    expect(await s.line(next.lineId)).toMatchObject({ qty: 1 });
    expect((await s.line(next.lineId)).sellerId).toBeUndefined();
  });

  it('tells the till whether sellers are on and who the signed-in person is', async () => {
    const s = await setup();
    expect(await s.cashier.query(api.pos.catalog.stableCatalog, {})).toMatchObject({ sellerEnabled: true, viewerStaffId: s.bee });
    expect(await s.manager.query(api.pos.catalog.stableCatalog, {})).toMatchObject({ sellerEnabled: true, viewerStaffId: null });
  });
});

describe('changePaidSeller', () => {
  it('lets a manager change a paid row’s seller with a reason, as a correction; a cashier is refused; the key replays', async () => {
    const s = await setup();
    const { orderId, addOnLine } = await s.draft();
    await s.pay(s.cashier, orderId);
    const args = { orderId, lineId: addOnLine, expectedSellerId: s.bee, sellerId: s.kanya, reason: '  Shared sale  ', idempotencyKey: 'seller-change-0001' };
    await expect(s.cashier.mutation(api.pos.commands.changePaidSeller.changePaidSeller, args)).rejects.toThrow('Not authorized');
    // A manager who opened the row before someone else changed it is refused, and nothing is written.
    await expect(s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, { ...args, expectedSellerId: null, idempotencyKey: 'seller-stale-0001' }))
      .rejects.toMatchObject({ data: { code: 'SELLER_CHANGED', message: 'Who sold this changed since you opened it. Check the bill and try again.' } });
    expect(await s.sellerRows(orderId)).toEqual([]);
    expect(await s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, args)).toEqual({ replayed: false });
    expect(await s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, args)).toEqual({ replayed: true });
    expect((await s.line(addOnLine)).sellerId).toBe(s.kanya);
    // It moves no money: the money revision an open refund or return checks stays put, and it is no payment correction.
    const order = await s.view(orderId);
    expect(order.paymentRecord.correctionRevision).toBe(0);
    expect(order.corrections).toEqual([]);
    expect((await s.corrections(orderId)).page).toEqual([]);
    expect(order.sellers).toMatchObject({ [s.kanya]: { name: 'Kanya' } });
    expect(await s.sellerRows(orderId)).toEqual([expect.objectContaining({
      kind: 'seller', sequence: 0, lineId: addOnLine, sellerBefore: s.bee, sellerAfter: s.kanya, reason: 'Shared sale', actor: 'manager@example.com',
    })]);
    expect((await s.history(orderId)).page[0]).toMatchObject({
      kind: 'seller_changed', actor: 'manager@example.com', reason: 'Shared sale',
      before: { seller: 'Bee Sukjai' }, after: { seller: 'Kanya' },
    });
    // The same key for another person is someone else's attempt.
    await expect(s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, { ...args, sellerId: s.bee })).rejects.toMatchObject(refusal('CORRECTION_KEY_REUSED'));
    await expect(s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, { ...args, expectedSellerId: null })).rejects.toMatchObject(refusal('CORRECTION_KEY_REUSED'));
    await expect(s.owner.mutation(api.pos.commands.changePaidSeller.changePaidSeller, { ...args, expectedSellerId: s.kanya, idempotencyKey: 'seller-change-0002' })).rejects.toMatchObject(refusal('SELLER_UNCHANGED'));
  });

  it('keeps payment corrections in sequence when a seller also changes', async () => {
    const s = await setup();
    const { orderId, addOnLine } = await s.draft();
    await s.pay(s.cashier, orderId);
    await s.t.run(async ctx => {
      for (const sequence of [1, 2]) {
        await ctx.db.insert('orderCorrections', {
          orderId, sequence, kind: 'amended', actor: 'manager@example.com', reason: 'Payment review',
          recordedAt: Date.now(), idempotencyKey: `payment-change-${sequence}`,
        });
      }
      await ctx.db.patch(orderId, { correctionRevision: 2 });
    });
    await s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, {
      orderId, lineId: addOnLine, expectedSellerId: s.bee, sellerId: s.kanya, reason: 'Shared sale', idempotencyKey: 'seller-mixed-0001',
    });
    expect((await s.view(orderId)).corrections.map(row => row.sequence)).toEqual([2, 1]);
    expect((await s.corrections(orderId)).page.map(row => row.sequence)).toEqual([2, 1]);
  });

  it('names a missing seller as none and refuses bad requests without writing', async () => {
    const s = await setup();
    const { orderId, serviceLine, addOnLine } = await s.draft();
    const change = (patch: Partial<{ orderId: Id<'orders'>; lineId: Id<'orderLines'>; sellerId: Id<'staff'>; reason: string }>, key: string) =>
      s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, { orderId, lineId: addOnLine, expectedSellerId: null, sellerId: s.kanya, reason: 'Wrong person', idempotencyKey: key, ...patch });
    await expect(change({}, 'seller-draft-0001')).rejects.toMatchObject(refusal('ORDER_NOT_PAID'));
    await s.pay(s.manager, orderId);
    await expect(change({ lineId: serviceLine }, 'seller-service-01')).rejects.toMatchObject(refusal('NOT_SELLER_LINE'));
    await expect(change({ sellerId: s.oldHand }, 'seller-archived-1')).rejects.toMatchObject(refusal('STAFF_NOT_ACTIVE'));
    await expect(change({ reason: '   ' }, 'seller-reason-001')).rejects.toMatchObject(refusal('INVALID_REASON'));
    await expect(change({ reason: 'x'.repeat(301) }, 'seller-reason-002')).rejects.toMatchObject(refusal('INVALID_REASON'));
    expect(await s.sellerRows(orderId)).toEqual([]);
    await change({ reason: 'Fix missing seller' }, 'seller-fix-00001');
    expect(await s.sellerRows(orderId)).toEqual([expect.objectContaining({ sellerBefore: null, sellerAfter: s.kanya })]);
    expect((await s.history(orderId)).page[0]).toMatchObject({ kind: 'seller_changed', before: { seller: 'No seller' }, after: { seller: 'Kanya' } });
  });

  it('gives several rows without a seller the same one, all or none, with the check and the history of a single change', async () => {
    const s = await setup();
    // The manager is linked to nobody, so these rows are sold by nobody.
    const [one, two, open] = [await s.draft(), await s.draft(), await s.draft()];
    for (const { orderId } of [one, two]) await s.pay(s.manager, orderId);
    const lines = [one, two].map(({ orderId, addOnLine }) => ({ orderId, lineId: addOnLine }));
    const change = (over: Partial<{ lines: typeof lines; sellerId: Id<'staff'>; reason: string; idempotencyKey: string }> = {}, as: typeof s.manager = s.manager) =>
      as.mutation(api.pos.commands.changePaidSeller.changePaidSellers, { lines, sellerId: s.kanya, reason: 'Fix missing seller', idempotencyKey: 'sellers-0001', ...over });
    const untouched = async () => expect([...await s.sellerRows(one.orderId), ...await s.sellerRows(two.orderId)]).toEqual([]);
    await expect(change({}, s.cashier)).rejects.toThrow('Not authorized');
    await expect(change({ lines: [] })).rejects.toMatchObject(refusal('INVALID_LINES'));
    await expect(change({ lines: [lines[0]!, lines[0]!] })).rejects.toMatchObject(refusal('INVALID_LINES'));
    await expect(change({ sellerId: s.oldHand })).rejects.toMatchObject(refusal('STAFF_NOT_ACTIVE'));
    await expect(change({ reason: ' ' })).rejects.toMatchObject(refusal('INVALID_REASON'));
    // One bill still open, one row a service: nobody is named on any of them.
    await expect(change({ lines: [...lines, { orderId: open.orderId, lineId: open.addOnLine }] })).rejects.toMatchObject(refusal('ORDER_NOT_PAID'));
    await expect(change({ lines: [...lines, { orderId: one.orderId, lineId: one.serviceLine }] })).rejects.toMatchObject(refusal('NOT_SELLER_LINE'));
    await untouched();

    await change();
    await change(); // The same press again.
    for (const { orderId, addOnLine } of [one, two]) {
      expect((await s.line(addOnLine)).sellerId).toBe(s.kanya);
      expect(await s.sellerRows(orderId)).toEqual([expect.objectContaining({ sellerBefore: null, sellerAfter: s.kanya, reason: 'Fix missing seller', actor: 'manager@example.com' })]);
      expect((await s.history(orderId)).page[0]).toMatchObject({ kind: 'seller_changed', before: { seller: 'No seller' }, after: { seller: 'Kanya' } });
    }
    // A row somebody named since the list was opened is refused with the rest.
    await expect(change({ sellerId: s.bee, idempotencyKey: 'sellers-0002' })).rejects.toMatchObject(refusal('SELLER_CHANGED'));
  });
});

describe('default seller when the bill is paid online or at the till', () => {
  const CARD = { method: 'card' as const, providerId: 'stripe', mode: 'hosted' as const };
  const TRANSFER = { method: 'transfer' as const, providerId: null, mode: 'hosted' as const };

  /**
   * Guest pay on, a stay and its transfer check, and the owner (who builds the bills) linked to Kanya.
   * The cashier confirming transfers is linked to Bee, so a default from the wrong person shows.
   */
  async function online() {
    const s = await setup();
    await s.owner.mutation(api.services.intake.setFulfillmentAccount, { staffId: s.kanya, email: 'owner@example.com' });
    const { bookingId, checkId } = await s.t.run(async ctx => {
      await ctx.db.insert('siteSettings', {
        key: 'default', guestPaymentConfig: { revision: 1, guestOrderPay: true, updatedAt: 1, updatedByEmail: 'owner@example.com' }, updatedAt: 1, updatedByEmail: 'owner@example.com',
      });
      const propertyId = await ctx.db.insert('properties', {
        slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 30000, currency: 'THB', maxGuests: 4,
        bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
      });
      const bookingId = await ctx.db.insert('bookings', {
        propertyId, guestName: 'Guest', guestPhone: '0812345678', guestPhoneDigits: '0812345678', checkIn: '2026-12-15', checkOut: '2026-12-17',
        guests: 2, nights: 2, subtotal: 60000, discountAmount: 0, total: 60000, amountPaid: 0, amountRefunded: 0,
        currency: 'THB', paymentStatus: 'pending', confirmationCode: 'STAY', accessToken: 'test-only', status: 'confirmed', createdAt: now,
      });
      return { bookingId, checkId: await holdForTransferCheck(ctx, bookingId) };
    });
    const gateway = (attemptKey: string): PaymentActor => ({ kind: 'gateway', providerId: 'stripe', attemptKey });
    const checker: PaymentActor = { kind: 'transfer_checker', tokenIdentifier: 'issuer|cashier', email: 'cashier@example.com', checkId };
    /** Reserves and finishes a guest payment of the whole bill. */
    const guestPays = async (orderId: Id<'orders'>, source: GuestSaleSource, by: 'gateway' | 'transfer') => {
      const attemptKey = `guest-${by}-${orderId}`;
      const { attempt } = await s.t.run(ctx => reserveOnlineAttempt(ctx, {
        orderId, attemptKey, choice: by === 'gateway' ? CARD : TRANSFER, saleOrigin: 'guest_web', locale: 'en', source, holdUntil: now + 30 * 60_000,
      }));
      return await s.t.run(ctx => finishPaidOrder(ctx, {
        orderId, claimKey: attemptKey, source, actor: by === 'gateway' ? gateway(attemptKey) : checker,
        amountMinor: attempt.quote.amountMinor, currency: 'THB', collectedAt: now,
        ...(by === 'gateway' ? { capture: { providerObjectId: `cs-${orderId}`, providerCaptureId: `pi-${orderId}` } } : {}),
      }));
    };
    return { ...s, bookingId, guestPays };
  }

  it('credits a desk bill paid later by the guest (pay link, QR, gateway) to the staff member who built it', async () => {
    const s = await online();
    const { orderId, serviceLine, addOnLine } = await s.draft();
    expect(await s.guestPays(orderId, { kind: 'desk_bill' }, 'gateway')).toMatchObject({ kind: 'settled' });
    expect((await s.line(addOnLine)).sellerId).toBe(s.kanya);
    expect((await s.line(serviceLine)).sellerId).toBeUndefined();
  });

  it('uses the first staff member who built a desk bill on an automatic reservation order', async () => {
    const s = await online();
    const { orderId, addOnLine } = await s.draft();
    await s.t.run(ctx => ctx.db.patch(orderId, { createdBy: 'system:web' }));
    await s.guestPays(orderId, { kind: 'desk_bill' }, 'transfer');
    expect((await s.line(addOnLine)).sellerId).toBe(s.kanya);
  });

  it('credits a desk bill confirmed as a transfer to who built it, not the staff member who found the money', async () => {
    const s = await online();
    const { orderId, addOnLine } = await s.draft();
    expect(await s.guestPays(orderId, { kind: 'desk_bill' }, 'transfer')).toMatchObject({ kind: 'settled' });
    expect((await s.line(addOnLine)).sellerId).toBe(s.kanya);
  });

  it('leaves a guest’s own sale (gift, villa menu) without a seller, even when its builder and checker are linked', async () => {
    const s = await online();
    const gift = await s.draft();
    expect(await s.guestPays(gift.orderId, { kind: 'gift', offerVersion: 1, giftOrderKey: 'gift-order-1' }, 'gateway')).toMatchObject({ kind: 'settled' });
    expect((await s.line(gift.addOnLine)).sellerId).toBeUndefined();
    const menu = await s.draft();
    expect(await s.guestPays(menu.orderId, { kind: 'villa_menu', tripBookingId: s.bookingId }, 'transfer')).toMatchObject({ kind: 'settled' });
    expect((await s.line(menu.addOnLine)).sellerId).toBeUndefined();
  });

  it('credits the cashier’s linked person when the till settles a payment attempt', async () => {
    const s = await setup();
    await s.t.run(ctx => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null) }));
    const deviceKey = 'test-device-seller-cashier';
    const tabKey = 'test-tab-seller-cashier-aa';
    const { tillId } = await s.cashier.mutation(api.commerce.tills.acknowledge, { deviceKey });
    const load = { tillId, deviceKey };
    const { orderId, serviceLine, addOnLine } = await s.draft();
    const { order, totals } = await s.view(orderId);
    const started = await s.cashier.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey, load, clientKey: 'seller-attempt-1', expectedRevision: order.revision, expectedDue: totals.due,
      businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'card-seller-1', method: 'card', amount: totals.due }],
    });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey };
    for (const leg of started.attempt.legs) {
      await s.cashier.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: leg.key });
      await s.cashier.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: leg.key, outcome: 'taken' });
    }
    expect(await s.cashier.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, attempt)).toMatchObject({ status: 'settled' });
    expect((await s.line(addOnLine)).sellerId).toBe(s.bee);
    expect((await s.line(serviceLine)).sellerId).toBeUndefined();
  });
});

describe('staff pay seller, switch off', () => {
  it('changes nothing: no default at payment, no seller edits, no seller fields', async () => {
    const s = await setup({ on: false });
    expect(await s.cashier.query(api.pos.catalog.stableCatalog, {})).toMatchObject({ sellerEnabled: false, viewerStaffId: null });
    const { orderId, addOnLine } = await s.draft();
    await expect(s.cashier.mutation(api.pos.commands.updateLine.updateLine, { lineId: addOnLine, sellerId: s.bee })).rejects.toMatchObject(refusal('STAFF_PAY_OFF'));
    await s.pay(s.cashier, orderId);
    expect((await s.line(addOnLine)).sellerId).toBeUndefined();
    const order = await s.view(orderId);
    expect(order).not.toHaveProperty('sellerEnabled');
    expect(order).not.toHaveProperty('sellers');
    await expect(s.manager.mutation(api.pos.commands.changePaidSeller.changePaidSeller, {
      orderId, lineId: addOnLine, expectedSellerId: null, sellerId: s.kanya, reason: 'Wrong person', idempotencyKey: 'seller-off-00001',
    })).rejects.toMatchObject(refusal('STAFF_PAY_OFF'));
  });
});
