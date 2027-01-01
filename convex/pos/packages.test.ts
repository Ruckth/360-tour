// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { bangkok, NOON, refusal } from '../../tests/support/voucher-desk-fixture';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { createHarness } from '../testing/harness';
import { asTestOwner } from '../testing/staff.test-support';
import { CUSTOMER_PERMISSIONS } from '../shared/customerPermissions';
import { resortTodayIso } from '../shared/time';

/** Session packages from sale to last day, through the commands staff use (rules: docs/commerce/packages.md). */
const { undoSession } = api.pos.packages;
const { updateLine } = api.pos.commands.updateLine;
const DAY = 86_400_000;
type Desk = Awaited<ReturnType<typeof packageDesk>>;
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

/** Sessions, a robe the guest picks and a ฿500 voucher for ฿6,900. */
const gold = (s: Desk) => ({ name: 'Gold', price: 6_900_00, contents: [
  { kind: 'session' as const, units: 5, serviceIds: [s.services.thai], durationMins: [60] },
  { kind: 'chooseProduct' as const, units: 1, productId: s.robe.productId },
  { kind: 'voucher' as const, faceValue: 500_00 },
] });
const pick = (s: Desk, variantId = s.robe.small) => ({ choices: [{ contentKey: 'part-2', variantId }] });
const onlyToday = (s: Desk) => s.t.run(async ctx => {
  const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'cashier@example.com')).unique())!;
  await ctx.db.patch(grant._id, { customerAccess: CUSTOMER_PERMISSIONS.filter(key => key !== 'openAll') });
});

