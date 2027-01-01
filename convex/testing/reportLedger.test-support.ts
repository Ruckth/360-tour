import { omit } from 'convex-helpers';
import { convexTest } from 'convex-test';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { insertRow } from '../../tests/support/schema-rows';
import type { Doc, Id, TableNames } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import schema from '../schema';
import { addDays } from '../shared/dates';
import { REPORT_TABLES, REPORT_TABLE_NAMES, type ReportTable } from '../shared/reportSources';
import { resortDateTime } from '../shared/time';
import { expectSameMissing, expectSameProfit, expectSameReports, expectStoredRows, random, rangesOf } from './reportCompare.test-support';
import { reportsOn } from './reports.test-support';

/**
 * Random ledgers written straight into the tables, in every shape the schema allows and code can write: both VAT
 * versions, ranged products and their pick-ups, voucher tenders and refunds, returns paid out on other days, corrected
 * tenders and days, pending refunds, stay money on bills, money in another currency, voided bills; delivered visits paid
 * before, on or after the day, by a package, taken off it and paid again, with every kind of cost, and with add-ons not paid yet, paid with it or on rows of a bill and given back there; bills with a visit a package pays for; fees; merged customers. Then one watched
 * field of one row is changed or a row deleted, again and again: the stored rows must follow every one of them.
 */
const FIRST = '2026-10-05', LAST = 80;
type Random = ReturnType<typeof random>;

/** `stubs`: rows that others only need to point at. They hold no money, so they are no sales. */
async function names(ctx: MutationCtx, stubs: Map<string, string>) {
  const add = <T extends TableNames>(table: T, set: Record<string, unknown>) => insertRow(ctx, table, set, stubs);
  for (const table of ['bookings', 'appointments'] as const) stubs.set(table, await add(table, { amountPaid: 0 }));
  const at = { createdAt: 1, updatedAt: 1, updatedByEmail: 'x@example.com' };
  const campaigns = [await add('marketingCampaigns', { name: 'One', status: 'active', ...at }), await add('marketingCampaigns', { name: 'Two', status: 'ended', ...at })];
  const coupons = await Promise.all(campaigns.map((campaignId, index) => add('coupons', { campaignId, code: `CODE${index}`, status: 'archived', ...at })));
  const links = await Promise.all(campaigns.map((campaignId, index) => add('marketingLinks', { campaignId, slug: `link-${index}`, name: `Link ${index}`, status: 'archived', ...at })));
  const services = [await add('services', { name: 'Massage' }), await add('services', { name: 'Facial' })];
  // Costs from a day on, some entered for days already closed. The second service has none in its first weeks.
  const schedules = await Promise.all(([[0, 0], [0, 25], [0, 25], [1, 30], [1, 60]] as const).map(([service, day], index) => add('serviceCostSchedules', { serviceId: services[service], from: addDays(FIRST, day), staff: 1000 * index, materials: 700, tools: 30 + index })));
  const customers = await Promise.all(Array.from({ length: 9 }, (_, index) => add('customers', { name: `Customer ${index}`, ...at })));
  // Merged on one after the other, some of them after visits on both sides.
  for (const [from, to, day] of [[8, 7, 10], [7, 6, 30], [5, 4, 50]] as const) await ctx.db.patch(customers[from]!, { mergedInto: customers[to], mergedAt: resortDateTime(addDays(FIRST, day), '12:00') });
  return {
    services, schedules, customers, campaigns, coupons, links, properties: [await add('properties', { slug: 'a', name: 'A' }), await add('properties', { slug: 'b', name: 'B' })],
    staff: [await add('staff', { name: 'One' }), await add('staff', { name: 'Two' })],
    voucher: await add('vouchers', {}), plan: await add('membershipPlans', { name: 'Gold' }), chat: await add('conversations', {}), returned: await add('orderReturns', {}), session: await add('sessionGrants', { ownerId: customers[0] }), service: services[0]!,
    addOn: await add('serviceAddOns', { name: 'Hot stones' }), /** The visit of an add-on's row that nothing else is about. */ quiet: await add('appointments', { amountPaid: 0 }),
  };
}
type Names = Awaited<ReturnType<typeof names>> & { stubs: Map<string, string>; /** Visits that led to a stay; one can lead to two. */ shared: { id: Id<'marketingSessions'>; startedAt: number }[]; /** What a package visit is made from, which nothing changes once it is sold or used. */ fixed: Set<string> };

