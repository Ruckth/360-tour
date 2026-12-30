// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id, TableNames } from '../_generated/dataModel';
import schema from '../schema';
import { resolveCommerceSettings } from '../commerce/model';
import { COMMERCE_LIMITS } from '../shared/commerce';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import * as finalize from './private/finalizeOrderPayment';

/*
 * The till's two calls (pos/commands/oneCallPayment) against the four they join: the same rows whichever way a sale is
 * taken, and the same end when a tap repeats, an answer is lost, two tills pay at once or a step is refused halfway.
 */
const modules = import.meta.glob('/convex/**/*.ts');
const { startAndArm, recordAndSettle } = api.pos.commands.oneCallPayment;
const start = api.pos.commands.startPaymentAttempt.startPaymentAttempt, arm = api.pos.commands.armPaymentLeg.armPaymentLeg;
const record = api.pos.commands.recordPaymentLeg.recordPaymentLeg, settle = api.pos.commands.settleOrder.settlePaymentAttempt;
const { takeOverPaymentAttempt } = api.pos.commands.handoverPaymentAttempt;
const A = { deviceKey: 'test-payment-device-aaaa', tabKey: 'test-payment-tab-aaaaaaaa' }, B = { deviceKey: 'test-payment-device-bbbb', tabKey: 'test-payment-tab-bbbbbbbb' };
const PRICE = 60_000, TOTE = 90_000;

// Nothing scheduled runs: what a sale sends later is compared as it was queued.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] }); vi.setSystemTime(new Date('2026-11-19T07:00:00Z')); vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000000'); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

/** A bill with a stay, a drink and a product in stock (so arming holds it and the sale takes it), and two tills. */
async function till({ onHand = 5, drinks = 1 } = {}) {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner', name: 'Desk Owner' });
  let orderId: Id<'orders'> | undefined;
  for (let i = 0; i < drinks; i += 1) ({ orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: `Tea ${i + 1}`, price: PRICE } }));
  const { variantId, bookingId, branchId } = await t.run(async ctx => {
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    const branchId = await seedTestBranch(ctx), categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
    const productId = await ctx.db.insert('products', { categoryId, name: 'Tote', status: 'active', vatProfile: 'standard', options: [], minPrice: TOTE, maxPrice: TOTE, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'Tote', price: TOTE, status: 'active', revision: 0 });
    await ctx.db.insert('stockLevels', { branchId, productId, variantId, onHand, revision: 0 });
    const propertyId = await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 30_000, currency: 'THB', maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
    const bookingId = await ctx.db.insert('bookings', {
      propertyId, guestName: 'Guest', guestPhone: '0812345678', guestPhoneDigits: '0812345678', guestEmail: 'guest@example.com', checkIn: '2026-12-01', checkOut: '2026-12-03',
      guests: 2, nights: 2, subtotal: 60_000, discountAmount: 0, total: 60_000, amountPaid: 0, amountRefunded: 0, currency: 'THB', paymentStatus: 'pending', confirmationCode: 'STAY', accessToken: 'test-only', status: 'confirmed', createdAt: Date.now(),
    });
    return { variantId, bookingId, branchId };
  });
  const { lineId } = await owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Tote', price: TOTE } });
  await t.run(async ctx => {
    await ctx.db.patch(lineId, { kind: 'product', variantId });
    // Goods from this branch: arming holds them.
    await ctx.db.patch(orderId!, { stockBranchId: branchId });
  });
  await owner.mutation(api.pos.commands.attach.attach, { orderId: orderId!, bookingId });
  const desk = async ({ deviceKey, tabKey }: typeof A) => {
    const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey });
    return { tillId, tabKey, load: { tillId, deviceKey } };
  };
  const [a, b] = [await desk(A), await desk(B)];
  const order = (await t.run(ctx => ctx.db.get(orderId!)))!;
  const quote: FunctionArgs<typeof start> = {
    orderId: order._id, ...a, clientKey: 'attempt-a', expectedRevision: order.revision, expectedDue: order.due, businessDate: resortTodayIso(), customers: [], vouchers: [],
    legs: [{ key: 'part-1', method: 'cash', amount: order.due }],
  };
  const all = (table: TableNames) => t.run(ctx => ctx.db.query(table).collect());
  return { t, owner, a, b, order, quote, variantId, all, payments: () => all('orderPayments'), attempts: () => all('paymentAttempts') };
}
const staffIdentity = (email: string) => ({ email, emailVerified: true, tokenIdentifier: `test|${email}` });
type Till = Awaited<ReturnType<typeof till>>;