describe('selling', () => {
  // The first test also loads the backend's modules, which a busy machine can take seconds for.
  it('gives the guest on the bill the sessions they paid for, until the last day', { timeout: 20_000 }, async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId, orderId, lineId } = await s.sellPackage(mia);
    expect(await s.grant(grantId)).toMatchObject({
      ownerId: mia, orderId, lineId, branchId: s.branches.main, total: 5, used: 0, paidUnits: 5, goodwillUnits: 0, paidShare: 5_400_00,
      expiresAt: bangkok('2027-06-26T00:00:00'), issuedTerms: { serviceIds: [s.services.thai], durationMins: [60], allowTransfer: true },
    });
    expect(await s.uses(grantId)).toMatchObject([{ kind: 'issue', before: { paid: 0, goodwill: 0 }, after: { paid: 5, goodwill: 0 } }]);
  });

  it('keeps the terms it was sold with when the product changes', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId, packageId } = await s.sellPackage(mia);
    const sold = await s.grant(grantId);
    await s.make({ packageId, name: 'Thai 3', price: 9_000_00, days: 7, allowTransfer: false, contents: [{ kind: 'session', units: 3, serviceIds: [s.services.oil], durationMins: [90] }] });
    expect(await s.grant(grantId)).toEqual(sold);
    expect(await s.packageSheet(grantId)).toMatchObject({ name: 'Thai 5', services: [{ name: 'Thai massage' }], expiresAt: sold.expiresAt });
    await s.useOne(grantId, mia);
    expect(await s.giveBack(sold.orderId, [{ kind: 'cancelPackage', lineId: sold.lineId }])).toBe(4_320_00);
  });

  it('splits the price over sessions, product and voucher, and takes the chosen robe from stock', async () => {
    const s = await packageDesk();
    const { contents, voucherId } = await s.sellPackage(await s.guest('Mia'), gold(s), pick(s, s.robe.large));
    expect(contents.map(part => part.paidShare)).toEqual([5_565_22, 834_78, 500_00]);
    // The receipt names what the guest bought, not the package again.
    expect(contents.map(part => part.label)).toEqual(['Thai massage', 'Robe · Large', 'Gift voucher']);
    expect(contents.reduce((sum, part) => sum + part.vatBase, 0)).toBe(6_400_00);
    expect(await s.voucher(voucherId!)).toMatchObject({ paidBalance: 500_00, source: { kind: 'package' } });
    const left = await s.t.run(async ctx => (await ctx.db.query('stockLevels').collect()).map(row => [row.variantId, row.onHand]));
    expect(left).toEqual([[s.robe.small, 50], [s.robe.large, 49]]);
  });

  it('needs a guest, a choice for each open part, the version the screen showed, and the switch', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { packageId } = await s.make(gold(s));
    await expect(s.add(packageId, pick(s))).rejects.toMatchObject(refusal('PACKAGE_NEEDS_GUEST'));
    for (const choices of [[], [{ contentKey: 'part-1', variantId: s.robe.small }], [...pick(s).choices, ...pick(s).choices]]) {
      await expect(s.add(packageId, { customerId: mia, choices })).rejects.toMatchObject(refusal('PACKAGE_CHOICE'));
    }
    const versionId = (await s.t.run(ctx => ctx.db.get(packageId)))!.currentVersionId!;
    await s.make({ ...gold(s), packageId, price: 7_000_00 });
    await expect(s.add(packageId, { customerId: mia, versionId, ...pick(s) })).rejects.toMatchObject(refusal('PRICE_CHANGED'));
    await s.settings({ saleSwitches: { mixedPackages: 'managers' } });
    await expect(s.add(packageId, { customerId: mia, ...pick(s) }, s.cashier)).rejects.toMatchObject(refusal('SALE_SWITCH_MANAGERS_ONLY'));
    await s.settings({ saleSwitches: { mixedPackages: 'off' } });
    await expect(s.add(packageId, { customerId: mia, ...pick(s) })).rejects.toMatchObject(refusal('SALE_SWITCH_OFF'));
    await s.make({ ...gold(s), packageId, onSale: false });
    await expect(s.add(packageId, { customerId: mia, ...pick(s) })).rejects.toMatchObject(refusal('ITEM_ARCHIVED'));
    expect(await s.t.run(ctx => ctx.db.query('orderLines').collect())).toEqual([]);
  });

  it('refuses payment of a package changed after it went on the bill', async () => {
    const s = await packageDesk();
    const { packageId } = await s.make();
    const { orderId } = await s.add(packageId, { customerId: await s.guest('Mia') });
    await s.make({ packageId, price: 5_500_00 });
    expect(await s.start(orderId)).toMatchObject({ status: 'refused', code: 'catalogue_changed' });
  });

  it('isn\'t offered, added or paid while nobody can book its sessions or its product is gone; what was sold keeps its terms', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { thai, oil } = s.services;
    const session = (serviceIds: Id<'services'>[]) => ({ kind: 'session' as const, units: 5, serviceIds, durationMins: [60] });
    const robe = { kind: 'product' as const, units: 1, variantId: s.robe.small }, anyRobe = { kind: 'chooseProduct' as const, units: 1, productId: s.robe.productId };
    const sold = await s.sellPackage(mia, { name: 'Sold before' });
    const products = { thai: [session([thai])], both: [session([thai, oil])], robe: [session([oil]), robe], anyRobe: [session([oil]), anyRobe] };
    const made: Record<string, Awaited<ReturnType<Desk['add']>> & { packageId: Id<'packages'> }> = {};
    for (const [name, contents] of Object.entries(products)) {
      const { packageId } = await s.make({ name, price: 9_000_00, contents });
      made[name] = { packageId, ...await s.add(packageId, { customerId: mia, choices: name === 'anyRobe' ? [{ contentKey: 'part-2', variantId: s.robe.large }] : [] }) };
    }
    const offered = async () => (await s.owner.query(api.pos.packages.forSale, {})).map(item => item.name).filter(name => name in products).sort();
    const gone = async (name: string) => {
      const choices = name === 'anyRobe' ? [{ contentKey: 'part-2', variantId: s.robe.large }] : [];
      await expect(s.add(made[name].packageId, { customerId: mia, choices }), name).rejects.toMatchObject(refusal('ITEM_ARCHIVED'));
      expect(await s.start(made[name].orderId), name).toMatchObject({ status: 'refused', code: 'catalogue_changed' });
    };
    expect(await offered()).toEqual(['anyRobe', 'both', 'robe', 'thai']);
    // Thai massage only comes in 90 minutes now, so no 60 minute session of it can be booked.
    await s.t.run(ctx => ctx.db.patch(thai, { options: [{ durationMin: 90, price: 1_800_00 }], durationMin: 90 }));
    expect(await offered()).toEqual(['anyRobe', 'both', 'robe']);
    await s.t.run(ctx => ctx.db.patch(thai, { status: 'archived' }));
    expect(await offered()).toEqual(['anyRobe', 'both', 'robe']);
    await gone('thai');
    // The other service of a part still sells it, and only that one is named.
    expect((await s.owner.query(api.pos.packages.forSale, {})).find(item => item.name === 'both')!.parts).toMatchObject([{ services: ['Oil massage'] }]);
    await s.pay(made.both.orderId);
    await s.t.run(ctx => ctx.db.patch(s.robe.small, { status: 'archived' }));
    expect(await offered()).toEqual(['anyRobe', 'both']);
    await gone('robe');
    await s.t.run(async ctx => {
      await ctx.db.patch(s.robe.productId, { status: 'archived' });
      for (const size of [s.robe.small, s.robe.large]) await ctx.db.patch(size, { productStatus: 'archived' });
    });
    expect(await offered()).toEqual(['both']);
    await gone('anyRobe');
    // Also when the package says itself what one session is worth.
    const { packageId } = await s.make({ name: 'thai', price: 9_000_00, contents: [{ ...session([oil]), referenceUnitPrice: 2_000_00 }] });
    made.own = { packageId, ...await s.add(packageId, { customerId: mia }) };
    await s.t.run(ctx => ctx.db.patch(oil, { status: 'archived' }));
    await gone('own');
    expect(await s.packageSheet(sold.grantId)).toMatchObject({ state: 'active', paid: 5, services: [{ name: 'Thai massage' }] });
  });

  it('stays off a bill that charges a stay, both ways round', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const room = await s.t.run(ctx => ctx.db.insert('properties', {
      slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 100_00, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1,
      area: 30, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    }));
    const { packageId } = await s.make();
    const stay = await s.owner.mutation(api.pos.commands.addItem.addItem, { customerId: mia, item: { kind: 'room', propertyId: room } });
    await expect(s.add(packageId, { orderId: stay.orderId })).rejects.toMatchObject(refusal('PACKAGE_NOT_ALLOWED'));
    const { orderId } = await s.add(packageId, { customerId: mia });
    await expect(s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'room', propertyId: room } })).rejects.toMatchObject(refusal('PACKAGE_NOT_ALLOWED'));
    // Payment checks it again, however the two came together.
    await s.t.run(ctx => ctx.db.insert('orderLines', { orderId, kind: 'room', name: 'Villa', propertyId: room, qty: 1, unitPrice: 100_00, catalogUnitPrice: 100_00, currency: 'THB', createdAt: 1 }));
    expect(await s.start(orderId)).toMatchObject({ status: 'refused', code: 'stay_package' });
  });

  it('takes a discount off the sessions, never off the voucher inside', async () => {
    const s = await packageDesk();
    const { packageId } = await s.make(gold(s));
    const { orderId, lineId } = await s.add(packageId, { customerId: await s.guest('Mia'), ...pick(s) });
    const discount = (type: 'amount' | 'percent', value: number) => s.owner.mutation(updateLine, { lineId, discount: { type, value } });
    await expect(discount('percent', 1000)).rejects.toMatchObject(refusal('PACKAGE_DISCOUNT'));
    await expect(discount('amount', 6_400_01)).rejects.toMatchObject(refusal('PACKAGE_DISCOUNT'));
    await expect(s.owner.mutation(api.pos.commands.overrideLinePrice.overrideLinePrice, { lineId, price: 499_00, note: 'Friend' })).rejects.toMatchObject(refusal('PACKAGE_DISCOUNT'));
    await discount('amount', 400_00);
    await s.pay(orderId);
    const shares = (await s.t.run(ctx => ctx.db.get(lineId)))!.saleSnapshot!.contents.map(part => part.paidShare);
    expect([shares[2], shares.reduce((sum, share) => sum + share, 0)]).toEqual([500_00, 6_500_00]);
  });
});