const TERMS = { preserveExpiredPackageValue: true, unusedFullRefundDays: 7, refundDueDays: { cashOrTransfer: 15, card: 45 }, packageValidityDays: 180, voucherValidityDays: 365, allowSessionTransfer: true, packageSplit: 'voucherFaceValue', packageVatTiming: 'atSale', pointsVatTreatment: 'discount', pointsExpiryMonths: 12 };
const shares = (paidShare: number, vatBase = paidShare) => ({ paidShare, vatBase, tenderCells: [], returnedUnits: 0, returnedAmount: 0 });
const snapshotOf = (more: Record<string, unknown>) => ({ label: 'Item', settingsRevision: 1, terms: TERMS, chosenVariants: [], contents: [], goodwillDiscounts: [], ...more });
/** The days of the ledger, and rows whose other fields are dull. */
const tools = (ctx: MutationCtx, { int }: Random, n: Names) => ({
  add: <T extends TableNames>(table: T, set: Record<string, unknown>) => insertRow(ctx, table, set, n.stubs),
  dayAt: (from = 0) => int(from, LAST), time: (day: number) => resortDateTime(addDays(FIRST, day), `${int(10, 22)}:${int(10, 59)}`), iso: (day: number) => addDays(FIRST, day),
});

/** One visit as it was delivered, paid and given back, and now and then a fee on a bill. */
async function delivery(ctx: MutationCtx, r: Random, n: Names) {
  const { int, pick, chance, parts } = r, { add, dayAt, time, iso } = tools(ctx, r, n);
  const day = dayAt(), end = time(day) + int(30, 120) * 60_000, price = int(100, 300_000), currency = chance(0.06) ? 'USD' : 'THB', serviceId = pick(n.services);
  const costs = () => ({ staff: int(0, 40_000), materials: int(0, 9000), tools: int(0, 900) }), person = chance(0.85) ? pick(n.customers) : undefined;
  const visit = async (more: Record<string, unknown>) => {
    const id = await add('appointments', { serviceId, staffId: n.staff[0], status: 'completed', end, price, currency, serviceNameSnapshot: pick(['Massage', 'Long massage']), confirmationCode: `V${int(1, 999)}`, source: pick(['admin', 'web']),
      ...(person ? { [chance(0.7) ? 'attendeeId' : 'reportCustomerId']: person } : {}), ...(chance(0.2) ? { actualCosts: { ...costs(), version: int(1, 3) } } : chance(0.4) ? { costScheduleId: pick(n.schedules) } : {}), amountPaid: 0, amountRefunded: 0, ...more });
    if (chance(0.4)) for (const amount of parts(int(1, 40_000), 2)) await add('commissionEntries', { sourceKey: `appointment:${id}`, appointmentId: id, amount: chance(0.2) ? -amount : amount });
    return id;
  };
  const paid = async (appointmentId: Id<'appointments'>, amount: number, at: number) => {
    for (const part of parts(amount, 2)) await add('appointmentPayments', { appointmentId, amount: part, currency, method: pick(['cash', 'card']), status: 'recorded', effectiveAt: at, recordedAt: at });
  };
  const extra = () => ({ addOns: parts(int(100, 60_000), 2).map(price => ({ addOnId: n.addOn, name: 'Hot stones', minutes: 15, price })) });
  /** Add-ons paid on rows of their own; the visit notes what they took and gave back in the same command, so nothing changes the rows alone. */
  const billed = async (id: Id<'appointments'>) => {
    const sold = extra(), billDay = dayAt(), at = time(billDay), total = sold.addOns.reduce((sum, item) => sum + item.price, 0), orderId = await add('orders', { status: 'paid', currency, total, orderNumber: 1, paidAt: at, createdAt: at, updatedAt: at });
    await add('orderPayments', { orderId, method: 'cash', amount: total, createdAt: at });
    let refunded = 0;
    for (const { name, price } of sold.addOns) {
      const lineId = await add('orderLines', { orderId, kind: 'appointment', addOnAppointmentId: id, name, unitPrice: price, qty: 1, currency, saleSnapshot: snapshotOf(shares(price)) });
      n.fixed.add(lineId);
      if (chance(0.4)) for (const amount of parts(int(1, price), 2)) { n.fixed.add(await add('orderRefunds', { orderId, lineId, method: 'cash', amount, currency, businessDate: iso(dayAt(billDay)) })); refunded += amount; }
    }
    await ctx.db.patch(id, { ...sold, paymentStatus: 'paid', addOnsBilled: total, ...(chance(0.7) ? { addOnsVat: int(0, Math.floor(total / 10)) } : {}), ...(refunded ? { addOnsRefunded: refunded } : {}) });
  };
  if (currency === 'THB' && chance(0.3)) {
    // Bought with something else on the bill; then used, now and then taken off the visit, used again, or paid for after all.
    const units = int(1, 5), content = (contentKey: string, paidShare: number) => ({ contentKey, label: contentKey, units, vatProfile: 'standard', ...shares(paidShare, chance(0.8) ? paidShare : 0) });
    const contents = [content('sessions', int(100, 500_000)), content('robe', int(0, 90_000))], share = contents.reduce((sum, part) => sum + part.paidShare, 0), water = int(100, 9000), bought = time(int(0, day));
    const orderId = await add('orders', { status: 'paid', currency, total: share + water, orderNumber: 1, paidAt: bought, createdAt: bought, updatedAt: bought });
    await add('orderPayments', { orderId, method: 'cash', amount: share + water, createdAt: bought });
    const line = async (kind: string, amount: number, more: Record<string, unknown> = {}) => { const id = await add('orderLines', { orderId, kind, name: kind, unitPrice: amount, qty: 1, currency, sellerId: n.staff[0], saleSnapshot: snapshotOf({ ...shares(amount), ...more }) }); n.fixed.add(id); return id; };
    const lineId = await line('package', share, { contents, vatBase: contents.reduce((sum, part) => sum + part.vatBase, 0) }), grantId = await add('sessionGrants', { orderId, lineId, contentKey: 'sessions', ownerId: person ?? n.customers[0] });
    await line('extra', water);
    const id = await visit({ attendeeId: person ?? n.customers[0], reportCustomerId: undefined });
    const redeem = (at: number) => { const before = int(1, units), goodwill = chance(0.15); return add('sessionUses', { grantId, kind: 'use', ...(goodwill ? { bucket: 'goodwill' } : { bucket: 'paid', unit: units - before + 1 }), createdAt: at, before: { paid: before, goodwill: 1 }, after: { paid: goodwill ? before : before - 1, goodwill: goodwill ? 0 : 1 } }); };
    let at = time(int(Math.max(0, day - 3), LAST)), useId = await redeem(at), taken = 0;
    for (; taken < 2 && chance(0.4); taken++) {
      const visitOrder = await add('orders', { status: 'paid', currency, total: 0, paidAt: at, createdAt: at, updatedAt: at }), visitLine = await add('orderLines', { orderId: visitOrder, kind: 'appointment', appointmentId: id, unitPrice: 0, qty: 1, currency });
      n.fixed.add(visitLine);
      at += int(1, 9) * 86_400_000;
      await add('orderReturns', { orderId: visitOrder, status: 'completed', completedAt: at, visitReturns: [{ appointmentId: id, lineId: visitLine, expectedRevision: 0, amount: 0, restore: { useId, grantId, grantRevision: 0 } }] });
      await ctx.db.patch(id, { restoredCoverageAt: at, financialRevision: taken + 1 });
      if (chance(0.5)) { at += int(1, 5) * 3_600_000; useId = await redeem(at); } else {
        // Paid for with money instead, on the day of the visit at the earliest.
        if (chance(0.6)) { const on = Math.max(end, at + int(1, 90) * 3_600_000); await ctx.db.patch(id, { amountPaid: price, paidAt: on, receiptVatShare: int(0, Math.floor(price / 10)), paidBy: 'x' }); await paid(id, price, on); }
        return;
      }
    }
    await ctx.db.patch(id, { coverage: { useId, grantId } });
    if (chance(0.3)) await billed(id);
    return;
  }
  if (chance(0.15)) {
    const at = time(day), orderId = await add('orders', { status: pick(['paid', 'paid', 'void']), ...(chance(0.1) ? { voidUnreceived: true } : {}), currency, total: price, orderNumber: int(1, 999), paidAt: at, createdAt: at, updatedAt: at, ...(chance(0.3) ? { paymentEffectiveAt: time(dayAt()) } : {}) });
    await add('orderPayments', { orderId, method: 'cash', amount: price, createdAt: at });
    for (const amount of parts(price, 3)) {
      const vatBase = pick([amount, 0]), lineId = await add('orderLines', { orderId, kind: 'extra', name: 'Fee', unitPrice: amount, qty: 1, currency, ...(chance(0.8) ? { fee: { kind: 'no_show', by: 'x', at }, feeAppointmentId: n.stubs.get('appointments') } : {}), ...(chance(0.7) ? { saleSnapshot: snapshotOf(shares(amount, vatBase)) } : {}) });
      if (chance(0.4)) for (const back of parts(int(1, amount), 2)) await add('orderRefunds', { orderId, lineId, method: 'cash', amount: back, currency, businessDate: iso(dayAt(day)) });
    }
    return;
  }
  const ranged = chance(0.2), final = chance(0.7), at = time(dayAt());
  // Paid on the visit itself, in one payment with its massage.
  const withIt = !ranged && chance(0.2) ? extra() : null, more = withIt?.addOns.reduce((sum, item) => sum + item.price, 0) ?? 0, got = chance(0.8) ? ranged ? int(1, price * 2) : price + more : 0;
  const id = await visit({ amountPaid: got, ...(got && !ranged ? { paymentStatus: 'paid' } : {}), ...(withIt ? { ...withIt, ...(got ? { addOnsPaid: more } : {}) } : {}), ...(got ? { paidAt: at, ...(chance(0.5) ? { paidBy: 'x', receiptVatShare: int(0, Math.floor(price / 10)) } : {}) } : {}), ...(ranged ? { 'rangeOffer.currency': currency, ...(final ? { 'rangeFinal.total': price } : {}) } : {}) });
  if (!got) return;
  await paid(id, got, at);
  if (!ranged && !withIt && currency === 'THB' && chance(0.25)) await billed(id);
  if (!chance(0.4)) return;
  // What is on its way back is in the visit's sum too. A sum above its rows is money given back before they were kept.
  const back = int(1, got), rows = parts(back, 3), old = rows.length > 1 && chance(0.3) ? rows.pop()! : 0, on = time(dayAt(day));
  for (const amount of rows) { const when = time(dayAt(Math.max(0, day - 2))); await add('appointmentRefunds', { appointmentId: id, method: 'cash', status: pick([undefined, 'recorded', 'pending', 'confirmed']), amount, currency, effectiveAt: when, recordedAt: when }); }
  await ctx.db.patch(id, { amountRefunded: rows.reduce((sum, amount) => sum + amount, 0) + old, ...(chance(0.7) ? { refundedAt: on } : {}) });
}

