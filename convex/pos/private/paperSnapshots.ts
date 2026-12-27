import type { WithoutSystemFields } from 'convex/server';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { PRIMARY_BRANCH, readBranch, readBranchByKey } from '../../branches/model';
import { reserveWrites } from '../../lib/readBudget';
import { orderSellingBranch } from '../../shared/branchTypes';
import { roundRatio } from '../../shared/money';
import { formatReceiptNumber, includedVat, isLineVatExempt, lineAppliedDeposit, lineBalance, lineDepositTaken, lineNet, linePrice, lineVatBase, MAX_ORDER_REFUNDS } from '../../shared/orderMath';
import { lineCovered, paperTotalsOf, partVat, refundLines, thaiName, type Credited, type PaperBuyer, type PaperLine, type PaperTender, type RefundRow } from '../../shared/papers';
import { resortLocalParts } from '../../shared/time';
import { maskVoucherCodes } from '../../shared/voucherCode';
import { sourceLineLinks } from './lineLinks';
import { receiptTotals } from './orderLifecycle';
import { orderLines } from './orderLines';
import { closeGap, noteGap, payerGap, roomLeft, type PaperJob } from './paperGaps';
import { cancelTaxInvoiceOf, livePaper, noteCredit, signerName, taxPapersOn } from './taxPapers';

/**
 * The frozen copy behind every receipt and refund paper (`receiptSnapshots`). The `keep…` functions are called by
 * the mutation that records the money, whether the visit page's switches are on or off, and change nothing else.
 * One money event gives one copy (`sourceKey`). A copy is never patched: a correction or a void adds a new one that
 * names the first. A payment older than the copies gets one from the record before its first correction or refund.
 */

export type Snapshot = Doc<'receiptSnapshots'>;
type NewSnapshot = WithoutSystemFields<Snapshot>;
type Source = Pick<NewSnapshot, 'orderId' | 'appointmentId' | 'bookingId'>;
type ReadCtx = QueryCtx | MutationCtx;
type Job<Kind extends PaperJob['kind']> = Extract<PaperJob, { kind: Kind }>;
type PaidBill = NonNullable<Job<'orderPayment'>['paid']>;

export const orderKey = (order: Pick<Doc<'orders'>, '_id' | 'settleKey'>) => `order:${order._id}:${order.settleKey ?? 'paid'}`;
export const visitKey = (payment: Pick<Doc<'appointmentPayments'>, '_id' | 'appointmentId'>) => `appointment:${payment.appointmentId}:${payment._id}`;
export const stayKey = (paymentId: Id<'bookingPayments'>) => `booking:${paymentId}`;
export const refundKey = { order: (id: Id<'orderRefunds'>) => `refund:order:${id}`, return: (id: Id<'orderReturns'>) => `refund:return:${id}`, visit: (id: Id<'appointmentRefunds'>) => `refund:appointment:${id}`, stay: (id: Id<'bookingRefunds'>) => `refund:booking:${id}` };

export function readSnapshot(ctx: ReadCtx, sourceKey: string): Promise<Snapshot | null> {
  return ctx.db.query('receiptSnapshots').withIndex('by_sourceKey', q => q.eq('sourceKey', sourceKey)).unique();
}
/** The last correction or void of a first copy, if any. */
export function lastCorrection(ctx: ReadCtx, id: Id<'receiptSnapshots'>): Promise<Snapshot | null> {
  return ctx.db.query('receiptSnapshots').withIndex('by_corrects', q => q.eq('corrects', id)).order('desc').first();
}
/** The last refund of a first copy, if any. It carries what was paid back of every line so far. */
export function lastRefund(ctx: ReadCtx, id: Id<'receiptSnapshots'>): Promise<Snapshot | null> {
  return ctx.db.query('receiptSnapshots').withIndex('by_refundOf', q => q.eq('refundOf', id)).order('desc').first();
}

/**
 * Money already taken is never refused because its paper could not be made. The copy is written in a nested
 * mutation with room kept beside it: when it fails, all of it is undone, the money stands, and the missing copy is
 * noted and made again at night. The log names the step and never quotes the bill (validator messages do).
 */
async function keep(ctx: MutationCtx, job: PaperJob): Promise<void> {
  try {
    await ctx.runMutation(internal.pos.paperJobs.keepCopy, { job }, { transactionLimits: await roomLeft(ctx) });
  } catch (error) {
    await copyMissing(ctx, job, error);
  }
}
/** Notes a missing copy with what is needed to make it again from the record. */
export async function copyMissing(ctx: MutationCtx, job: PaperJob, error: unknown): Promise<void> {
  console.error(`Papers: ${job.kind} not kept`, error instanceof Error ? error.name : 'error');
  const paid = job.kind === 'orderPayment' ? job.paid : undefined;
  try {
    await noteGap(ctx, {
      key: jobKey(job), kind: 'copy', error, job: job.kind === 'orderPayment' ? { kind: job.kind, orderId: job.orderId } : job,
      ...(paid?.branchId ? { branchId: paid.branchId } : {}), ...(paid ? { number: paid.receiptNumber } : {}),
    });
  } catch (failure) {
    // The nightly check still finds it: it compares the last days' money with the copies.
    console.error('Papers: missing copy not noted', failure instanceof Error ? failure.name : 'error');
  }
}
/** One row per payment, refund or corrected payment; a correction made again takes the payment as it is then. */
export const jobKey = (job: PaperJob) => job.kind === 'orderRefund' ? job.key : `${job.kind}:${'orderId' in job ? job.orderId : 'paymentId' in job ? job.paymentId : job.refundId}`;