describe('using a session', () => {
  it('pays the visit with one session and nothing else; a goodwill session goes first', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia);
    await s.edit(grantId, { kind: 'addGoodwill', input: { sessions: 1 } });
    const row = await s.visitBill(await s.visit(mia));
    expect((await s.offered(row.orderId)).visits).toMatchObject([{ lineId: row.lineId, guest: 'Mia', confirm: false, using: null, options: [{ grantId, packageName: 'Thai 5', left: 6, problem: null }] }]);
    await s.use(row.lineId, grantId);
    expect((await s.view(row.orderId)).totals.due).toBe(0);
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 5, goodwillUnits: 1, used: 0 });
    expect(await s.pay(row.orderId)).toMatchObject({ status: 'settled' });
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 5, goodwillUnits: 0, used: 1 });
    await s.useOne(grantId, mia);
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 4, goodwillUnits: 0, used: 2 });
    expect((await s.uses(grantId)).filter(use => use.kind === 'use').map(use => use.bucket)).toEqual(['goodwill', 'paid']);
    expect(await s.visitRow(row.appointmentId)).toMatchObject({ paymentStatus: 'paid', amountPaid: 0, coverage: { grantId, priceBefore: 1_200_00 } });
  });

  it('puts the price back when the session is taken off, and clears a discount when it is put on', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia);
    const row = await s.visitBill(await s.visit(mia));
    await s.owner.mutation(updateLine, { lineId: row.lineId, discount: { type: 'amount', value: 200_00 } });
    await s.use(row.lineId, grantId);
    const fixed = /package session pays for this visit/;
    await expect(s.owner.mutation(updateLine, { lineId: row.lineId, discount: { type: 'amount', value: 1_00 } })).rejects.toThrow(fixed);
    await expect(s.owner.mutation(api.pos.commands.overrideLinePrice.overrideLinePrice, { lineId: row.lineId, price: 1_00, note: 'Friend' })).rejects.toThrow(fixed);
    await s.owner.mutation(undoSession, { lineId: row.lineId });
    expect((await s.view(row.orderId)).totals.due).toBe(1_200_00);
    await s.pay(row.orderId);
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 5, used: 0 });
  });

  it('counts the sessions other visits of the bill take', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia, { price: 2_000_00, contents: [{ kind: 'session', units: 2, serviceIds: [s.services.thai], durationMins: [60] }] });
    const first = await s.visitBill(await s.visit(mia));
    const rows = [first, await s.visitBill(await s.visit(mia), first.orderId), await s.visitBill(await s.visit(mia), first.orderId)];
    await s.use(rows[0].lineId, grantId);
    await s.use(rows[1].lineId, grantId);
    await expect(s.use(rows[2].lineId, grantId)).rejects.toMatchObject(refusal('NO_SESSIONS_LEFT'));
    expect((await s.offered(first.orderId)).visits.map(visit => [visit.using?.left ?? null, visit.options.map(option => option.problem?.code)])).toEqual([[1, []], [1, []], [null, ['NO_SESSIONS_LEFT']]]);
    await s.pay(first.orderId);
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 0, used: 2 });
  });

  it('refuses the last step when another bill took the last session meanwhile, and says so', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia, { price: 1_000_00, contents: [{ kind: 'session', units: 1, serviceIds: [s.services.thai], durationMins: [60] }] });
    const bills = [await s.visitBill(await s.visit(mia)), await s.visitBill(await s.visit(mia))];
    for (const { lineId } of bills) await s.use(lineId, grantId);
    // Both payments start while the session is still there.
    const started = [await s.start(bills[0].orderId), await s.start(bills[1].orderId)];
    const settle = async (payment: (typeof started)[number]) => {
      if (payment.status !== 'ready') throw new Error(JSON.stringify(payment));
      const { attemptId, ownerRevision } = payment.attempt;
      return await s.owner.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, { attemptId, ownerRevision, tillId: s.tillId, tabKey: 'test-payment-tab-voucher-a' });
    };
    expect(await settle(started[0])).toMatchObject({ status: 'settled' });
    expect(await settle(started[1])).toMatchObject({ status: 'refused', code: 'coverage_changed', message: expect.stringContaining('No session is left') });
    expect(await s.grant(grantId)).toMatchObject({ used: 1, paidUnits: 0 });
    expect((await s.visitRow(bills[1].appointmentId)).coverage).toBeUndefined();
  });

  it('shows no card instruction for the last session while another bill with it is being paid', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia, { price: 1_000_00, contents: [{ kind: 'session', units: 1, serviceIds: [s.services.thai], durationMins: [60] }] });
    const bills = [await s.visitBill(await s.visit(mia)), await s.visitBill(await s.visit(mia))];
    for (const { orderId, lineId } of bills) {
      await s.use(lineId, grantId);
      await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Spa oil', price: 100_00 } });
    }
    const [first, second] = [await s.start(bills[0].orderId), await s.start(bills[1].orderId)];
    expect(await s.arm(first)).toMatchObject({ status: 'instruct' });
    expect(await s.arm(second)).toMatchObject({ status: 'refused', code: 'benefit_in_use', message: expect.stringContaining('another bill') });
    await s.record(first, 'declined');
    expect(await s.arm(second)).toMatchObject({ status: 'instruct' });
  });

  it('is for the services and lengths sold, at the branch that sold it, for its own guest', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia'), noi = await s.guest('Noi');
    const { grantId } = await s.sellPackage(mia);
    for (const [who, service, minutes, code] of [
      [mia, s.services.oil, 60, 'SESSION_UNAVAILABLE'], [mia, s.services.thai, 90, 'SESSION_UNAVAILABLE'], [noi, s.services.thai, 60, 'ATTENDEE_MISMATCH'],
    ] as const) {
      const row = await s.visitBill(await s.visit(who, service, minutes));
      expect((await s.offered(row.orderId)).visits).toEqual([]);
      await expect(s.use(row.lineId, grantId)).rejects.toMatchObject(refusal(code));
    }
    const row = await s.visitBill(await s.visit(mia));
    await expect(s.use(row.lineId, grantId, { branchId: s.branches.town })).rejects.toMatchObject(refusal('SESSION_WRONG_BRANCH'));
    expect((await s.owner.query(api.pos.packages.sessionsFor, { orderId: row.orderId, branchId: s.branches.town }))!.visits[0].options[0].problem).toMatchObject({ code: 'SESSION_WRONG_BRANCH' });
    await s.use(row.lineId, grantId);
    // The bill now sells at the package's branch, whatever the till says later.
    await s.t.run(ctx => ctx.db.patch(row.orderId, { creditBranchId: s.branches.town }));
    expect(await s.start(row.orderId)).toMatchObject({ status: 'refused', code: 'coverage_changed' });
  });

  it('checks again at payment whose package it is and that it has not ended', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const [passed, ending] = [await s.sellPackage(mia), await s.sellPackage(mia)];
    const bills = [await s.visitBill(await s.visit(mia)), await s.visitBill(await s.visit(mia))];
    await s.use(bills[0].lineId, passed.grantId);
    await s.use(bills[1].lineId, ending.grantId);
    await s.edit(passed.grantId, { kind: 'transfer', input: { customerId: await s.guest('Noi'), consent: 'Yes' } });
    expect(await s.start(bills[0].orderId)).toMatchObject({ status: 'refused', code: 'coverage_changed' });
    // The first moment after the last day.
    s.at((await s.grant(ending.grantId)).expiresAt);
    expect(await s.start(bills[1].orderId)).toMatchObject({ status: 'refused', code: 'coverage_changed' });
    expect([(await s.grant(passed.grantId)).used, (await s.grant(ending.grantId)).used]).toEqual([0, 0]);
  });

  it('is not taken on a bill that charges the stay', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia);
    const row = await s.visitBill(await s.visit(mia));
    await s.t.run(ctx => ctx.db.insert('orderLines', { orderId: row.orderId, kind: 'room', name: 'Villa', qty: 1, unitPrice: 100_00, catalogUnitPrice: 100_00, currency: 'THB', createdAt: 1 }));
    expect((await s.offered(row.orderId)).block).toBe('roomStay');
    await expect(s.use(row.lineId, grantId)).rejects.toMatchObject(refusal('PACKAGE_NOT_ALLOWED'));
  });

  it('asks who a visit without a guest is for, and links them', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia);
    const row = await s.visitBill(await s.visit());
    expect((await s.offered(row.orderId)).visits).toEqual([]);
    await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: row.orderId, customerId: mia });
    expect((await s.offered(row.orderId)).visits).toMatchObject([{ guest: 'Mia', confirm: true }]);
    await expect(s.use(row.lineId, grantId)).rejects.toMatchObject(refusal('SESSION_CONFIRM_GUEST'));
    await s.use(row.lineId, grantId, { confirmGuest: true });
    expect((await s.visitRow(row.appointmentId)).attendeeId).toBe(mia);
    expect(await s.pay(row.orderId)).toMatchObject({ status: 'settled' });
  });

  it('says why a package can\'t be used now', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId, orderId, lineId } = await s.sellPackage(mia);
    const row = await s.visitBill(await s.visit(mia));
    const why = async () => (await s.offered(row.orderId)).visits[0].options[0].problem?.code;
    await s.edit(grantId, { kind: 'pause', input: {} });
    expect(await why()).toBe('SESSION_PAUSED');
    await expect(s.use(row.lineId, grantId)).rejects.toMatchObject(refusal('SESSION_PAUSED'));
    await s.edit(grantId, { kind: 'resume', input: {} });
    await s.owner.mutation(api.pos.commands.returnItems.authorize, await s.selection(orderId, [{ kind: 'content', lineId, contentKey: 'part-1', units: 1 }]));
    expect(await why()).toBe('RETURN_IN_PROGRESS');
    s.at((await s.grant(grantId)).expiresAt);
    expect(await why()).toBe('SESSION_EXPIRED');
    await expect(s.use(row.lineId, grantId)).rejects.toMatchObject(refusal('SESSION_EXPIRED'));
  });

  it('takes one visit once, also with two packages', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const [one, two] = [await s.sellPackage(mia), await s.sellPackage(mia)];
    const row = await s.visitBill(await s.visit(mia));
    await s.use(row.lineId, one.grantId);
    await s.use(row.lineId, two.grantId);
    await s.pay(row.orderId);
    expect([(await s.grant(one.grantId)).paidUnits, (await s.grant(two.grantId)).paidUnits]).toEqual([5, 4]);
    await expect(s.owner.mutation(api.pos.commands.attach.attach, { appointmentId: row.appointmentId })).rejects.toThrow('nothing left to pay');
  });

  it('charges the visit again once it changes, until staff put a session on it again', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia);
    const row = await s.visitBill(await s.visit(mia));
    await s.use(row.lineId, grantId);
    await s.t.run(ctx => ctx.db.patch(row.appointmentId, { serviceId: s.services.oil, price: 1_800_00 }));
    await s.owner.mutation(api.pos.commands.updateSourceLine.updateSourceLine, { lineId: row.lineId });
    expect((await s.view(row.orderId)).totals.due).toBe(1_800_00);
    expect((await s.t.run(ctx => ctx.db.get(row.lineId)))!.coverage).toBeUndefined();
  });

  it('works for a guest whose profiles were merged, and gives the session back', async () => {
    const s = await packageDesk();
    const old = await s.guest('Mia old'), kept = await s.guest('Mia');
    const { grantId } = await s.sellPackage(old);
    const booked = await s.visit(old);
    await s.t.run(ctx => ctx.db.patch(old, { mergedInto: kept }));
    for (const appointmentId of [booked, await s.visit(kept)]) {
      const row = await s.visitBill(appointmentId);
      expect((await s.offered(row.orderId)).visits).toMatchObject([{ guest: 'Mia', options: [{ grantId, problem: null }] }]);
      await s.use(row.lineId, grantId);
      expect(await s.pay(row.orderId)).toMatchObject({ status: 'settled' });
      const { coverage } = await s.visitRow(appointmentId);
      expect(await s.giveBack(row.orderId, [{ kind: 'restoreSession', lineId: row.lineId, useId: coverage!.useId }])).toBe(0);
    }
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 5, used: 0 });
  });

  it('hides a guest from staff who may not open them', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId, packageId } = await s.sellPackage(mia);
    s.at(NOON + DAY);
    const row = await s.visitBill(await s.visit(mia));
    await onlyToday(s);
    expect((await s.offered(row.orderId, s.cashier)).visits).toEqual([]);
    await expect(s.use(row.lineId, grantId, {}, s.cashier)).rejects.toMatchObject(refusal('customer_unavailable'));
    expect(await s.packageSheet(grantId, s.cashier)).toBeNull();
    await expect(s.add(packageId, { customerId: mia }, s.cashier)).rejects.toMatchObject(refusal('customer_unavailable'));
  });

  it('gives back a session and takes money for the same visit instead', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia);
    const row = await s.useOne(grantId, mia);
    const { coverage } = await s.visitRow(row.appointmentId);
    await s.giveBack(row.orderId, [{ kind: 'restoreSession', lineId: row.lineId, useId: coverage!.useId }]);
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 5, used: 0 });
    const again = await s.visitBill(row.appointmentId);
    expect((await s.view(again.orderId)).totals.due).toBe(1_200_00);
    await s.pay(again.orderId);
    expect(await s.visitRow(row.appointmentId)).toMatchObject({ paymentStatus: 'paid', amountPaid: 1_200_00 });
  });
});