/** Everything the database holds, but for when each row was written. */
const everything = ({ t }: Till) => t.run(async ctx => {
  const rows: Record<string, unknown[]> = {};
  for (const table of Object.keys(schema.tables) as TableNames[]) {
    const found = await ctx.db.query(table).collect();
    if (found.length) rows[table] = found.map(row => ({ ...row, _creationTime: 0 }));
  }
  return rows;
});
/** The bill's first part put out in one call; what its later steps are sent with. */
async function out(shop: Till, quote = shop.quote) {
  const both = await shop.owner.mutation(startAndArm, { ...quote, legKey: quote.legs[0].key });
  if (both.started.status !== 'ready' || both.armed?.status !== 'instruct') throw new Error(JSON.stringify(both));
  const { attemptId, ownerRevision } = both.started.attempt;
  return { attemptId, ownerRevision, tillId: quote.tillId, tabKey: quote.tabKey! };
}
const taken = (shop: Till, legKey = 'part-1') => ({ legKey, outcome: 'taken' as const, received: shop.quote.legs.find(leg => leg.key === legKey)?.amount ?? shop.order.due });

it('leaves the same rows as the four calls: payment, stock, stay, history and what is sent later', async () => {
  const apart = await till(), together = await till();
  const { legs: [{ key: legKey }] } = apart.quote;
  const started = await apart.owner.mutation(start, apart.quote);
  if (started.status !== 'ready') throw new Error(JSON.stringify(started));
  const { attemptId, ownerRevision } = started.attempt, own = { attemptId, ownerRevision, tillId: apart.a.tillId, tabKey: apart.a.tabKey };
  const armed = await apart.owner.mutation(arm, { ...own, load: apart.a.load, legKey });
  const both = await together.owner.mutation(startAndArm, { ...together.quote, legKey });
  expect(both).toEqual({ started, armed });
  expect(await everything(together)).toEqual(await everything(apart));
  // The product is held for this part, once.
  expect((await everything(together)).stockReservations).toHaveLength(1);

  const recorded = await apart.owner.mutation(record, { ...own, ...taken(apart) });
  const settled = await apart.owner.mutation(settle, { ...own, notifyGuest: true });
  expect(settled).toMatchObject({ status: 'settled', receiptNumber: 1 });
  expect(await together.owner.mutation(recordAndSettle, { ...own, ...taken(together), notifyGuest: true })).toEqual({ recorded, settled });
  const rows = await everything(together);
  expect(rows).toEqual(await everything(apart));
  expect(rows.orderPayments).toHaveLength(1);
  expect(rows.stockLevels).toMatchObject([{ onHand: 4 }]);
  expect(rows.bookings).toMatchObject([{ amountPaid: 60_000 }]);
  expect(await together.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect()).then(jobs => jobs.map(job => job.name))).toEqual(
    await apart.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect()).then(jobs => jobs.map(job => job.name)));
}, 30_000);

it('a repeated tap starts one payment and gives one instruction', async () => {
  const shop = await till(), args = { ...shop.quote, legKey: 'part-1' };
  const taps = await Promise.all([shop.owner.mutation(startAndArm, args), shop.owner.mutation(startAndArm, args)]);
  expect(taps.map(({ armed }) => armed?.status)).toEqual(['instruct', 'check_previous']);
  expect(taps[1].started).toMatchObject({ status: 'ready', replayed: true });
  // Tapped again after a reload, under a key of its own: still the same payment.
  expect(await shop.owner.mutation(startAndArm, { ...args, clientKey: 'attempt-again' })).toMatchObject({ started: { status: 'resume_required' }, armed: { status: 'check_previous' } });
  expect(await shop.attempts()).toMatchObject([{ legs: [{ state: 'instructed' }] }]);
  expect(await shop.all('stockReservations')).toHaveLength(1);
}, 30_000);