/** The branch that sold it, or the resort's own branch (stays and visits have none of their own). */
export async function paperBranch(ctx: ReadCtx, branchId?: Id<'branches'>) {
  return (branchId ? await readBranch(ctx, branchId) : null) ?? await readBranchByKey(ctx, PRIMARY_BRANCH.key);
}

/** `first`: the caller made this money event in this very mutation, or has just looked, so its key can't be used yet. */
async function write(ctx: MutationCtx, branchId: Id<'branches'> | undefined, fields: Omit<NewSnapshot, 'branchId' | 'seller' | 'footer' | 'createdAt' | 'byName'>, first = false): Promise<Snapshot | null> {
  const branch = await paperBranch(ctx, branchId);
  // A database without branches has no company to name.
  if (!branch || !first && await readSnapshot(ctx, fields.sourceKey)) return null;
  const [settings, byName] = await Promise.all([ctx.db.query('paperSettings').withIndex('by_branchId', q => q.eq('branchId', branch._id)).unique(), signerName(ctx, fields.by)]);
  reserveWrites(ctx, 1);
  const row: NewSnapshot = { ...fields, branchId: branch._id, seller: branch.issuer, ...(byName ? { byName } : {}), ...(settings?.footer ? { footer: settings.footer } : {}), createdAt: Date.now() };
  return { ...row, _id: await ctx.db.insert('receiptSnapshots', row), _creationTime: row.createdAt };
}

const contact = (row: { name: string; phone?: string; email?: string } | null | undefined): PaperBuyer | undefined => row?.name.trim()
  ? { name: row.name.trim(), ...(row.phone?.trim() ? { phone: row.phone.trim() } : {}), ...(row.email?.trim() ? { email: row.email.trim() } : {}) } : undefined;
const guest = (row: { guestName: string; guestPhone: string; guestEmail?: string }) => contact({ name: row.guestName, phone: row.guestPhone, email: row.guestEmail });
const without = <T extends object, K extends keyof T>(row: T, ...keys: K[]) => Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key as K))) as Omit<T, K>;
const tenderOf = (tender: { method: string; amount: number; received?: number }): PaperTender => ({ method: tender.method, amount: tender.amount, ...(tender.received === undefined || tender.received === tender.amount ? {} : { received: tender.received }) });
/** The way the guest paid on the gateway's page, where it is known. */
const paidWith = (payment: { method: string; tender?: 'card' | 'promptpay' }, method = payment.method) => method === 'stripe' && payment.tender === 'promptpay' ? 'promptpay' : method;

/** A package sold with sessions whose VAT counts when each is used: paid for, taxed, and nothing counted yet. */
export const vatComesLater = (sold: Doc<'orderLines'>['saleSnapshot']) => !!sold?.contents.some(part => part.vatProfile === 'standard' && part.paidShare > 0 && part.vatBase === 0);

type BillPaper = Pick<PaidBill, 'lines' | 'vatBase' | 'advances'>;
/**
 * A bill's rows as its receipt names them, with what is paid here and what of that has VAT. `money`: how a payment
 * shared itself out; without it, what each row still owes. `exemptVariants`: checkout's own look-up for an open bill.
 */
export function orderPaperLines(order: Doc<'orders'>, lines: readonly Doc<'orderLines'>[], money?: { paidShares: readonly number[]; vatBases: readonly number[]; vatLater?: readonly boolean[] }, exemptVariants?: ReadonlySet<Id<'productVariants'>>): BillPaper {
  const bill: BillPaper = { lines: [], vatBase: 0, advances: [] };
  lines.forEach((line, index) => {
    const share = money ? { paid: money.paidShares[index], base: money.vatBases[index] } : line.saleSnapshot ? { paid: line.saleSnapshot.paidShare, base: line.saleSnapshot.vatBase } : null;
    const covered = share ? share.paid : lineBalance(line);
    // A visit a package session paid for: nothing is paid here. Its VAT, when it counts at each use, is said on its line.
    const prepaid = line.coverage && share ? share.base : 0;
    // With a goodwill voucher the row costs less than its net; what was paid before keeps its own paper.
    const amount = share ? Math.min(lineNet(line), covered + lineDepositTaken(line)) : covered + lineAppliedDeposit(line);
    const whole = line.coverage ? 0 : share ? share.base : exemptVariants?.size && receiptTotals(order, [line], exemptVariants).vatExempt ? 0 : lineVatBase(line);
    const vatBase = Math.min(whole, covered);
    bill.vatBase += whole;
    if (whole > covered) bill.advances.push({ ...(line.appointmentId ? { appointmentId: line.appointmentId } : line.bookingId ? { bookingId: line.bookingId } : {}), base: whole - covered });
    const kind = line.topUp ? 'topUp' : line.kind, name = line.topUp ? 'Credit top-up' : line.kind === 'voucher' ? 'Gift voucher' : maskVoucherCodes(line.saleSnapshot?.label ?? line.name);
    const detail = line.kind === 'voucher' || line.kind === 'package' || line.kind === 'product' ? undefined : line.detail;
    bill.lines.push({
      key: line._id, name, nameTh: kind === 'topUp' || kind === 'voucher' ? thaiName(kind) : thaiName(kind, name), ...(detail ? { detail: maskVoucherCodes(detail) } : {}), qty: line.qty, unitPrice: linePrice(line), amount, covered,
      ...(amount > covered ? { before: amount - covered } : {}), ...(line.retailRange?.sourceLineId ? { part: 'balance' as const } : line.retailRange ? { part: 'deposit' as const } : {}),
      ...(prepaid > 0 ? { prepaid } : {}), ...((money?.vatLater ? money.vatLater[index] : vatComesLater(line.saleSnapshot)) ? { vatLater: true } : {}),
      vatProfile: covered > 0 ? vatBase > 0 ? 'standard' : 'exempt' : whole > 0 || !isLineVatExempt(line) && !exemptVariants?.size ? 'standard' : 'exempt', vatBase,
    });
  });
  return bill;
}
/** The VAT of what is paid here: checkout's VAT of the whole bill, less the VAT the earlier papers of its visits and stays hold. `orderId`: the bill, once it is paid, so its own payment of a stay isn't one of the earlier ones. */
export async function billVat(ctx: ReadCtx, { vatBase, advances }: Pick<BillPaper, 'vatBase' | 'advances'>, orderId?: Id<'orders'>): Promise<number> {
  let before = 0;
  for (const { base, appointmentId, bookingId } of advances) {
    const earlier = appointmentId ? await earlierOf(ctx, { appointmentId }, orderId) : bookingId ? await earlierOf(ctx, { bookingId }, orderId) : null;
    before += earlier?.money === base ? earlier.vat : includedVat(base);
  }
  return Math.max(0, includedVat(vatBase) - before);
}