describe('refund and void', () => {
  it('pays back the paid share of the unused part, to the satang', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    // ฿1,000 for three: 333.33 + 333.34 + 333.33 by running totals.
    const { grantId, orderId, lineId } = await s.sellPackage(mia, { price: 1_000_00, contents: [{ kind: 'session', units: 3, serviceIds: [s.services.thai], durationMins: [60] }] });
    await s.useOne(grantId, mia);
    const back = [await s.giveBack(orderId, [{ kind: 'content', lineId, contentKey: 'part-1', units: 1 }]), await s.giveBack(orderId, [{ kind: 'content', lineId, contentKey: 'part-1', units: 1 }])];
    expect(back.reduce((sum, amount) => sum + amount, 0)).toBe(666_67);
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 0, returnedUnits: 2, used: 1 });
    await expect(s.giveBack(orderId, [{ kind: 'content', lineId, contentKey: 'part-1', units: 1 }])).rejects.toMatchObject(refusal('RETURN_UNITS_EXCEEDED'));
  });

  it('never pays money for a goodwill session', async () => {
    const s = await packageDesk();
    const { grantId, orderId, lineId } = await s.sellPackage(await s.guest('Mia'));
    await s.edit(grantId, { kind: 'addGoodwill', input: { sessions: 3 } });
    expect(await s.giveBack(orderId, [{ kind: 'cancelPackage', lineId }])).toBe(5_400_00);
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 0, goodwillUnits: 0 });
  });

  it('voids a sale only while nothing is used and nobody else holds it', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia'), noi = await s.guest('Noi');
    const [fresh, used, passed] = [await s.sellPackage(mia), await s.sellPackage(mia), await s.sellPackage(mia)];
    await s.useOne(used.grantId, mia);
    await s.edit(passed.grantId, { kind: 'transfer', input: { customerId: noi, consent: 'Mia said so' } });
    await s.voidBill(fresh.orderId);
    expect(await s.grant(fresh.grantId)).toMatchObject({ paidUnits: 0, returnedUnits: 5 });
    for (const { orderId } of [used, passed]) await expect(s.voidBill(orderId)).rejects.toMatchObject(refusal('COMMERCE_VOID_RECONCILIATION_REQUIRED'));
  });

  it('never voids a visit a session paid for: the session goes back with Return items', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia);
    const { orderId, lineId, appointmentId } = await s.useOne(grantId, mia);
    const kept = { revision: (await s.grant(grantId)).revision, paidUnits: 4 };
    // Money received or not, straight away or asked of a manager: the same answer, and nothing changes.
    for (const attempt of [
      () => s.voidBill(orderId),
      () => s.owner.mutation(api.pos.commands.voidOrder.voidOrder, { orderId, reason: 'Entered by mistake' }),
      ...[{ kind: 'voidPaidSale' as const }, { kind: 'paymentFix' as const, action: 'voidUnreceivedOrder' as const }].map(payload => () =>
        s.cashier.mutation(api.pos.staffApprovals.create, { orderId, payload, reason: 'Entered by mistake' })),
    ]) {
      const problem = await attempt().then(() => 'done', error => (error as { data: { code: string; message: string } }).data);
      expect(problem).toMatchObject({ code: 'GIVE_SESSION_BACK', message: expect.stringContaining('Give the session back with Return items') });
    }
    expect(await s.grant(grantId)).toMatchObject(kept);
    const { coverage } = await s.visitRow(appointmentId);
    expect(await s.giveBack(orderId, [{ kind: 'restoreSession', lineId, useId: coverage!.useId }])).toBe(0);
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 5 });
    expect(await s.visitRow(appointmentId)).toMatchObject({ paymentStatus: 'unpaid' });
  });

  it('keeps the money of an ended package for a refund, or ends it, by the terms it was sold with', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const kept = await s.sellPackage(mia);
    await s.settings({ preserveExpiredPackageValue: false });
    const lost = await s.sellPackage(mia);
    s.at((await s.grant(kept.grantId)).expiresAt);
    expect(await s.packageSheet(kept.grantId)).toMatchObject({ state: 'expired', paid: 5, keepsValue: true });
    expect(await s.packageSheet(lost.grantId)).toMatchObject({ state: 'expired', keepsValue: false });
    expect((await s.owner.query(api.pos.vouchers.expiredUnused, {})).thisMonth).toMatchObject({ paid: 0, count: 0 });
    await expect(s.voidBill(lost.orderId)).rejects.toMatchObject(refusal('COMMERCE_VOID_RECONCILIATION_REQUIRED'));
    expect(await s.giveBack(kept.orderId, [{ kind: 'cancelPackage', lineId: kept.lineId }])).toBe(5_400_00);
    await expect(s.giveBack(lost.orderId, [{ kind: 'cancelPackage', lineId: lost.lineId }])).rejects.toMatchObject(refusal('RETURN_NOTHING_LEFT'));
  });
});

