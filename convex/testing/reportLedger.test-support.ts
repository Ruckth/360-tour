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
import { expectSameMissing, expectSameReports, expectStoredRows, random, rangesOf } from './reportCompare.test-support';
import { reportsOn } from './reports.test-support';

/**
 * Random ledgers written straight into the tables, in every shape the schema allows and code can write: both VAT
 * versions, ranged products and their pick-ups, voucher tenders and refunds, returns paid out on other days, corrected
 * tenders and days, pending refunds, stay money on bills, money in another currency, voided bills. Then one watched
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
  return {
    campaigns, coupons, links, properties: [await add('properties', { slug: 'a', name: 'A' }), await add('properties', { slug: 'b', name: 'B' })],
    staff: [await add('staff', { name: 'One' }), await add('staff', { name: 'Two' })],
    voucher: await add('vouchers', {}), plan: await add('membershipPlans', { name: 'Gold' }), chat: await add('conversations', {}), returned: await add('orderReturns', {}), service: await add('services', { name: 'Massage' }),
  };
}
type Names = Awaited<ReturnType<typeof names>> & { stubs: Map<string, string>; /** Visits that led to a stay; one can lead to two. */ shared: { id: Id<'marketingSessions'>; startedAt: number }[] };

/** One bill, stay or visit with everything on it. */
async function sale(ctx: MutationCtx, r: Random, n: Names) {
  const { int, pick, chance, parts } = r;
  const add = <T extends TableNames>(table: T, set: Record<string, unknown>) => insertRow(ctx, table, set, n.stubs);
  const dayAt = (from = 0) => int(from, LAST), time = (day: number) => resortDateTime(addDays(FIRST, day), `${int(10, 22)}:${int(10, 59)}`), iso = (day: number) => addDays(FIRST, day);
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
    if (chance(0.4)) await add('bookingRefunds', { bookingId, method: pick(['cash', 'transfer']), ...back(day, int(1, total)), paymentId: (await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).first())!._id });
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
    const share = int(0, price * qty), snapshot = { label: 'Item', settingsRevision: 1, terms: { preserveExpiredPackageValue: true, unusedFullRefundDays: 7, refundDueDays: { cashOrTransfer: 15, card: 45 }, packageValidityDays: 180, voucherValidityDays: 365, allowSessionTransfer: true, packageSplit: 'voucherFaceValue', packageVatTiming: 'atSale', pointsVatTreatment: 'discount', pointsExpiryMonths: 12 },
      paidShare: share, vatBase: chance(0.7) ? share : 0, tenderCells: [], returnedUnits: 0, returnedAmount: 0, chosenVariants: [], contents: [], goodwillDiscounts: chance(0.2) ? [{ voucherId: n.voucher, amount: int(0, 500) }] : [] };
    const sourceLineId = pickUp ? await add('orderLines', { orderId: await add('orders', { status: 'draft', currency, createdAt: at, updatedAt: at }), kind: 'product', name: 'Deposit', unitPrice: price, qty, currency }) : undefined;
    const lineId = await add('orderLines', { orderId, kind: type, name: `Item ${int(1, 99)}`, unitPrice: price, catalogUnitPrice: price, qty, currency, createdAt: at,
      ...(vatVersion || chance(0.5) ? { saleSnapshot: snapshot } : {}), ...(chance(0.3) ? { discount: { type: 'percent', value: int(1, 5000) } } : {}), ...(chance(0.2) ? { couponDiscount: int(1, 100) } : {}), ...(chance(0.1) ? { 'priceOverride.price': int(1, price) } : {}), ...(type === 'extra' && chance(0.4) ? { membershipPlanId: n.plan } : {}), ...(chance(0.05) ? { appointmentId: n.stubs.get('appointments') } : {}), ...(chance(0.2) ? { 'memberDiscount.percent': int(1, 100) } : {}),
      ...(ranged ? { 'retailRange.quantity': qty, ...(sourceLineId ? { 'retailRange.sourceLineId': sourceLineId } : {}) } : {}), ...(chance(0.2) ? { deposit: int(0, price) } : {}),
      ...(type === 'service' && chance(0.4) ? { staffId: n.staff[0] } : {}), ...(type !== 'service' && chance(0.4) ? { sellerId: n.staff[1] } : {}) });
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
async function change(ctx: MutationCtx, { pick, chance }: Random, changed: Changed) {
  // In turn, the least changed first.
  const least = [...WATCHED].sort((a, b) => (changed.get(a) ?? 0) - (changed.get(b) ?? 0)), [table, field] = pick(least.slice(0, 6)).split('.') as [ReportTable, string];
  const rows = await ctx.db.query(table).collect() as unknown as Array<Record<string, unknown> & { _id: Id<TableNames> }>;
  if (!rows.length) return null;
  const row = pick(rows);
  if (chance(0.08)) { await ctx.db.delete(row._id); return `delete from ${table}`; }
  // Few rows have shares, so one gets some, or loses them, as the Month page does.
  const other = field === 'shares' ? [row.shares ? undefined : [{ staffId: (await ctx.db.query('staff').first())!._id, bps: 10_000 }]] : rows.map(item => item[field]).filter(value => JSON.stringify(value) !== JSON.stringify(row[field]));
  if (!other.length && field !== 'sourceKey') return null;
  let value: unknown = pick(other), more = {};
  // A bill once paid is never a draft again: no command does it, and the wrapper relies on that (`settled`).
  if (table === 'orders' && value === 'draft') return null;
  // A line has at most one rule, and a link names the bill of its line.
  if (field === 'sourceKey' || table === 'orderLineLinks' && (field === 'lineId' || field === 'orderId')) {
    const ruled = (await ctx.db.query('commissionSourceRules').collect()).map(rule => rule.sourceKey), line = pick((await ctx.db.query('orderLines').collect()).filter(line => !ruled.includes(`line:${line._id}`)));
    if (field === 'sourceKey') value = `line:${line._id}`; else { value = line[field === 'lineId' ? '_id' : 'orderId']; more = { lineId: line._id, orderId: line.orderId }; }
  }
  const { _id } = row;
  if (chance(0.8)) await ctx.db.patch(_id, { [field]: value, ...more } as never);
  else await ctx.db.replace(_id, { ...omit(row, ['_id', '_creationTime']), [field]: value, ...more } as never);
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
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: resortDateTime(addDays(FIRST, LAST + 1), '12:00') }); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  it.each(seeds)('random ledgers read the same as before, and every change to them is followed (seed %i)', { timeout: 120_000 }, async seed => {
    const r = random(20261228 + seed), t = await reportsOn(convexTest(schema, modules)), stubs = new Map<string, string>(), n = { ...await t.run(ctx => names(ctx, stubs)), stubs, shared: [] };
    for (let made = 1; made <= 24; made++) {
      await t.run(ctx => sale(ctx, r, n));
      if (made % 8) continue;
      const where = `seed ${seed}, sale ${made}`;
      late += (await expectStoredRows(t, where)).length;
      sales += await expectSameReports(t, where, rangesOf(r, FIRST, LAST));
      missing += await expectSameMissing(t, where, ['2026-10', '2026-11', '2026-12']);
    }
    for (const table of REPORT_TABLE_NAMES) {
      const count = await shiftUnwatched(t, table);
      if (table === 'orderLines' || table === 'bookings') expect(count).toBeGreaterThan(10);
      await expectStoredRows(t, `seed ${seed}, fields of ${table} that are not watched`);
    }
    for (let step = 1; step <= 60; step++) {
      // What the schema refuses changes nothing.
      const what = await t.run(ctx => change(ctx, r, changed)).catch((error: Error) => { if (!error.message.includes('Validator')) throw error; return null; });
      if (what) await expectStoredRows(t, `seed ${seed}, change ${step}, ${what}`);
    }
  });
  afterAll(() => {
    if (process.env.REPORT_TALLY) console.log({ sales, missing, late }, Object.fromEntries(changed));
    expect(WATCHED.filter(field => !changed.has(field)), 'never changed').toEqual([]);
    expect(sales).toBeGreaterThan(1000);
    expect(missing).toBeGreaterThan(100);
    expect(late).toBeGreaterThan(0);
  });
}