it('a repeated Confirm records one payment and gives the same receipt, however often it is sent', async () => {
  const shop = await till(), own = await out(shop), args = { ...own, ...taken(shop) };
  const [first, second] = await Promise.all([shop.owner.mutation(recordAndSettle, args), shop.owner.mutation(recordAndSettle, args)]);
  expect(first).toMatchObject({ recorded: { status: 'recorded', replayed: false }, settled: { status: 'settled', replayed: false, receiptNumber: 1 } });
  expect(second).toMatchObject({ recorded: { status: 'recorded', replayed: true }, settled: { status: 'settled', replayed: true, receiptNumber: 1 } });
  const after = await everything(shop);
  // The till's own way out when no answer comes: the part alone, then the sale alone.
  expect(await shop.owner.mutation(record, args)).toMatchObject({ status: 'recorded', replayed: true });
  expect(await shop.owner.mutation(settle, own)).toMatchObject({ status: 'settled', replayed: true, receiptNumber: 1 });
  expect(await everything(shop)).toEqual(after);
  expect(await shop.payments()).toMatchObject([{ method: 'cash', amount: shop.order.due }]);
  expect(await shop.all('stockLevels')).toMatchObject([{ onHand: 4 }]);
}, 30_000);

it('two tills at once: one takes the payment, the other is told who has it and gets no instruction', async () => {
  const shop = await till();
  const [mine, theirs] = await Promise.all([
    shop.owner.mutation(startAndArm, { ...shop.quote, legKey: 'part-1' }),
    shop.owner.mutation(startAndArm, { ...shop.quote, ...shop.b, clientKey: 'attempt-b', legKey: 'part-1' }),
  ]);
  expect([mine.armed?.status, theirs]).toMatchObject(['instruct', { started: { status: 'in_progress_elsewhere' }, armed: null }]);
  expect(await shop.attempts()).toMatchObject([{ tillId: shop.a.tillId, legs: [{ state: 'instructed' }] }]);
  if (mine.started.status !== 'ready') throw new Error('not started');
  const { attemptId } = mine.started.attempt;
  // The other till can't confirm it either, until it takes the payment over; then the first one can't.
  const onB = { attemptId, tillId: shop.b.tillId, tabKey: shop.b.tabKey }, onA = { attemptId, tillId: shop.a.tillId, tabKey: shop.a.tabKey };
  expect(await shop.owner.mutation(recordAndSettle, { ...onB, ownerRevision: 0, ...taken(shop) })).toMatchObject({ recorded: { status: 'refused', code: 'in_progress_elsewhere' }, settled: null });
  expect(await shop.owner.mutation(takeOverPaymentAttempt, { orderId: shop.order._id, expectedOwnerRevision: 0, stoppedPreviousOperator: true, ...shop.b })).toMatchObject({ status: 'taken_over' });
  expect(await shop.owner.mutation(recordAndSettle, { ...onA, ownerRevision: 0, ...taken(shop) })).toMatchObject({ recorded: { status: 'refused', code: 'payment_handed_over' }, settled: null });
  expect(await shop.payments()).toEqual([]);
  expect(await shop.owner.mutation(recordAndSettle, { ...onB, ownerRevision: 1, ...taken(shop) })).toMatchObject({ settled: { status: 'settled', receiptNumber: 1 } });
  expect(await shop.payments()).toHaveLength(1);
}, 30_000);