describe('changes to a sold package', () => {
  it('passes on every unused session with the guest\'s consent, same last day; the voucher inside stays with its code', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia'), noi = await s.guest('Noi');
    const both = { price: 9_000_00, contents: [...gold(s).contents, { kind: 'session' as const, units: 2, serviceIds: [s.services.oil], durationMins: [60] }] };
    const sold = await s.sellPackage(mia, both, pick(s));
    const [thai, oil] = sold.grants;
    await s.useOne(thai, mia);
    const before = await s.grant(thai);
    expect(await s.packageSheet(thai)).toMatchObject({ voucherInside: true, together: [{ services: ['Oil massage'], left: 2 }] });
    await expect(s.edit(thai, { kind: 'transfer', input: { customerId: noi, consent: ' ' } })).rejects.toMatchObject(refusal('ADJUSTMENT_CONSENT_REQUIRED'));
    await expect(s.edit(thai, { kind: 'transfer', input: { customerId: mia, consent: 'Yes' } })).rejects.toMatchObject(refusal('ADJUSTMENT_NO_CHANGE'));
    await s.edit(thai, { kind: 'transfer', input: { customerId: noi, consent: 'Mia wrote it at the desk' } });
    expect(await s.grant(thai)).toMatchObject({ ownerId: noi, paidUnits: 4, used: 1, expiresAt: before.expiresAt, passedOnAt: NOON });
    expect(await s.grant(oil)).toMatchObject({ ownerId: noi, paidUnits: 2, passedOnAt: NOON });
    expect((await s.voucher(sold.voucherId!)).customerId).toBeUndefined();
    const row = await s.visitBill(await s.visit(mia));
    expect((await s.offered(row.orderId)).visits).toEqual([]);
    await s.useOne(thai, noi);
    await s.useOne(oil, noi, s.services.oil);
    // The new holder sees their own time only, and nobody's name.
    const shown = await s.owner.query(api.commerce.history.guestPage, { target: { targetType: 'grant', targetId: thai }, paginationOpts: { numItems: 20, cursor: null } });
    expect(shown.page.map(entry => entry.fact.key)).toEqual(['used', 'transferredIn']);
    expect(JSON.stringify([await s.uses(thai), await s.uses(oil)])).not.toMatch(/Mia|Noi|wrote it/);
    const audit = await s.t.run(async ctx => (await ctx.db.query('commerceAdjustments').collect()).filter(entry => entry.kind === 'transfer'));
    expect(audit).toMatchObject([{ consent: { evidence: 'Mia wrote it at the desk' } }]);
  });

  it('tells managers and the owner afterwards how the guest agreed, on every package passed on together and on its return', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia'), noi = await s.guest('Noi');
    const { grants: [thai, oil], orderId, lineId, voucherId } = await s.sellPackage(mia, { price: 9_000_00, contents: [
      ...gold(s).contents, { kind: 'session', units: 2, serviceIds: [s.services.oil], durationMins: [60] }] }, pick(s));
    await s.edit(thai, { kind: 'transfer', input: { customerId: noi, consent: 'Signed the paper slip' } });
    await s.t.run(ctx => ctx.db.insert('staffGrants', { branchIds: [s.branches.town], role: 'manager', email: 'town@example.com', tokenIdentifier: 'town', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }));
    const town = s.t.withIdentity({ email: 'town@example.com', tokenIdentifier: 'town', emailVerified: true });
    const read = async (grantId: typeof thai, who: typeof s.owner, page: typeof api.commerce.history.staffPage | typeof api.commerce.history.guestPage = api.commerce.history.staffPage) =>
      (await who.query(page, { target: { targetType: 'grant', targetId: grantId }, paginationOpts: { numItems: 20, cursor: null } })).page;
    const said = async (grantId: typeof thai, who: typeof s.owner) => (await read(grantId, who)).flatMap(entry => entry.staff?.agreed ? [`${entry.fact.key}: ${entry.staff.agreed}`] : []);
    for (const grantId of [thai, oil]) {
      for (const who of [s.owner, s.manager]) expect(await said(grantId, who)).toEqual(['transferredIn: Signed the paper slip']);
      const cashier = await read(grantId, s.cashier);
      expect(cashier.map(entry => entry.fact.key)).toContain('transferredIn');
      expect(JSON.stringify(cashier)).not.toMatch(/agreed|paper slip/);
      expect(await read(grantId, town)).toEqual([]);
      for (const who of [s.owner, s.cashier]) expect(JSON.stringify(await read(grantId, who, api.commerce.history.guestPage))).not.toMatch(/agreed|paper slip/);
    }
    // The return of what was passed on: the new holder's own yes, on the package only, not on the voucher sold with it.
    await s.giveBack(orderId, [{ kind: 'cancelPackage', lineId }], 'Said yes on the phone');
    for (const grantId of [thai, oil]) {
      expect(await said(grantId, s.manager)).toEqual(['cancelled: Said yes on the phone', 'transferredIn: Signed the paper slip']);
      expect(JSON.stringify([await read(grantId, s.cashier), await read(grantId, s.owner, api.commerce.history.guestPage)])).not.toMatch(/agreed|phone|paper slip/);
    }
    const voucher = await s.owner.query(api.commerce.history.staffPage, { target: { targetType: 'voucher', targetId: voucherId! }, paginationOpts: { numItems: 20, cursor: null } });
    expect(JSON.stringify(voucher)).not.toContain('agreed');
    // A package on the same bill that was never passed on: that yes was not about it.
    await s.t.run(ctx => ctx.db.patch(oil, { passedOnAt: undefined }));
    expect(await said(oil, s.owner)).toEqual(['transferredIn: Signed the paper slip']);
    // Whose words they are, for erasing them.
    const rows = await s.t.run(async ctx => [await ctx.db.query('commerceAdjustments').filter(q => q.eq(q.field('kind'), 'transfer')).first(), await ctx.db.query('orderReturns').first()]);
    expect(rows).toMatchObject([{ consent: { customerId: mia } }, { consentFrom: [noi] }]);
  });

  it('asks the new holder before a refund goes to the buyer', async () => {
    const s = await packageDesk();
    const { grantId, orderId, lineId } = await s.sellPackage(await s.guest('Mia'));
    await s.edit(grantId, { kind: 'transfer', input: { customerId: await s.guest('Noi'), consent: 'Yes' } });
    const parts = [{ kind: 'cancelPackage' as const, lineId }];
    expect(await s.owner.query(api.pos.commands.returnItems.preview, await s.selection(orderId, parts))).toMatchObject({ amount: 5_400_00, consentFrom: ['Noi'] });
    await expect(s.giveBack(orderId, parts)).rejects.toMatchObject(refusal('RETURN_CONSENT_REQUIRED'));
    await expect(s.cashier.mutation(api.pos.commands.returnItems.askManager, await s.selection(orderId, parts))).rejects.toMatchObject(refusal('RETURN_CONSENT_REQUIRED'));
    // A cashier's request carries the holder's yes to the manager and into the return.
    const { requestId } = await s.cashier.mutation(api.pos.commands.returnItems.askManager, await s.selection(orderId, parts, 'Noi agreed by phone'));
    await s.manager.mutation(api.pos.commands.returnItems.decideApproval, { requestId, decision: 'approve' });
    expect(await s.t.run(ctx => ctx.db.query('orderReturns').first())).toMatchObject({ status: 'authorized', consent: 'Noi agreed by phone' });
  });

  it('refuses to pass on a package sold as fixed to its guest', async () => {
    const s = await packageDesk();
    const { grantId } = await s.sellPackage(await s.guest('Mia'), { allowTransfer: false });
    expect((await s.packageSheet(grantId))!.edits.map(edit => edit.kind)).not.toContain('transfer');
    await expect(s.edit(grantId, { kind: 'transfer', input: { customerId: await s.guest('Noi'), consent: 'Yes' } })).rejects.toMatchObject(refusal('ADJUSTMENT_CLOSED'));
  });

  it('passes on only to a guest this person may open', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia'), noi = await s.guest('Noi');
    const { grantId } = await s.sellPackage(mia);
    const kai = await s.guest('Kai');
    await s.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'manager@example.com')).unique())!;
      await ctx.db.patch(grant._id, { customerAccess: CUSTOMER_PERMISSIONS.filter(key => key !== 'openAll') });
    });
    // Mia and Kai come tomorrow, so that day this manager may open them; Noi doesn't come.
    await s.visit(mia);
    await s.visit(kai);
    s.at(NOON + DAY);
    const pass = (customerId: typeof mia) => s.edit(grantId, { kind: 'transfer', input: { customerId, consent: 'Yes' } }, s.manager);
    await expect(pass(noi)).rejects.toMatchObject(refusal('customer_unavailable'));
    expect((await s.grant(grantId)).ownerId).toBe(mia);
    await pass(kai);
    expect((await s.grant(grantId)).ownerId).toBe(kai);
  });

  it('adds the paused days to the last day', async () => {
    const s = await packageDesk();
    const { grantId } = await s.sellPackage(await s.guest('Mia'));
    const { expiresAt } = await s.grant(grantId);
    await s.edit(grantId, { kind: 'pause', input: {} });
    s.at(NOON + 10 * DAY);
    await s.edit(grantId, { kind: 'resume', input: {} });
    expect(await s.grant(grantId)).toMatchObject({ expiresAt: expiresAt + 10 * DAY });
    expect((await s.grant(grantId)).pause).toBeUndefined();
  });

  it('compares a new last day with the one Resume would give today, so Extend never takes a day away', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    // Ends 10 January 2027; paused for 40 days, Resume would make it 19 February.
    const { grantId } = await s.sellPackage(mia, { days: 14 });
    await s.edit(grantId, { kind: 'pause', input: {} });
    s.at(NOON + 40 * DAY);
    const state = async () => (await s.owner.query(api.pos.customerHistory.customerBalances, { customerId: mia, today: resortTodayIso(Date.now()) }))!.items[0];
    expect(await state()).toMatchObject({ state: 'paused', balance: 5, expiresAt: bangkok('2027-02-20T00:00:00') });
    for (const lastDay of ['2027-02-06', '2027-02-19']) {
      await expect(s.edit(grantId, { kind: 'extend', input: { lastDay } }, s.manager)).rejects.toMatchObject(refusal('ADJUSTMENT_INVALID_INPUT'));
    }
    await expect(s.edit(grantId, { kind: 'shorten', input: { lastDay: '2027-02-19', consent: 'Agreed' } })).rejects.toMatchObject(refusal('ADJUSTMENT_INVALID_INPUT'));
    // The days up to today are in the new day already; only those from now on are added.
    await s.edit(grantId, { kind: 'extend', input: { lastDay: '2027-02-20' } }, s.manager);
    expect(await state()).toMatchObject({ state: 'paused', expiresAt: bangkok('2027-02-21T00:00:00') });
    s.at(NOON + 42 * DAY);
    await s.edit(grantId, { kind: 'shorten', input: { lastDay: '2027-02-21', consent: 'Agreed' } });
    await s.edit(grantId, { kind: 'resume', input: {} });
    expect((await s.grant(grantId)).expiresAt).toBe(bangkok('2027-02-22T00:00:00'));
  });

  it('stays named as paused at Checkout and in the Sold list, however long ago its old last day was', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const paused = await s.sellPackage(mia, { days: 14 }), ended = await s.sellPackage(mia, { days: 14, name: 'Ended' });
    await s.edit(paused.grantId, { kind: 'pause', input: {} });
    s.at(NOON + 90 * DAY);
    const { orderId } = await s.visitBill(await s.visit(mia));
    expect((await s.offered(orderId)).visits[0].options).toMatchObject([{ grantId: paused.grantId, left: 5, problem: { code: 'SESSION_PAUSED' } }]);
    expect((await s.packageSheet(ended.grantId))!.state).toBe('expired');
    const { page } = await s.owner.query(api.pos.vouchers.sold, { paginationOpts: { cursor: null, numItems: 20 } });
    expect(new Map(page.map(row => [row.kind === 'package' && row.grantId, row.state]))).toEqual(new Map([[paused.grantId, 'paused'], [ended.grantId, 'ended']]));
  });

  it('keeps the follow-up of a package that is paused past its old last day', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia, { days: 10 });
    const refresh = () => s.t.mutation(internal.pos.customerFollowUps.refreshChaseOne, { customerId: mia });
    const tasks = () => s.t.run(async ctx => (await ctx.db.query('followUps').collect()).map(row => row.status));
    await refresh();
    await s.owner.mutation(api.pos.customerFollowUps.updateChaseItem, { customerId: mia, item: { kind: 'expiring' }, action: { type: 'claim' }, expected: null });
    await s.edit(grantId, { kind: 'pause', input: {} });
    s.at(NOON + 20 * DAY);
    await refresh();
    expect(await tasks()).toEqual(['open']);
    // Resumed and really over: the task closes.
    await s.edit(grantId, { kind: 'resume', input: {} });
    s.at((await s.grant(grantId)).expiresAt + DAY);
    await refresh();
    expect(await tasks()).toEqual(['done']);
  });

  it('brings an ended package back as it was, or as goodwill when its money ended with it', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const kept = await s.sellPackage(mia);
    await s.settings({ preserveExpiredPackageValue: false });
    const lost = await s.sellPackage(mia);
    await s.cashierMay({ benefitEdit: 'cashier' });
    s.at((await s.grant(kept.grantId)).expiresAt + DAY);
    const later = { kind: 'extend' as const, input: { lastDay: '2027-07-31' } };
    await expect(s.edit(kept.grantId, later, s.cashier)).rejects.toMatchObject(refusal('NEEDS_MANAGER'));
    await s.edit(kept.grantId, later, s.manager);
    await s.edit(lost.grantId, later, s.manager);
    expect(await s.grant(kept.grantId)).toMatchObject({ paidUnits: 5, goodwillUnits: 0, expiresAt: bangkok('2027-08-01T00:00:00') });
    expect(await s.grant(lost.grantId)).toMatchObject({ paidUnits: 0, goodwillUnits: 5 });
    await expect(s.voidBill(lost.orderId)).rejects.toMatchObject(refusal('COMMERCE_VOID_RECONCILIATION_REQUIRED'));
    await s.useOne(lost.grantId, mia);
    expect((await s.uses(lost.grantId)).pop()).toMatchObject({ kind: 'use', bucket: 'goodwill' });
  });

  it('lets only the owner shorten it or take a service away, with the guest\'s consent', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia, { contents: [{ kind: 'session', units: 5, serviceIds: [s.services.thai, s.services.oil], durationMins: [60] }] });
    const narrow = { kind: 'narrowServices' as const, input: { serviceIds: [s.services.thai], consent: 'Mia agreed' } };
    const shorten = { kind: 'shorten' as const, input: { lastDay: '2027-01-31', consent: 'Mia agreed' } };
    for (const change of [narrow, shorten]) await expect(s.edit(grantId, change, s.manager)).rejects.toMatchObject(refusal('ADJUSTMENT_FORBIDDEN'));
    await expect(s.edit(grantId, { ...narrow, input: { ...narrow.input, consent: '' } })).rejects.toMatchObject(refusal('ADJUSTMENT_CONSENT_REQUIRED'));
    await s.edit(grantId, narrow);
    await s.edit(grantId, shorten);
    const grant = await s.grant(grantId);
    expect(grant).toMatchObject({ issuedTerms: { serviceIds: [s.services.thai] }, expiresAt: bangkok('2027-02-01T00:00:00') });
    expect(grant.grantServiceIds).toHaveLength(1);
    const row = await s.visitBill(await s.visit(mia, s.services.oil));
    expect((await s.offered(row.orderId)).visits).toEqual([]);
  });

  it('sends a cashier\'s change to a manager, who decides it in Approvals', async () => {
    const s = await packageDesk();
    const { grantId } = await s.sellPackage(await s.guest('Mia'));
    expect((await s.packageSheet(grantId, s.cashier))!.edits).toEqual([{ kind: 'extend', route: 'approval' }, { kind: 'pause', route: 'approval' }, { kind: 'addGoodwill', route: 'approval' }]);
    const ask = async () => {
      const asked = await s.edit(grantId, { kind: 'addGoodwill', input: { sessions: 2 } }, s.cashier);
      if (asked.status !== 'approvalRequired') throw new Error('The cashier changed it');
      return asked.requestId;
    };
    await s.manager.mutation(api.pos.staffApprovals.reject, { requestId: await ask(), reason: 'Not now' });
    expect((await s.grant(grantId)).goodwillUnits).toBe(0);
    expect(await s.manager.mutation(api.pos.staffApprovals.approve, { requestId: await ask() })).toEqual({ status: 'applied', replayed: false });
    expect(await s.grant(grantId)).toMatchObject({ paidUnits: 5, goodwillUnits: 2 });
    await expect(s.edit(grantId, { kind: 'transfer', input: { customerId: await s.guest('Noi'), consent: 'Yes' } }, s.cashier)).rejects.toMatchObject(refusal('ADJUSTMENT_FORBIDDEN'));
  });

  it('shows nothing and changes nothing at another branch', async () => {
    const s = await packageDesk();
    const { grantId } = await s.sellPackage(await s.guest('Mia'));
    await s.t.run(ctx => ctx.db.patch(grantId, { branchId: s.branches.town }));
    expect(await s.packageSheet(grantId, s.manager)).toBeNull();
    await expect(s.edit(grantId, { kind: 'pause', input: {} }, s.manager)).rejects.toMatchObject(refusal('ADJUSTMENT_TARGET_MISSING'));
  });

  it('is neither used nor read by staff of another branch, also when the screen names no branch', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { grantId, voucherId } = await s.sellPackage(mia, { price: 6_000_00, contents: [{ kind: 'session', units: 5, serviceIds: [s.services.thai], durationMins: [60] }, { kind: 'voucher', faceValue: 500_00 }] });
    await s.t.run(ctx => ctx.db.insert('staffGrants', { branchIds: [s.branches.town], role: 'manager', email: 'town@example.com', tokenIdentifier: 'town', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }));
    const town = s.t.withIdentity({ email: 'town@example.com', tokenIdentifier: 'town', emailVerified: true });
    const row = await s.visitBill(await s.visit(mia), undefined, town);
    await expect(s.use(row.lineId, grantId, {}, town)).rejects.toMatchObject({ data: { code: 'SESSION_WRONG_BRANCH', packageName: 'Thai 5', branchName: expect.any(String) } });
    expect(await s.t.run(ctx => ctx.db.get(row.orderId))).not.toHaveProperty('creditBranchId');
    const paginationOpts = { numItems: 20, cursor: null };
    for (const target of [{ targetType: 'grant' as const, targetId: grantId }, { targetType: 'voucher' as const, targetId: voucherId! }]) {
      for (const read of [api.commerce.history.staffPage, api.commerce.history.guestPage]) {
        expect((await s.manager.query(read, { target, paginationOpts })).page, target.targetType).toHaveLength(1);
        expect((await town.query(read, { target, paginationOpts })).page, target.targetType).toEqual([]);
      }
    }
  });

  it('leaves a paused or used package alone at night: only vouchers have a nightly end', async () => {
    const s = await packageDesk();
    const { grantId } = await s.sellPackage(await s.guest('Mia'));
    s.at((await s.grant(grantId)).expiresAt + DAY);
    await s.t.mutation(internal.pos.vouchers.expireVouchers, {});
    expect(await s.uses(grantId)).toHaveLength(1);
  });
});