/** One bill, stay or visit with everything on it. */
async function sale(ctx: MutationCtx, r: Random, n: Names) {
  const { int, pick, chance, parts } = r, { add, dayAt, time, iso } = tools(ctx, r, n);
  const day = dayAt(), at = time(day), currency = chance(0.08) ? 'USD' : 'THB', total = int(100, 500_000);
  const promotion = (of: number) => chance(0.3) ? { 'promotion.couponId': pick(n.coupons), 'promotion.code': 'CODE', 'promotion.discount': int(1, of), ...(chance(0.5) ? { 'promotion.viaLinkId': pick(n.links) } : {}) } : {};
  const stay = async (more: Record<string, unknown> = {}) => {
    const tracked = chance(0.4), touch = (link: number) => ({ linkId: n.links[link]!, campaignId: n.campaigns[link]!, slug: `link-${link}`, campaignName: 'One', source: 'print', medium: 'qr', entry: 'qr' }), startedAt = Math.max(resortDateTime(FIRST, '10:00'), at - int(0, 20) * 86_400_000);
    const coupon = omit(promotion(total) as Record<string, unknown>, ['promotion.viaLinkId']);
    const ranged = chance(0.2), done = chance(0.6);
    const visited = tracked ? chance(0.2) && n.shared.length ? pick(n.shared) : { id: await add('marketingSessions', { visitorKey: 'visit', startedAt }), startedAt } : null;
    if (visited) n.shared.push(visited);
    return add('bookings', { propertyId: pick(n.properties), guestName: `Guest ${int(1, 99)}`, currency, total, subtotal: total, createdAt: at, amountPaid: total, amountRefunded: 0, status: 'confirmed', confirmationCode: chance(0.8) ? 'STAY' : undefined,
      source: pick([undefined, 'web', 'admin', 'line']), ...(chance(0.2) ? { chatSessionId: n.chat } : {}), ...coupon,
      ...(ranged ? { 'rangeOffer.currency': currency, ...(done ? { 'rangeFinal.total': total, paidAt: time(dayAt(day)) } : {}) } : {}),
      ...(chance(0.2) ? { 'priceOverride.total': total } : {}), ...(chance(0.3) ? { heardFrom: 'friend' } : {}),
      ...(tracked ? { marketingAttribution: { model: 'last_touch_30d@1', evidence: pick(['tracked', 'current_link']), sessionId: visited!.id, session: { startedAt: visited!.startedAt, linkId: n.links[0], campaignId: n.campaigns[0] }, ...(chance(0.7) ? { last: touch(0), first: touch(1) } : {}), capturedAt: at } } : {}), ...more });
  };
  const back = (from: number, amount: number) => { const on = int(from, LAST); return { amount, currency, effectiveAt: time(on), recordedAt: time(on), businessDate: iso(on), createdAt: time(on) }; };

  const kind = pick(['bill', 'bill', 'bill', 'stay', 'visit'] as const);
  if (kind === 'stay') {
    const bookingId = await stay();
    // Now and then money with no payment row: it can't be placed on a day, so the reports must name it.
    if (currency === 'THB' && chance(0.08)) return;
    for (const amount of parts(total, 3)) {
      const on = time(dayAt(day));
      await add('bookingPayments', { bookingId, amount, currency, method: pick(['cash', 'transfer', 'stripe']), origin: pick(['manual', 'online']), status: chance(0.85) ? 'recorded' : 'cancelled', effectiveAt: on, recordedAt: on });
    }
    if (!await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).filter(q => q.eq(q.field('status'), 'recorded')).first()) await add('bookingPayments', { bookingId, amount: total, currency, method: 'cash', origin: 'manual', status: 'recorded', effectiveAt: at, recordedAt: at });
    if (chance(0.7)) await add('bookingRefunds', { bookingId, method: pick(['cash', 'transfer']), ...back(day, int(1, total)), paymentId: (await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).first())!._id });
    return;
  }
  const visit = async (more: Record<string, unknown>) => add('appointments', { serviceId: n.service, staffId: n.staff[0], guestName: `Guest ${int(1, 99)}`, serviceNameSnapshot: 'Massage', currency, amountPaid: 0, amountRefunded: 0, createdAt: at, ...(chance(0.3) ? { bookingId: await stay({ amountPaid: 0, currency: 'THB' }) } : {}), ...more });
  if (kind === 'visit') {
    const ranged = chance(0.3), appointmentId = await visit({ amountPaid: total, ...(ranged ? { 'rangeOffer.currency': currency, ...(chance(0.6) ? { 'rangeFinal.total': total, paidAt: time(dayAt(day)) } : {}) } : {}) });
    for (const amount of parts(total, 2)) { const on = time(dayAt(day)); await add('appointmentPayments', { appointmentId, amount, currency, method: pick(['cash', 'card']), status: 'recorded', effectiveAt: on, recordedAt: on }); }
    if (chance(0.5)) await add('appointmentRefunds', { appointmentId, method: pick(['cash', 'card']), status: pick([undefined, 'recorded', 'pending', 'confirmed']), ...back(day, int(1, total)) });
    return;
  }
  // A bill. Its tenders carry the moment it was paid; a corrected day moves the bill and its stay money, not them.
  const corrected = currency === 'THB' && chance(0.2), effective = corrected ? time(dayAt(0)) : at, payDay = corrected ? Math.floor((effective - resortDateTime(FIRST, '00:00')) / 86_400_000) : day;
  const vatVersion = chance(0.7) ? 2 : undefined, method = () => pick(['cash', 'card', 'transfer', 'promptpay'] as const), tenders = parts(total, 3).map(amount => ({ method: method(), amount }));
  const orderId = await add('orders', { status: chance(0.9) ? 'paid' : 'void', ...(chance(0.05) ? { voidUnreceived: true } : {}), currency, total, due: 0, orderNumber: int(1, 999), paidAt: at, createdAt: at, updatedAt: at, revision: 1,
    ...(corrected || chance(0.6) ? { paymentEffectiveAt: effective } : {}), ...(chance(0.7) ? { receiptNumber: int(1, 999) } : {}), ...(vatVersion ? { vatVersion } : {}), ...promotion(total),
    ...(chance(0.4) ? { 'customerSnapshot.name': `Payer ${int(1, 99)}` } : {}), ...(chance(0.1) ? { 'amendedCustomer.name': `Other ${int(1, 99)}` } : {}),
    ...(chance(0.15) ? { amendedTenders: parts(total, 2).map(amount => ({ method: method(), amount })) } : {}), ...(chance(0.2) ? { bookingId: await stay({ amountPaid: 0, currency: 'THB' }) } : {}) });
  for (const tender of tenders) await add('orderPayments', { orderId, ...tender, createdAt: at });
  if (chance(0.2)) await ctx.db.insert('orderPayments', { orderId, method: 'voucher', voucherId: n.voucher, amount: int(1, 5000), idempotencyKey: 'x', createdBy: 'x', createdAt: at });
  if (chance(0.2)) {
    const bookingId = await stay({ amountPaid: 0 }), amount = int(1, tenders[0]!.amount);
    await ctx.db.patch(bookingId, { amountPaid: amount });
    await add('bookingPayments', { bookingId, orderId, amount, currency, method: 'order', origin: 'pos', status: chance(0.9) || currency !== 'THB' ? 'recorded' : 'cancelled', effectiveAt: effective, recordedAt: at });
    // A cancelled one leaves nothing received on the stay.
    if (!(await ctx.db.query('bookingPayments').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect()).some(row => row.status === 'recorded')) await ctx.db.patch(bookingId, { amountPaid: 0 });
  }
  const lines: Doc<'orderLines'>[] = [], onlyDeposit = chance(0.1);
  for (let index = int(1, 4); index > 0; index--) {
    const price = int(100, 90_000), qty = int(1, 3), type = onlyDeposit ? 'product' : pick(['extra', 'service', 'product', 'package', 'voucher', 'stay_addon', 'booking']), ranged = type === 'product' && (onlyDeposit || chance(0.4)), pickUp = ranged && !onlyDeposit && chance(0.5);
    const share = int(0, price * qty), snapshot = snapshotOf({ ...shares(share, chance(0.7) ? share : 0), goodwillDiscounts: chance(0.2) ? [{ voucherId: n.voucher, amount: int(0, 500) }] : [] });
    const sourceLineId = pickUp ? await add('orderLines', { orderId: await add('orders', { status: 'draft', currency, createdAt: at, updatedAt: at }), kind: 'product', name: 'Deposit', unitPrice: price, qty, currency }) : undefined;
    const lineId = await add('orderLines', { orderId, kind: type, name: `Item ${int(1, 99)}`, unitPrice: price, catalogUnitPrice: price, qty, currency, createdAt: at,
      ...(vatVersion || chance(0.5) ? { saleSnapshot: snapshot } : {}), ...(chance(0.3) ? { discount: { type: 'percent', value: int(1, 5000) } } : {}), ...(chance(0.2) ? { couponDiscount: int(1, 100) } : {}), ...(chance(0.1) ? { 'priceOverride.price': int(1, price) } : {}), ...(type === 'extra' && chance(0.4) ? { membershipPlanId: n.plan } : {}), ...(chance(0.05) ? { appointmentId: n.stubs.get('appointments') } : chance(0.05) ? { addOnAppointmentId: n.quiet } : {}), ...(chance(0.2) ? { 'memberDiscount.percent': int(1, 100) } : {}),
      ...(ranged ? { 'retailRange.quantity': qty, ...(sourceLineId ? { 'retailRange.sourceLineId': sourceLineId } : {}) } : {}), ...(chance(0.2) ? { deposit: int(0, price) } : {}),
      // Now and then a package paid earlier for the visit on the row: its VAT is then worked out by itself.
      ...(type === 'service' && price % 3 === 0 ? { coverage: { grantId: n.session, attendeeId: n.customers[0], priceBefore: price } } : {}),
      ...(type === 'service' && chance(0.4) ? { staffId: n.staff[0] } : {}), ...(type !== 'service' && chance(0.4) ? { sellerId: n.staff[1] } : {}), ...(type === 'service' ? { serviceId: pick(n.services) } : {}) });
    lines.push((await ctx.db.get(lineId))!);
  }
  // Given back by the line, or as a return: then the line's row only mirrors a payout of the same day.
  // Only a return gives money back as a voucher (pos/private/returnEffects); a plain refund can't.
  const returnId = chance(0.3) ? await add('orderReturns', { orderId }) : null;
  let given = 0;
  for (const line of lines) if (chance(0.35)) {
    const on = omit(back(payDay, int(1, Math.max(1, line.saleSnapshot?.paidShare ?? line.unitPrice))), ['effectiveAt', 'recordedAt', 'currency']), paid = method(), credit = returnId !== null && currency === 'THB' && chance(0.3);
    await ctx.db.insert('orderRefunds', { orderId, lineId: line._id, currency, ...on, reason: 'x', idempotencyKey: 'x', createdBy: 'x', createdByEmail: 'x@example.com', ...(returnId ? { returnId } : {}), ...(credit ? { method: 'voucher', voucherId: n.voucher } : { method: paid }) });
    if (returnId && !credit) { await add('returnPayouts', { returnId, orderId, method: paid, ...on }); given += on.amount; }
  }
  if (returnId) await ctx.db.patch(orderId, { returnedTotal: given });
  const service = lines.find(line => line.kind === 'service');
  if (service && chance(0.4)) await add('orderLineLinks', { orderId, lineId: service._id, status: pick(['active', 'unlinked']), appointmentId: await visit({}) });
  // What the therapist earned on a walk-in massage.
  if (service && chance(0.4)) await add('commissionEntries', { sourceKey: `line:${service._id}`, orderId, lineId: service._id, amount: int(1, 9000) });
  if (service && chance(0.3)) await add('commissionSourceRules', { sourceKey: `line:${service._id}`, ...(chance(0.7) ? { shares: [{ staffId: n.staff[0], bps: 10000 }] } : {}) });
  if (chance(0.2)) {
    // A visit's refund through this bill counts here, or on the visit when the bill counts nothing.
    const appointmentId = await visit({ amountPaid: total });
    await add('appointmentPayments', { appointmentId, amount: total, currency, method: 'cash', status: pick(['recorded', 'recorded', 'recorded', 'cancelled']), effectiveAt: at, recordedAt: at });
    await add('appointmentRefunds', { appointmentId, orderId, ...(chance(0.2) ? { returnId: n.returned } : {}), method: pick(['cash', 'voucher']), status: pick([undefined, 'recorded', 'pending']), ...back(payDay, int(1, total)) });
  }
}