type OrderPayment = {
  lines: readonly Doc<'orderLines'>[]; tenders: ReadonlyArray<{ method: string; amount: number; received?: number }>; receiptNumber: number; key: string; at: number; by: string;
  customer: { name: string; phone?: string; email?: string } | null; paidShares?: number[]; vatBases?: number[]; vatLater?: boolean[];
};
function paidBillOf(order: Doc<'orders'>, paid: OrderPayment): PaidBill {
  const buyer = contact(paid.customer), branchId = orderSellingBranch(order);
  return {
    ...orderPaperLines(order, paid.lines, paid.paidShares ? { paidShares: paid.paidShares, vatBases: paid.vatBases ?? paid.paidShares, vatLater: paid.vatLater } : undefined),
    ...(order.customerId ? { customerId: order.customerId } : {}), ...(branchId ? { branchId } : {}), ...(buyer ? { buyer } : {}), tenders: paid.tenders.map(tenderOf), currency: order.currency,
    revision: order.revision, receiptNumber: formatReceiptNumber(paid.receiptNumber), key: orderKey({ _id: order._id, settleKey: paid.key }), at: paid.at, by: paid.by,
  };
}
/** One settled bill = one receipt, however many ways it was paid and however many rows it has. */
export async function keepOrderPayment(ctx: MutationCtx, order: Doc<'orders'>, paid: OrderPayment): Promise<void> {
  let bill: PaidBill | undefined;
  try {
    bill = paidBillOf(order, paid);
  } catch (error) {
    return copyMissing(ctx, { kind: 'orderPayment', orderId: order._id }, error);
  }
  return keep(ctx, { kind: 'orderPayment', orderId: order._id, paid: bill });
}
async function writeOrder(ctx: MutationCtx, orderId: Id<'orders'>, paid: PaidBill, more: Pick<NewSnapshot, 'fromRecord' | 'credited'> = {}) {
  const { lines, tenders, currency, receiptNumber, customerId, buyer, at, by } = paid;
  return write(ctx, paid.branchId, {
    sourceKey: paid.key, kind: 'payment', orderId, ...(customerId ? { customerId } : {}), ...(buyer ? { buyer } : {}), lines, totals: paperTotalsOf(lines, await billVat(ctx, paid, orderId)), tenders,
    currency, orderRevision: paid.revision, receiptNumber, at, by, ...more,
  });
}

/**
 * The payments of a visit or stay before one of them (`until`: that payment, or the bill that made it; or all): what
 * had come, the VAT their papers hold, and whether one of them has this number. Money paid back only later doesn't
 * count against them, so a copy made late says the same as one made at once.
 */