it('asks for the same rights as each step: nobody outside the team, no page without its till, no one whose work was taken away', async () => {
  const shop = await till(), args = { ...shop.quote, legKey: 'part-1' };
  await expect(shop.t.mutation(startAndArm, args)).rejects.toThrow();
  const guest = shop.t.withIdentity({ email: 'guest@example.com', emailVerified: true, tokenIdentifier: 'guest' });
  await expect(guest.mutation(startAndArm, args)).rejects.toThrow();
  expect(await shop.owner.mutation(startAndArm, { ...args, load: undefined })).toMatchObject({ started: { status: 'refused', code: 'TILL_NEEDS_RELOAD' }, armed: null });
  expect(await shop.attempts()).toEqual([]);
  const own = await out(shop);
  await expect(shop.t.mutation(recordAndSettle, { ...own, ...taken(shop) })).rejects.toThrow();
  await expect(guest.mutation(recordAndSettle, { ...own, ...taken(shop) })).rejects.toThrow();
  await shop.t.run(async ctx => {
    await ctx.db.insert('staffGrants', { branchIds: [await seedTestBranch(ctx)], email: 'nok@example.com', tokenIdentifier: staffIdentity('nok@example.com').tokenIdentifier, role: 'cashier', revision: 1, createdAt: 0, updatedAt: 0, updatedByEmail: 'owner@example.com' });
  });
  // Another person on the same till and tab is another operator.
  expect(await shop.t.withIdentity(staffIdentity('nok@example.com')).mutation(recordAndSettle, { ...own, ...taken(shop) })).toMatchObject({ recorded: { status: 'refused' }, settled: null });
  expect(await shop.payments()).toEqual([]);
  expect(await shop.attempts()).toMatchObject([{ legs: [{ state: 'instructed' }] }]);
}, 30_000);

it('a bill that changed meanwhile starts nothing', async () => {
  const shop = await till();
  await shop.owner.mutation(api.pos.commands.addItem.addItem, { orderId: shop.order._id, item: { kind: 'extra', name: 'Oil', price: 10_000 } });
  expect(await shop.owner.mutation(startAndArm, { ...shop.quote, legKey: 'part-1' })).toMatchObject({ started: { status: 'refused' }, armed: null });
  expect(await shop.attempts()).toEqual([]);
  expect(await shop.all('stockReservations')).toEqual([]);
}, 30_000);

it('refused halfway while starting: the payment is this till’s, nothing is asked of the guest, and arming alone goes on from there', async () => {
  // One tote on the bill and none on record: in Warn someone has to say it is in their hand.
  const shop = await till({ onHand: 0 });
  const both = await shop.owner.mutation(startAndArm, { ...shop.quote, legKey: 'part-1' });
  expect(both).toMatchObject({ started: { status: 'ready', replayed: false }, armed: { status: 'confirm_stock', shortages: [{ variantId: shop.variantId }] } });
  expect(await shop.attempts()).toMatchObject([{ status: 'collecting', legs: [{ state: 'planned' }] }]);
  if (both.started.status !== 'ready') throw new Error('not started');
  const { attemptId, ownerRevision } = both.started.attempt, own = { attemptId, ownerRevision, tillId: shop.a.tillId, tabKey: shop.a.tabKey };
  expect(await shop.owner.mutation(settle, own)).toMatchObject({ status: 'refused', code: 'payment_incomplete' });
  const stockReview = [{ variantId: shop.variantId, quantity: 1, onHandSeen: 0 }];
  expect(await shop.owner.mutation(arm, { ...own, load: shop.a.load, legKey: 'part-1', stockReview })).toMatchObject({ status: 'instruct' });
  // Ticked before the tap, the same goes through in one call.
  const ticked = await till({ onHand: 0 });
  expect(await ticked.owner.mutation(startAndArm, { ...ticked.quote, legKey: 'part-1', stockReview: [{ ...stockReview[0], variantId: ticked.variantId }] })).toMatchObject({ armed: { status: 'instruct' } });
}, 30_000);

it('refused halfway while saving: the money is on record, the bill is not paid, and the till hears why', async () => {
  const shop = await till(), own = await out(shop);
  await shop.t.run(async ctx => {
    const settings = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(settings._id, { saleSwitches: { ...settings.saleSwitches, products: 'off' } });
  });
  const answer = await shop.owner.mutation(recordAndSettle, { ...own, ...taken(shop) });
  expect(answer).toMatchObject({ recorded: { status: 'recorded' }, settled: { status: 'refused' } });
  expect(await shop.attempts()).toMatchObject([{ status: 'refused', refusal: { code: expect.any(String) }, legs: [{ state: 'taken', received: shop.order.due }] }]);
  expect(await shop.payments()).toEqual([]);
  expect(await shop.t.run(ctx => ctx.db.get(shop.order._id))).toMatchObject({ status: 'draft', activeAttemptId: own.attemptId });
  // Sent again it says the same, and no second part is recorded.
  expect(await shop.owner.mutation(recordAndSettle, { ...own, ...taken(shop) })).toMatchObject({ recorded: { replayed: true }, settled: null });
  expect(await shop.owner.mutation(settle, own)).toMatchObject({ status: 'refused' });
}, 30_000);