const fieldsOf = (table: ReportTable) => {
  const { validator } = schema.tables[table] as unknown as { validator: { kind: string; fields?: Record<string, unknown>; members?: { fields: Record<string, unknown> }[] } };
  return [...new Set((validator.members ?? [{ fields: validator.fields! }]).flatMap(member => Object.keys(member.fields)))];
};
type Changed = Map<string, number>;
/** Every field the stored rows are made from. */
const WATCHED = REPORT_TABLE_NAMES.flatMap(table => REPORT_TABLES[table].fields.map(field => `${table}.${field}`));

/** Gives one field of one row the value another row has, or deletes the row. Answers what it did; nothing when the schema refuses. */
async function change(ctx: MutationCtx, { int, pick, chance }: Random, n: Names, changed: Changed) {
  // In turn, the least changed first.
  const least = [...WATCHED].sort((a, b) => (changed.get(a) ?? 0) - (changed.get(b) ?? 0)), [table, field] = pick(least.slice(0, 6)).split('.') as [ReportTable, string];
  const rows = (await ctx.db.query(table).collect() as unknown as Array<Record<string, unknown> & { _id: Id<TableNames> }>).filter(row => !n.fixed.has(row._id));
  if (!rows.length) return null;
  const row = pick(rows);
  // Erasing a customer empties their row and keeps it.
  if (table !== 'customers' && chance(0.08)) { await ctx.db.delete(row._id); return `delete from ${table}`; }
  // Few rows have shares, so one gets some, or loses them, as the Month page does.
  const other = field === 'shares' ? [row.shares ? undefined : [{ staffId: (await ctx.db.query('staff').first())!._id, bps: 10_000 }]] : rows.map(item => item[field]).filter(value => JSON.stringify(value) !== JSON.stringify(row[field]));
  if (!other.length && field !== 'sourceKey') return null;
  let value: unknown = pick(other), more = {};
  // A bill once paid is never a draft again: no command does it, and the wrapper relies on that (`settled`).
  if (table === 'orders' && value === 'draft') return null;
  // A merge is for good, into someone who is still there, and has its moment.
  if (table === 'customers' && field !== 'name') {
    if (field === 'mergedAt' && !row.mergedInto) return null;
    if (field === 'mergedInto') { if (row.mergedInto) return null; value = pick(rows)._id; if (value === row._id || rows.find(item => item._id === value)!.mergedInto) return null; }
    more = { mergedAt: resortDateTime(addDays(FIRST, int(0, LAST)), '12:00') };
    if (field === 'mergedAt') value = resortDateTime(addDays(FIRST, int(0, LAST)), '12:00');
  }
  // A bill that takes the money for a visit always notes the visit's part of its VAT.
  if (field === 'receiptVatShare' && value === undefined && row.paidBy) return null;
  if (field === 'paidBy' && row.receiptVatShare === undefined) more = { receiptVatShare: int(0, 500) };
  // A line has at most one rule, and a link names the bill of its line.
  if (field === 'sourceKey' || table === 'orderLineLinks' && (field === 'lineId' || field === 'orderId')) {
    const ruled = (await ctx.db.query('commissionSourceRules').collect()).map(rule => rule.sourceKey), line = pick((await ctx.db.query('orderLines').collect()).filter(line => !ruled.includes(`line:${line._id}`)));
    if (field === 'sourceKey') { value = `line:${line._id}`; if (table === 'commissionEntries') more = { orderId: line.orderId, lineId: line._id }; } else { value = line[field === 'lineId' ? '_id' : 'orderId']; more = { lineId: line._id, orderId: line.orderId }; }
  }
  const { _id } = row;
  if (chance(0.8)) await ctx.db.patch(_id, { ...more, [field]: value } as never);
  else await ctx.db.replace(_id, { ...omit(row, ['_id', '_creationTime']), ...more, [field]: value } as never);
  changed.set(`${table}.${field}`, (changed.get(`${table}.${field}`) ?? 0) + 1);
  return `${table}.${field}`;
}