describe('the demo resort', () => {
  it('has packages to try that a manager can open and save as they are, with selling off', async () => {
    const t = createHarness(convexTest);
    await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
    const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner', name: 'Owner' });
    const list = await owner.query(api.commerce.packages.packages, {});
    expect(list.selling).toEqual({ sessionPackages: 'off', mixedPackages: 'off' });
    expect(list.packages.map(row => [row.name, row.switch])).toEqual([['Spa day', 'mixedPackages'], ['5 Thai massages', 'sessionPackages'], ['10 long massages', 'sessionPackages']]);
    for (const row of list.packages) {
      const before = await t.run(async ctx => (await ctx.db.get((await ctx.db.get(row.packageId))!.currentVersionId!))!);
      const contents = row.parts.map(part => part.kind === 'session' ? { kind: part.kind, units: part.units, serviceIds: part.serviceIds, durationMins: part.durationMins! }
        : { kind: 'voucher' as const, faceValue: part.kind === 'voucher' ? part.faceValue : 0 });
      // One day longer: the editor makes the same contents and split as the seed did.
      await owner.mutation(api.commerce.packages.savePackage, { packageId: row.packageId, expectedRevision: row.revision, name: row.name, price: row.price, days: row.days + 1, allowTransfer: row.allowTransfer, onSale: true, contents });
      const after = await t.run(async ctx => (await ctx.db.get((await ctx.db.get(row.packageId))!.currentVersionId!))!);
      expect(after).toMatchObject({ version: 2, contents: before.contents, estimatedSplit: before.estimatedSplit });
    }
  });
});