it('a sale that breaks while it is saved undoes only itself: the money stays on record and saving alone finishes it', async () => {
  const shop = await till(), own = await out(shop);
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const write = finalize.writeOrderPayment;
  // It breaks after its rows are written, so what is left of them shows.
  const broken = vi.spyOn(finalize, 'writeOrderPayment').mockImplementation(async (...args) => { await write(...args); throw new Error('broken'); });
  expect(await shop.owner.mutation(recordAndSettle, { ...own, ...taken(shop) })).toMatchObject({ recorded: { status: 'recorded', replayed: false }, settled: null });
  expect(log).toHaveBeenCalledWith(expect.stringContaining('settle'), expect.any(String));
  expect(await shop.payments()).toEqual([]);
  expect(await shop.attempts()).toMatchObject([{ status: 'collecting', legs: [{ state: 'taken' }] }]);
  expect(await shop.all('stockLevels')).toMatchObject([{ onHand: 5 }]);
  expect(await shop.all('bookings')).toMatchObject([{ amountPaid: 0 }]);
  broken.mockRestore();
  expect(await shop.owner.mutation(settle, own)).toMatchObject({ status: 'settled', receiptNumber: 1 });
  expect(await shop.payments()).toHaveLength(1);
}, 30_000);

it('a part of a split is only recorded; the last one saves the sale', async () => {
  const shop = await till();
  shop.quote.legs = [{ key: 'part-1', method: 'cash', amount: 50_000 }, { key: 'part-2', method: 'card', amount: shop.order.due - 50_000 }];
  const own = await out(shop);
  expect(await shop.owner.mutation(recordAndSettle, { ...own, ...taken(shop) })).toMatchObject({ recorded: { status: 'recorded' }, settled: null });
  expect(await shop.attempts()).toMatchObject([{ status: 'collecting', legs: [{ state: 'taken' }, { state: 'planned' }] }]);
  expect(await shop.payments()).toEqual([]);
  expect(await shop.owner.mutation(arm, { ...own, load: shop.a.load, legKey: 'part-2' })).toMatchObject({ status: 'instruct' });
  // Not taken, or nobody knows: a person decides what comes next.
  for (const outcome of ['unknown', 'declined'] as const) expect(await shop.owner.mutation(recordAndSettle, { ...own, legKey: 'part-2', outcome })).toMatchObject({ recorded: { status: 'recorded' }, settled: null });
  expect(await shop.payments()).toEqual([]);
  const plan = api.pos.commands.changePaymentPlan.changePaymentPlan;
  await shop.owner.mutation(plan, { ...own, legs: [{ key: 'part-3', method: 'promptpay', amount: shop.order.due - 50_000 }] });
  await shop.owner.mutation(arm, { ...own, load: shop.a.load, legKey: 'part-3' });
  expect(await shop.owner.mutation(recordAndSettle, { ...own, legKey: 'part-3', outcome: 'taken' })).toMatchObject({ settled: { status: 'settled', receiptNumber: 1 } });
  expect(await shop.payments()).toMatchObject([{ method: 'cash', amount: 50_000 }, { method: 'promptpay', amount: shop.order.due - 50_000 }]);
}, 30_000);

it('takes the largest bill, each step inside its own reading limit as before', async () => {
  const shop = await till({ drinks: COMMERCE_LIMITS.sale.rows - 2 });
  const own = await out(shop);
  expect(await shop.owner.mutation(recordAndSettle, { ...own, ...taken(shop) })).toMatchObject({ recorded: { status: 'recorded' }, settled: { status: 'settled', receiptNumber: 1 } });
  expect(await shop.payments()).toMatchObject([{ amount: shop.order.due }]);
}, 60_000);