/**
 * Every other field of every row of a table takes the value of the next row. Nothing is made again for that, so the
 * stored rows are only still right when no such field has a part in them: a field the watch list forgot shows here.
 */
async function shiftUnwatched(t: Awaited<ReturnType<typeof reportsOn>>, table: ReportTable) {
  let shifted = 0;
  for (const field of fieldsOf(table).filter(field => !(REPORT_TABLES[table].fields as readonly string[]).includes(field))) {
    shifted += await t.run(async ctx => {
      const rows = await ctx.db.query(table).collect() as unknown as Array<Record<string, unknown> & { _id: Id<TableNames> }>;
      const next = rows.map((_, index) => rows[(index + 1) % rows.length]![field]);
      let count = 0;
      // Refused where the field goes with a watched one, such as a voucher tender's voucher.
      for (const [index, row] of rows.entries()) if (next[index] !== row[field]) try { await ctx.db.patch(row._id, { [field]: next[index] } as never); count++; } catch { /* stays as it was */ }
      return count;
    });
  }
  return shifted;
}

export function ledgers(modules: Record<string, () => Promise<unknown>>, seeds: readonly number[]) {
  const changed: Changed = new Map();
  let sales = 0, missing = 0, late = 0;
  const profit = { lines: 0, new: 0, refunds: 0 };
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: resortDateTime(addDays(FIRST, LAST + 1), '12:00') }); vi.stubEnv('STAFF_PAY_ENABLED', 'true'); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it.each(seeds)('random ledgers read the same as before, and every change to them is followed (seed %i)', { timeout: 120_000 }, async seed => {
    const r = random(20261228 + seed), t = await reportsOn(convexTest(schema, modules)), stubs = new Map<string, string>(), made = await t.run(ctx => names(ctx, stubs)), n = { ...made, stubs, shared: [], fixed: new Set<string>([made.quiet]) };
    for (let count = 1; count <= 24; count++) {
      await t.run(ctx => sale(ctx, r, n));
      for (let visit = 0; visit < 2; visit++) await t.run(ctx => delivery(ctx, r, n));
      if (count % 8) continue;
      const where = `seed ${seed}, sale ${count}`;
      late += (await expectStoredRows(t, where)).length;
      sales += await expectSameReports(t, where, rangesOf(r, FIRST, LAST));
      const found = await expectSameProfit(t, where, rangesOf(r, FIRST, LAST));
      for (const key of ['lines', 'new', 'refunds'] as const) profit[key] += found[key];
      missing += await expectSameMissing(t, where, ['2026-10', '2026-11', '2026-12']);
    }
    for (const table of REPORT_TABLE_NAMES) {
      const count = await shiftUnwatched(t, table);
      if (table === 'orderLines' || table === 'bookings') expect(count).toBeGreaterThan(10);
      await expectStoredRows(t, `seed ${seed}, fields of ${table} that are not watched`);
    }
    for (let step = 1; step <= 75; step++) {
      // What the schema refuses changes nothing.
      const what = await t.run(ctx => change(ctx, r, n, changed)).catch((error: Error) => { if (!error.message.includes('Validator')) throw error; return null; });
      if (what) await expectStoredRows(t, `seed ${seed}, change ${step}, ${what}`);
    }
  });
  afterAll(() => {
    if (process.env.REPORT_TALLY) console.log({ sales, missing, late, profit }, Object.fromEntries(changed));
    expect(WATCHED.filter(field => !changed.has(field)), 'never changed').toEqual([]);
    expect(sales).toBeGreaterThan(1000);
    expect(missing).toBeGreaterThan(100);
    expect(late).toBeGreaterThan(0);
    expect(Math.min(profit.lines / 10, profit.new, profit.refunds)).toBeGreaterThan(200);
  });
}