export async function earlierOf(ctx: ReadCtx, source: { appointmentId: Id<'appointments'> } | { bookingId: Id<'bookings'> }, until?: string) {
  const visit = 'appointmentId' in source;
  const all: Array<{ key: string; amount: number; refunded: number; status: string; own: boolean; id: string; orderId?: Id<'orders'>; _creationTime: number }> = visit
    ? (await ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', source.appointmentId)).take(PAYMENTS)).map(row => ({ ...row, id: row._id, key: visitKey(row), own: true }))
    : (await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', source.bookingId)).take(PAYMENTS)).map(row => ({ ...row, id: row._id, key: stayKey(row._id), own: row.origin !== 'pos' }));
  const end = until === undefined ? all.length : all.findIndex(row => row.id === until || row.orderId === until), rows = end < 0 ? all : all.slice(0, end);
  const kept = !rows.length ? [] : visit
    ? await ctx.db.query('receiptSnapshots').withIndex('by_appointmentId', q => q.eq('appointmentId', source.appointmentId)).take(PAYMENTS)
    : await ctx.db.query('receiptSnapshots').withIndex('by_bookingId', q => q.eq('bookingId', source.bookingId)).take(PAYMENTS);
  const refunds = end < 0 || !rows.some(row => row.refunded) ? [] : (visit
    ? (await ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', source.appointmentId)).take(PAYMENTS)).map(row => ({ ...row, key: refundKey.visit(row._id) }))
    : (await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', source.bookingId)).take(PAYMENTS)).map(row => ({ ...row, key: refundKey.stay(row._id) }))
  ).filter(row => all[end] && row._creationTime > all[end]._creationTime), later = new Set(refunds.map(row => row.key));
  let money = 0, vat = 0;
  for (const row of rows) {
    if (row.status === 'cancelled') continue;
    const net = Math.max(0, row.amount - row.refunded + refunds.reduce((sum, refund) => refund.paymentId === row.id ? sum + refund.amount : sum, 0)), first = kept.find(paper => paper.sourceKey === row.key);
    // Without a paper of its own (an older payment, or one on a bill) it holds its share of the VAT so far.
    vat += first ? first.totals.vat - kept.reduce((sum, paper) => paper.refundOf === first._id && !later.has(paper.sourceKey) ? sum + paper.totals.vat : sum, 0) : includedVat(money + net) - includedVat(money);
    money += net;
  }
  const own = rows.filter(row => row.own);
  return { money, vat, place: own.length + 1, uses: (number: string) => own.some(row => (kept.find(paper => paper.sourceKey === row.key)?.receiptNumber ?? number) === number) };
}
/** Payments, or copies, read of one visit or stay. */
const PAYMENTS = 400;

type PartPaper = Pick<NewSnapshot, 'lines' | 'totals' | 'receiptNumber'>;
/**
 * One payment of one price: what it covers, what had come before, and the VAT so far less the VAT already on
 * papers. The number is the one the visit or stay shows today; a later payment that would repeat it adds its place.
 */
function partPaper(line: PartLine, price: number, amount: number, earlier: Awaited<ReturnType<typeof earlierOf>>, part: PaperLine['part'], number: string | undefined): PartPaper {
  const before = Math.min(price - amount, earlier.money);
  const lines: PaperLine[] = [{
    ...line, ...(part ? { part } : amount < price ? { part: before + amount === price ? 'balance' as const : 'deposit' as const } : {}), qty: 1, unitPrice: price, amount: price, covered: amount,
    ...(before > 0 ? { before } : {}), vatProfile: 'standard', vatBase: amount,
  }];
  return { lines, totals: paperTotalsOf(lines, partVat(earlier.money, amount, earlier.vat)), ...(number ? { receiptNumber: earlier.uses(number) ? `${number}-${earlier.place}` : number } : {}) };
}
/** The row of a visit or a stay on every paper of it. */
export type PartLine = Pick<PaperLine, 'key' | 'name' | 'nameTh' | 'detail'>;
export function visitLine({ _id, start, serviceNameSnapshot: name }: Doc<'appointments'>): PartLine {
  const { date, time } = resortLocalParts(start);
  return { key: _id, name, nameTh: thaiName('service', name), detail: `${date} ${time}` };
}
export const stayDates = (stay: Pick<Doc<'bookings'>, 'checkIn' | 'checkOut'>) => `${stay.checkIn} → ${stay.checkOut}`;
export async function stayLine(ctx: ReadCtx, stay: Doc<'bookings'>): Promise<PartLine> {
  const name = (await ctx.db.get(stay.propertyId))?.name ?? 'Stay';
  return { key: stay._id, name, nameTh: thaiName('booking', name), detail: stayDates(stay) };
}
async function visitPaper(ctx: ReadCtx, visit: Doc<'appointments'>, payment: Doc<'appointmentPayments'>) {
  return partPaper(visitLine(visit), payment.kind === 'deposit' ? payment.amount : Math.max(visit.price, payment.amount), payment.amount,
    await earlierOf(ctx, { appointmentId: visit._id }, payment._id), payment.kind === 'deposit' || payment.kind === 'balance' ? payment.kind : undefined, visit.receiptNumber ?? visit.confirmationCode);
}
async function stayPaper(ctx: ReadCtx, stay: Doc<'bookings'>, payment: Doc<'bookingPayments'>) {
  return partPaper(await stayLine(ctx, stay), payment.priceStage === 'deposit' ? payment.amount : Math.max(stay.total, payment.amount), payment.amount,
    await earlierOf(ctx, { bookingId: stay._id }, payment._id), payment.priceStage, stay.receiptNumber ?? stay.confirmationCode);
}

type FromRecord = Pick<NewSnapshot, 'fromRecord' | 'credited'>;
type Was = { method: string; at: number };
async function writeVisit(ctx: MutationCtx, visit: Doc<'appointments'>, payment: Doc<'appointmentPayments'>, more: FromRecord = {}, was?: Was) {
  const buyer = guest(visit);
  return write(ctx, undefined, {
    sourceKey: visitKey(payment), kind: 'payment', appointmentId: visit._id, ...(visit.attendeeId ? { customerId: visit.attendeeId } : {}), ...(buyer ? { buyer } : {}), ...await visitPaper(ctx, visit, payment),
    tenders: [{ method: was?.method ?? payment.method, amount: payment.amount }], currency: payment.currency, at: was?.at ?? payment.effectiveAt, by: payment.recordedBy, ...more,
  });
}
async function writeStay(ctx: MutationCtx, stay: Doc<'bookings'>, payment: Doc<'bookingPayments'>, more: FromRecord = {}, was?: Was) {
  const buyer = guest(stay);
  return write(ctx, undefined, {
    sourceKey: stayKey(payment._id), kind: 'payment', bookingId: stay._id, ...(stay.customerId ? { customerId: stay.customerId } : {}), ...(buyer ? { buyer } : {}), ...await stayPaper(ctx, stay, payment),
    tenders: [{ method: paidWith(payment, was?.method), amount: payment.amount }], currency: payment.currency, at: was?.at ?? payment.effectiveAt, by: payment.recordedBy, ...more,
  });
}
/** One payment of a visit (all, deposit or balance) = one receipt. A bill's payment of a visit is on the bill's receipt. */
export const keepVisitPayment = (ctx: MutationCtx, paymentId: Id<'appointmentPayments'>) => keep(ctx, { kind: 'visitPayment', paymentId });
/** One payment of a stay = one receipt. What a bill took for a stay (`pos`) is on the bill's receipt. */
export const keepStayPayment = (ctx: MutationCtx, paymentId: Id<'bookingPayments'>) => keep(ctx, { kind: 'stayPayment', paymentId });

type Refund = { sourceKey: string; source: Source; rows: RefundRow[]; tenders: PaperTender[]; currency: string; at: number; by: string; reason: string };
/** One refund event = one paper, however many ways the money went back. Its credit note follows once the refund is safe. */
async function writeRefund(ctx: MutationCtx, root: Snapshot | null, refund: Refund, first: boolean) {
  const latest = root ? await lastCorrection(ctx, root._id) ?? root : null;
  const before = root ? (await lastRefund(ctx, root._id) ?? root).credited ?? [] : [];
  const { lines, totals, credited } = refundLines(root?.lines ?? [], before, refund.rows, root?.totals);
  if (!lines.length) return;
  const saved = await write(ctx, root?.branchId, {
    sourceKey: refund.sourceKey, kind: 'refund', ...refund.source, ...(latest?.customerId ? { customerId: latest.customerId } : {}), ...(latest?.buyer ? { buyer: latest.buyer } : {}), lines, totals, tenders: refund.tenders,
    currency: refund.currency, ...(root && latest?.receiptNumber ? { receiptNumber: latest.receiptNumber, original: { number: latest.receiptNumber, at: latest.at, totals: root.totals } } : {}),
    ...(root ? { refundOf: root._id } : {}), credited, reason: refund.reason, by: refund.by, at: refund.at,
  }, first);
  if (!saved?.original || !root) return;
  // On a live tax invoice the credit note is owed from this transaction on, whatever the switch says: only the note
  // itself, or a person who says it needs none, takes it off the list. Switched off, it waits there.
  if (await livePaper(ctx, root.sourceKey, 'taxInvoice')) await noteCredit(ctx, saved);
  if (taxPapersOn()) await ctx.scheduler.runAfter(0, internal.pos.paperJobs.creditNote, { snapshotId: saved._id });
}

type Event = Pick<Job<'orderRefund'>, 'returned' | 'refundId' | 'returnId' | 'rows'> & { key?: string; visitRefund?: Doc<'appointmentRefunds'>; stayRefund?: Doc<'bookingRefunds'> };
/** When the first copy was ever made. Money that moved since has, or gets, its own paper; what moved before never will. */
const firstCopyAt = async (ctx: ReadCtx) => (await ctx.db.query('receiptSnapshots').first())?.createdAt ?? Infinity;
/**
 * What had gone back on a bill older than the papers, from the recorded money. Rows hold what Return items took off
 * them; its mirror rows (`returnId`) say the same again and don't count. `event`: the refund being written now, which
 * is in the record already.
 */
async function creditedInRecord(ctx: ReadCtx, order: Doc<'orders'>, lines: PaperLine[], rows: readonly Doc<'orderLines'>[], event?: Event): Promise<Credited[]> {
  const from = await firstCopyAt(ctx);
  if ((order.paidAt ?? 0) >= from) return [];
  const back = new Map<string, number>(), add = (key: string | null | undefined, amount: number) => { if (key) back.set(key, (back.get(key) ?? 0) + amount); };
  for (const row of rows) add(row._id, row.saleSnapshot?.returnedAmount ?? 0);
  // A return since then whose paper is still missing: its rows are on its note.
  for (const row of rows.some(row => row.saleSnapshot?.returnedAmount) ? await ctx.db.query('orderReturns').withIndex('by_orderId_and_status', q => q.eq('orderId', order._id).eq('status', 'completed')).take(MAX_ORDER_REFUNDS) : []) {
    if (row.completedAt! < from || event?.returnId === row._id) continue;
    for (const part of await returnRows(ctx, order._id, row._id, rows)) add(part.key, -part.amount);
  }
  // Return items and row refunds never meet on one receipt.
  if (event?.returned) for (const row of event.rows ?? []) add(row.key, -row.amount);
  else for (const row of await ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(MAX_ORDER_REFUNDS)) if (!row.returnId && row.createdAt < from && row._id !== event?.refundId) add(row.lineId, row.amount);
  if (event?.visitRefund || rows.some(row => row.appointmentId)) {
    for (const row of await ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(MAX_ORDER_REFUNDS)) {
      if (!row.returnId && row.recordedAt < from && row._id !== event?.visitRefund?._id) add(await chargedRow(ctx, order._id, { appointmentId: row.appointmentId }, rows), row.amount);
    }
  }
  if (event?.stayRefund || rows.some(row => row.bookingId)) {
    for (const row of await ctx.db.query('bookingRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(MAX_ORDER_REFUNDS)) {
      if (row.recordedAt < from && row._id !== event?.stayRefund?._id) add(await chargedRow(ctx, order._id, { bookingId: row.bookingId }, rows), row.amount);
    }
  }
  return lines.flatMap(line => {
    const covered = lineCovered(line), amount = Math.min(covered, Math.max(0, back.get(line.key ?? '') ?? 0));
    return amount ? [{ key: line.key!, amount, vatBase: roundRatio(BigInt(line.vatBase) * BigInt(amount), covered) }] : [];
  });
}
type OrderWas = Job<'orderCorrection'>['was'];
/** The first copy of a paid bill; made from the record when the payment is older than the copies or its own copy failed. */
async function orderRoot(ctx: MutationCtx, order: Doc<'orders'>, { event, was }: { event?: Event; was?: OrderWas } = {}): Promise<Snapshot | null> {
  const root = await readSnapshot(ctx, orderKey(order));
  if (root || order.receiptNumber === undefined) return root;
  const rows = await orderLines(ctx, order._id);
  const taken = await ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(PAYMENTS);
  const vouchers = taken.filter(tender => tender.method === 'voucher'), now = was ?? orderNow(order);
  const paid = paidBillOf(order, {
    lines: rows, tenders: now.tenders ? [...now.tenders, ...vouchers] : taken, receiptNumber: order.receiptNumber, key: order.settleKey ?? 'paid',
    at: now.at ?? order.paidAt ?? order.updatedAt, by: order.paidBy ?? order.createdBy, customer: now.buyer ?? null,
  });
  const credited = await creditedInRecord(ctx, order, paid.lines, rows, event);
  return writeOrder(ctx, order._id, { ...without(paid, 'customerId'), ...(now.customerId ? { customerId: now.customerId } : {}) }, { fromRecord: Date.now(), ...(credited.length ? { credited } : {}) });
}
/** Who a paid bill is for and how it was paid, after its corrections. */
function orderNow(order: Doc<'orders'>): OrderWas {
  const buyer = contact(order.amendedCustomer === undefined ? order.customerSnapshot : order.amendedCustomer), at = order.paymentEffectiveAt ?? order.paidAt;
  return { ...(order.customerId ? { customerId: order.customerId } : {}), ...(buyer ? { buyer } : {}), ...(at === undefined ? {} : { at }), ...(order.amendedTenders ? { tenders: order.amendedTenders.map(tenderOf) } : {}) };
}

/** Money back on rows of a bill: a row refund, or one finished return with every way it was paid back. */
export function keepOrderRefund(ctx: MutationCtx, order: Doc<'orders'>, refund: { of: { refundId: Id<'orderRefunds'> } | { returnId: Id<'orderReturns'> }; rows: Array<{ lineId: Id<'orderLines'>; amount: number; vatBase?: number }>; tenders: PaperTender[]; at: number; by: string; reason: string }): Promise<void> {
  const { of, rows, ...event } = refund;
  return keep(ctx, { kind: 'orderRefund', orderId: order._id, ...event, rows: rows.map(({ lineId, ...row }) => ({ key: lineId, ...row })), ...('refundId' in of ? { key: refundKey.order(of.refundId), refundId: of.refundId, returned: false } : { key: refundKey.return(of.returnId), returnId: of.returnId, returned: true }) });
}
/** What one finished return took off each row: the money rows it wrote beside itself, for its visits too. */
async function returnRows(ctx: ReadCtx, orderId: Id<'orders'>, returnId: Id<'orderReturns'>, lines?: readonly Doc<'orderLines'>[]): Promise<Array<{ key: string; amount: number }>> {
  const back = new Map<string, number>(), add = (key: string | null, amount: number) => { if (key) back.set(key, (back.get(key) ?? 0) + amount); };
  for (const row of await ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(MAX_ORDER_REFUNDS)) if (row.returnId === returnId) add(row.lineId, row.amount);
  for (const row of await ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(MAX_ORDER_REFUNDS)) {
    if (row.returnId === returnId) add(await chargedRow(ctx, orderId, { appointmentId: row.appointmentId }, lines), row.amount);
  }
  return [...back].map(([key, amount]) => ({ key, amount }));
}

/** The bill row that charged a visit or stay: its own row, or a paid row linked to it later. */
async function chargedRow(ctx: ReadCtx, orderId: Id<'orders'>, source: { appointmentId: Id<'appointments'> } | { bookingId: Id<'bookings'> }, rows?: readonly Doc<'orderLines'>[]): Promise<string | null> {
  const own = (rows ?? await orderLines(ctx, orderId)).find(line => 'appointmentId' in source ? line.appointmentId === source.appointmentId : line.bookingId === source.bookingId);
  if (own) return own._id;
  return (await sourceLineLinks(ctx, source, 'active')).find(link => link.orderId === orderId)?.lineId ?? null;
}

/** Money back on a visit, from its own payment or from the bill that charged it. Copies written by a return have the return's paper. */
export const keepVisitRefund = (ctx: MutationCtx, refundId: Id<'appointmentRefunds'>) => keep(ctx, { kind: 'visitRefund', refundId });
/** Money back on a stay, from its own payment or from the bill that charged it. */
export const keepStayRefund = (ctx: MutationCtx, refundId: Id<'bookingRefunds'>) => keep(ctx, { kind: 'stayRefund', refundId });

type Correction = { reason: string; by: string; tenders?: PaperTender[]; at?: number; customer?: { id: Id<'customers'> | undefined; buyer: PaperBuyer | undefined } };
/** A corrected payment gets a new copy; the first one stays and reads as replaced. */
async function writeCorrection(ctx: MutationCtx, root: Snapshot, change: Correction, kind: 'payment' | 'void', again: boolean) {
  const last = await lastCorrection(ctx, root._id), was = last ?? root;
  if (last?.kind === 'void') return;
  const customerId = change.customer ? change.customer.id : was.customerId, buyer = change.customer ? change.customer.buyer : was.buyer, tenders = change.tenders ?? was.tenders, at = change.at ?? was.at;
  // Made again at night: a later correction has already said the same.
  if (again && kind === 'payment' && customerId === was.customerId && at === was.at && JSON.stringify([buyer, tenders]) === JSON.stringify([was.buyer, was.tenders])) return;
  const turn = (last?.turn ?? 0) + 1, byName = await signerName(ctx, change.by);
  reserveWrites(ctx, 1);
  await ctx.db.insert('receiptSnapshots', {
    ...without(was, '_id', '_creationTime', 'customerId', 'buyer', 'byName', 'credited', 'fromRecord'), kind, sourceKey: `correction:${root._id}:${turn}`, corrects: root._id, turn, tenders, at,
    ...(customerId ? { customerId } : {}), ...(buyer ? { buyer } : {}), reason: change.reason, by: change.by, ...(byName ? { byName } : {}), createdAt: Date.now(),
  });
  if (kind === 'void') return cancelTaxInvoiceOf(ctx, root.sourceKey, { reason: change.reason, by: change.by });
  if (!change.customer) return;
  // A tax invoice keeps the name it was given out with, so someone has to replace it.
  const invoice = await livePaper(ctx, root.sourceKey, 'taxInvoice');
  if (invoice && invoice.customerId !== customerId) await noteGap(ctx, { key: payerGap(invoice._id), kind: 'payer', documentId: invoice._id, branchId: invoice.branchId, number: invoice.documentNumber });
  else if (invoice) await closeGap(ctx, payerGap(invoice._id));
}

/** Call after the bill was patched, with the bill as it was before. Vouchers keep their part of the payment; only the other ways to pay can be corrected. */
export const keepOrderCorrection = (ctx: MutationCtx, order: Doc<'orders'>, change: Pick<Doc<'orderCorrections'>, 'reason' | 'actor'>) =>
  keep(ctx, { kind: 'orderCorrection', orderId: order._id, reason: change.reason, by: change.actor, was: orderNow(order) });
export const keepOrderVoid = (ctx: MutationCtx, order: Doc<'orders'>, by: string, reason: string) => keep(ctx, { kind: 'orderVoid', orderId: order._id, reason, by });
/** A corrected or cancelled entry on a visit or a stay, after its row was patched. Payments made on a bill have no paper of their own. */
export function keepEntryCorrection(ctx: MutationCtx, before: Doc<'appointmentPayments'> | Doc<'bookingPayments'>, by: string, reason: string): Promise<void> {
  const more = { reason, by, was: { method: before.method, at: before.effectiveAt } };
  return keep(ctx, 'appointmentId' in before ? { kind: 'visitCorrection', paymentId: before._id, ...more } : { kind: 'stayCorrection', paymentId: before._id, ...more });
}

/** Makes the copy of one money event. `again`: made later than the event, by the nightly check. */
export async function runPaperJob(ctx: MutationCtx, job: PaperJob, again: boolean): Promise<void> {
  switch (job.kind) {
    case 'orderPayment': {
      if (job.paid) return void await writeOrder(ctx, job.orderId, job.paid);
      const order = await ctx.db.get(job.orderId);
      if (order) await orderRoot(ctx, order);
      return;
    }
    case 'orderRefund': {
      const order = await ctx.db.get(job.orderId);
      if (!order) return;
      const { key: sourceKey, tenders, at, by, reason, returnId } = job, rows = job.rows ?? (returnId ? await returnRows(ctx, order._id, returnId) : []);
      // Never guess which rows, and so which VAT: it stays on the owner's list instead.
      if (!job.rows && rows.reduce((sum, row) => sum + row.amount, 0) !== tenders.reduce((sum, tender) => sum + tender.amount, 0)) throw new Error('The rows of a return are not known'); // invariant-only: caught, and noted as a missing copy
      const root = await orderRoot(ctx, order, { event: { ...job, rows } });
      return writeRefund(ctx, root, { sourceKey, source: { orderId: order._id }, rows, tenders, currency: order.currency, at, by, reason }, !again);
    }
    case 'visitPayment': case 'visitCorrection': {
      const payment = await ctx.db.get(job.paymentId), visit = payment ? await ctx.db.get(payment.appointmentId) : null;
      if (!payment || !visit) return;
      if (job.kind === 'visitPayment') return void await writeVisit(ctx, visit, payment, again ? { fromRecord: Date.now() } : {});
      const root = await readSnapshot(ctx, visitKey(payment)) ?? await writeVisit(ctx, visit, payment, { fromRecord: Date.now() }, job.was);
      return root ? writeCorrection(ctx, root, entryChange(job, payment), payment.status === 'cancelled' ? 'void' : 'payment', again) : undefined;
    }
    case 'stayPayment': case 'stayCorrection': {
      const payment = await ctx.db.get(job.paymentId), stay = payment ? await ctx.db.get(payment.bookingId) : null;
      if (!payment || !stay || payment.origin === 'pos') return;
      if (job.kind === 'stayPayment') return void await writeStay(ctx, stay, payment, again ? { fromRecord: Date.now() } : {});
      const root = await readSnapshot(ctx, stayKey(payment._id)) ?? await writeStay(ctx, stay, payment, { fromRecord: Date.now() }, job.was);
      return root ? writeCorrection(ctx, root, entryChange(job, payment), payment.status === 'cancelled' ? 'void' : 'payment', again) : undefined;
    }
    case 'visitRefund': {
      const refund = await ctx.db.get(job.refundId), visit = refund ? await ctx.db.get(refund.appointmentId) : null;
      if (!refund || !visit) return;
      const order = refund.orderId ? await ctx.db.get(refund.orderId) : null, payment = refund.paymentId ? await ctx.db.get(refund.paymentId) : null;
      const root = order ? await orderRoot(ctx, order, { event: { returned: false, visitRefund: refund } }) : payment && (await readSnapshot(ctx, visitKey(payment)) ?? await writeVisit(ctx, visit, payment, await paidBackBefore(ctx, visit._id, payment, (await ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visit._id)).take(PAYMENTS)).filter(row => row._id !== refund._id))));
      return writeRefund(ctx, root, {
        sourceKey: refundKey.visit(refund._id), source: { appointmentId: visit._id, ...(order ? { orderId: order._id } : {}) }, rows: [{ key: order ? await chargedRow(ctx, order._id, { appointmentId: visit._id }) : visit._id, amount: refund.amount }],
        tenders: [{ method: refund.method, amount: refund.amount }], currency: refund.currency, at: refund.effectiveAt, by: refund.recordedBy, reason: refund.reason,
      }, !again);
    }
    case 'stayRefund': {
      const refund = await ctx.db.get(job.refundId), stay = refund ? await ctx.db.get(refund.bookingId) : null;
      if (!refund || !stay) return;
      const order = refund.orderId ? await ctx.db.get(refund.orderId) : null, payment = refund.paymentId ? await ctx.db.get(refund.paymentId) : null;
      const root = order ? await orderRoot(ctx, order, { event: { returned: false, stayRefund: refund } }) : payment && (await readSnapshot(ctx, stayKey(payment._id)) ?? await writeStay(ctx, stay, payment, await paidBackBefore(ctx, stay._id, payment, (await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', stay._id)).take(PAYMENTS)).filter(row => row._id !== refund._id))));
      return writeRefund(ctx, root, {
        sourceKey: refundKey.stay(refund._id), source: { bookingId: stay._id, ...(order ? { orderId: order._id } : {}) }, rows: [{ key: order ? await chargedRow(ctx, order._id, { bookingId: stay._id }) : stay._id, amount: refund.amount }],
        tenders: [{ method: payment ? paidWith(payment, refund.method) : refund.method, amount: refund.amount }], currency: refund.currency, at: refund.effectiveAt, by: refund.recordedBy, reason: refund.reason,
      }, !again);
    }
    case 'orderCorrection': case 'orderVoid': {
      const order = await ctx.db.get(job.orderId);
      if (!order) return;
      const root = await orderRoot(ctx, order, job.kind === 'orderCorrection' ? { was: job.was } : {});
      if (!root) return;
      if (job.kind === 'orderVoid') return writeCorrection(ctx, root, job, 'void', again);
      const now = orderNow(order);
      return writeCorrection(ctx, root, {
        reason: job.reason, by: job.by, ...(order.paymentEffectiveAt === undefined ? {} : { at: order.paymentEffectiveAt }),
        ...(now.tenders ? { tenders: [...now.tenders, ...root.tenders.filter(tender => tender.method === 'voucher')] } : {}),
        ...(order.amendedCustomer === undefined ? {} : { customer: { id: now.customerId, buyer: now.buyer } }),
      }, 'payment', again);
    }
  }
}
const entryChange = (job: { reason: string; by: string }, payment: Doc<'appointmentPayments'> | Doc<'bookingPayments'>): Correction => ({
  reason: job.reason, by: job.by, ...(payment.status === 'cancelled' ? {} : { at: payment.effectiveAt, tenders: [{ method: payment.method, amount: payment.amount }] }),
});
/** What had gone back on a payment older than the papers. */
async function paidBackBefore(ctx: ReadCtx, key: string, payment: { _id: string; recordedAt: number }, refunds: ReadonlyArray<{ paymentId?: string; recordedAt: number; amount: number }>): Promise<FromRecord> {
  const from = await firstCopyAt(ctx), before = payment.recordedAt >= from ? 0 : refunds.reduce((sum, row) => row.paymentId === payment._id && row.recordedAt < from ? sum + row.amount : sum, 0);
  return { fromRecord: Date.now(), ...(before ? { credited: [{ key, amount: before, vatBase: before }] } : {}) };
}
