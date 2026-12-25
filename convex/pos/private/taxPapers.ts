import type { WithoutSystemFields } from 'convex/server';
import { internal } from '../../_generated/api';
import { findStaffGrantByEmail } from '../../auth/model';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readBranch } from '../../branches/model';
import { flags } from '../../lib/env';
import { reserveWrites } from '../../lib/readBudget';
import { MAX_ORDER_REFUNDS } from '../../shared/orderMath';
import { addTotals, cleanTaxId, creditValues, issuerKey, NO_TOTALS, paperNumber, sellerProblem, subtractTotals, validTaxId, walkInName, type PaperSeller, type PaperTotals } from '../../shared/papers';
import { refuse } from '../../shared/refuse';
import { resortTodayIso } from '../../shared/time';
import { closeGap, creditGap, gapOf, noteGap, payerGap, roomLeft } from './paperGaps';

/**
 * The only writers of `taxDocuments` and its counters. A number is read, used and raised in the one mutation
 * that stores the paper, so Convex runs two people one after the other and a failed write gives no number away.
 * The words, lines and money of a paper are never patched: only `status` and what explains it.
 */

export type TaxDocument = Doc<'taxDocuments'>;
type ReadCtx = QueryCtx | MutationCtx;
type NewPaper = Omit<WithoutSystemFields<TaxDocument>, 'issuer' | 'year' | 'number' | 'documentNumber' | 'status' | 'issuedAt' | 'issuedByName' | 'revision'>;

/** Off by default, and nothing of it works without the visit page. */
export const taxPapersOn = () => flags.customerVisit() && flags.taxDocuments();

/** The name someone has now, to print on what they do now; none for what came from the bank. */
export async function signerName(ctx: ReadCtx, by: string | undefined): Promise<string | undefined> {
  return !by || by.startsWith('system:') ? undefined : (await findStaffGrantByEmail(ctx, by))?.displayName ?? undefined;
}

/** The live paper of one kind for one money event (or one bill, for an invoice); a replaced or cancelled one no longer counts. */
export function livePaper(ctx: ReadCtx, sourceKey: string, kind: TaxDocument['kind']): Promise<TaxDocument | null> {
  return ctx.db.query('taxDocuments').withIndex('by_sourceKey_and_kind_and_status', q => q.eq('sourceKey', sourceKey).eq('kind', kind).eq('status', 'issued')).first();
}
/** Whether a live credit note stands on this tax invoice, however many were cancelled. */
export async function hasLiveCredit(ctx: ReadCtx, id: Id<'taxDocuments'>): Promise<boolean> {
  return await ctx.db.query('taxDocuments').withIndex('by_creditFor_and_status', q => q.eq('creditFor', id).eq('status', 'issued')).first() !== null;
}

/**
 * Who sells: the company as the receipt froze it. A receipt from before the real company details were added
 * holds the placeholder; its tax paper then takes the same branch's details of now.
 */
export async function taxSeller(ctx: ReadCtx, frozen: PaperSeller, branchId: Id<'branches'>): Promise<PaperSeller> {
  if (validTaxId(frozen.taxId)) return frozen;
  return (await readBranch(ctx, branchId))?.issuer ?? frozen;
}

/** The last number of one series: one company and branch code, one kind, one year. */
const counters = (ctx: ReadCtx, seller: PaperSeller, kind: TaxDocument['kind'], year: number) =>
  ctx.db.query('taxDocumentCounters').withIndex('by_issuer_and_kind_and_year', q => q.eq('issuer', issuerKey(seller)).eq('kind', kind).eq('year', year));
/** To look at only: Settings must open even when a series is broken. */
export const shownNumber = async (ctx: ReadCtx, seller: PaperSeller, kind: TaxDocument['kind'], year: number) => ((await counters(ctx, seller, kind, year).first())?.value ?? 0) + 1;

/** Stores a paper with the next number of its series. Every check comes before this. */
export async function insertPaper(ctx: MutationCtx, paper: NewPaper): Promise<TaxDocument> {
  const problem = sellerProblem(paper.seller);
  if (problem) refuse('seller_missing', problem);
  const now = Date.now(), year = Number(resortTodayIso(now).slice(0, 4)), issuer = issuerKey(paper.seller);
  const [counter, issuedByName] = await Promise.all([counters(ctx, paper.seller, paper.kind, year).unique(), signerName(ctx, paper.issuedBy)]);
  const number = (counter?.value ?? 0) + 1;
  const taken = await ctx.db.query('taxDocuments').withIndex('by_issuer_and_kind_and_year_and_number', q => q.eq('issuer', issuer).eq('kind', paper.kind).eq('year', year).eq('number', number)).first();
  if (taken) throw new Error('A paper number is already used'); // invariant-only: the counter is raised with every paper
  reserveWrites(ctx, 2);
  const id = await ctx.db.insert('taxDocuments', {
    ...paper, seller: { ...paper.seller, taxId: cleanTaxId(paper.seller.taxId), branchCode: paper.seller.branchCode.trim() }, issuer, year, number,
    documentNumber: paperNumber(paper.kind, year, paper.seller.branchCode.trim(), number), status: 'issued', issuedAt: now, ...(issuedByName ? { issuedByName } : {}), revision: 1,
  });
  if (counter) await ctx.db.patch(counter._id, { value: number });
  else await ctx.db.insert('taxDocumentCounters', { issuer, kind: paper.kind, year, value: number });
  return (await ctx.db.get(id))!;
}

/** How one refund stands: its live credit note, and whether that is one on the live tax invoice (or there is no tax invoice). */
export type CreditState = { note: TaxDocument | null; stands: boolean; gap: Doc<'paperGaps'> | null };
async function creditState(ctx: ReadCtx, refund: Doc<'receiptSnapshots'>, taxInvoice: TaxDocument | null): Promise<CreditState> {
  const [note, gap] = await Promise.all([livePaper(ctx, refund.sourceKey, 'creditNote'), gapOf(ctx, creditGap(refund._id))]);
  return { note, stands: note !== null && (!taxInvoice || note.creditFor === taxInvoice._id), gap };
}
/** Someone said that this refund stays without a credit note. */
const isLeft = ({ note, gap }: CreditState) => !note && gap?.state === 'done' && gap.left !== undefined;

export type CreditFacts = CreditState & { snapshot: Doc<'receiptSnapshots'>; taxInvoice: TaxDocument | null; seller: PaperSeller };
/** What a refund's credit note is made from: the live tax invoice of the payment, or else its receipt. */
export async function creditFacts(ctx: ReadCtx, snapshot: Doc<'receiptSnapshots'>): Promise<CreditFacts> {
  const paid = snapshot.refundOf ? await ctx.db.get(snapshot.refundOf) : null;
  const taxInvoice = paid ? await livePaper(ctx, paid.sourceKey, 'taxInvoice') : null;
  return { snapshot, taxInvoice, seller: taxInvoice?.seller ?? await taxSeller(ctx, snapshot.seller, snapshot.branchId), ...await creditState(ctx, snapshot, taxInvoice) };
}

/** The first paper of a refund, what it was worth before this refund and what is right after it. */
export function refundCorrection({ original, credited = [], lines, totals }: Doc<'receiptSnapshots'>): NonNullable<TaxDocument['correction']> | null {
  if (!original) return null;
  const here = new Map(lines.map(line => [line.key, line]));
  const creditedBefore = credited.reduce((sum, row) => ({
    total: sum.total + row.amount - (here.get(row.key)?.amount ?? 0), vatBase: sum.vatBase + row.vatBase - (here.get(row.key)?.vatBase ?? 0),
  }), { total: 0, vatBase: 0 });
  return { number: original.number, at: original.at, ...creditValues(original.totals, creditedBefore, totals) };
}

/** What the live credit notes of a tax invoice have taken off it so far. */
async function creditedOn(ctx: ReadCtx, id: Id<'taxDocuments'>): Promise<PaperTotals> {
  let sum = NO_TOTALS;
  for await (const note of ctx.db.query('taxDocuments').withIndex('by_creditFor_and_status', q => q.eq('creditFor', id).eq('status', 'issued'))) sum = addTotals(sum, note.totals);
  return sum;
}

/**
 * One refund event = one live credit note, with the first paper, what it said, what is right, and the difference. It is
 * made out to the buyer of the live tax invoice and stands on that customer's list, whoever the payer is now. What the
 * invoice said before is its total less its own live notes, never the refunds: the two can differ while a note is
 * missing. A note that stood on an earlier paper of this payment gives way to the new one.
 */
export async function insertCreditNote(ctx: MutationCtx, { snapshot, taxInvoice, seller, note: old }: CreditFacts, made: { by: string; reason: string }, credited?: PaperTotals): Promise<TaxDocument> {
  if (!snapshot.original) refuse('refused', 'The first receipt of this money is not known.');
  const customerId = taxInvoice ? taxInvoice.customerId : snapshot.customerId;
  const before = taxInvoice && subtractTotals(taxInvoice.totals, credited ?? await creditedOn(ctx, taxInvoice._id));
  const settings = await ctx.db.query('paperSettings').withIndex('by_branchId', q => q.eq('branchId', snapshot.branchId)).unique();
  const { orderId, appointmentId, bookingId } = snapshot, language = taxInvoice?.language ?? settings?.language ?? 'both';
  reserveWrites(ctx, old ? 2 : 0);
  if (old) await ctx.db.patch(old._id, { status: 'replaced', cancelled: { by: made.by, reason: 'Made again for the new tax invoice', at: Date.now() }, revision: old.revision + 1 });
  const note = await insertPaper(ctx, {
    branchId: snapshot.branchId, kind: 'creditNote', ...(customerId ? { customerId } : {}),
    source: orderId ? { orderId } : appointmentId ? { appointmentId } : { bookingId: bookingId! },
    sourceKey: snapshot.sourceKey, snapshotId: snapshot._id, ...(taxInvoice ? { creditFor: taxInvoice._id } : {}), ...(taxInvoice?.companyId ? { companyId: taxInvoice.companyId } : {}),
    seller, buyer: taxInvoice?.buyer ?? snapshot.buyer ?? { name: walkInName(language) }, lines: snapshot.lines, totals: snapshot.totals, tenders: snapshot.tenders, currency: snapshot.currency,
    language, reason: made.reason, paidAt: snapshot.at, ...(old ? { replaces: old._id, replacesNumber: old.documentNumber } : {}),
    correction: before ? { number: taxInvoice.documentNumber, at: taxInvoice.issuedAt, before, after: subtractTotals(before, snapshot.totals) } : refundCorrection(snapshot)!,
    ...(snapshot.footer ? { footer: snapshot.footer } : {}), issuedBy: made.by,
  });
  if (old) await ctx.db.patch(old._id, { replacedBy: note._id });
  await closeGap(ctx, creditGap(snapshot._id));
  return note;
}

/** What came of making a refund's credit note by itself. `person`: someone took the last one back, so someone has to say what now. */
export type AutoCredit = 'done' | 'off' | 'person';
/**
 * The credit note of one refund, made by itself. A refund is done only while it has a live note on the live tax
 * invoice, or someone said it needs none. Without a tax invoice and a real tax ID there is nothing to make yet.
 */
export async function autoCreditNote(ctx: MutationCtx, snapshotId: Id<'receiptSnapshots'>): Promise<AutoCredit> {
  const snapshot = await ctx.db.get(snapshotId);
  if (!taxPapersOn()) return 'off';
  if (!snapshot?.original) return 'done';
  const facts = await creditFacts(ctx, snapshot);
  if (facts.stands || isLeft(facts)) return 'done';
  // One that a person cancelled isn't made again behind their back; one that this system owes (`retry`) is.
  if (!facts.note && facts.gap?.state !== 'retry' && await hadPaper(ctx, snapshot.sourceKey, 'creditNote')) return 'person';
  if (!facts.taxInvoice && sellerProblem(facts.seller)) return 'done';
  await insertCreditNote(ctx, facts, { by: snapshot.by ?? 'system:papers', reason: facts.note?.reason ?? snapshot.reason ?? 'Money given back' });
  return 'done';
}
/** Whether this money event ever had a paper of that kind, live or not. */
export async function hadPaper(ctx: ReadCtx, sourceKey: string, kind: TaxDocument['kind']): Promise<boolean> {
  return await ctx.db.query('taxDocuments').withIndex('by_sourceKey_and_kind_and_status', q => q.eq('sourceKey', sourceKey).eq('kind', kind)).first() !== null;
}

/** The refunds of one payment, oldest first, with how each stands. */
export async function refundsOf(ctx: ReadCtx, root: Id<'receiptSnapshots'>, taxInvoice: TaxDocument | null): Promise<Array<CreditState & { refund: Doc<'receiptSnapshots'> }>> {
  const refunds = await ctx.db.query('receiptSnapshots').withIndex('by_refundOf', q => q.eq('refundOf', root)).take(MAX_ORDER_REFUNDS);
  refunds.sort((a, b) => a.at - b.at || a._creationTime - b._creationTime);
  return Promise.all(refunds.filter(refund => refund.original).map(async refund => ({ refund, ...await creditState(ctx, refund, taxInvoice) })));
}
/** A refund whose credit note is on its way: never made, or owed after its tax invoice was made again. Not one that a person cancelled or left out. */
export async function creditIsComing(ctx: ReadCtx, state: CreditState & { refund: Doc<'receiptSnapshots'> }): Promise<boolean> {
  return !state.stands && !isLeft(state) && (state.note !== null || state.gap?.state === 'retry' || !await hadPaper(ctx, state.refund.sourceKey, 'creditNote'));
}

/**
 * Makes every credit note that a new tax invoice lacks, oldest refund first: those that stood on the paper before it,
 * those someone cancelled and those someone left out, because the new paper says the whole amount again.
 */
export async function renewCreditNotes(ctx: MutationCtx, documentId: Id<'taxDocuments'>, by: string): Promise<void> {
  const taxInvoice = (await ctx.db.get(documentId))!, paid = (await ctx.db.get(taxInvoice.snapshotId!))!;
  let credited = await creditedOn(ctx, documentId);
  for (const { refund, ...state } of await refundsOf(ctx, paid.corrects ?? paid._id, taxInvoice)) {
    if (state.stands) continue;
    const note = await insertCreditNote(ctx, { ...state, snapshot: refund, taxInvoice, seller: taxInvoice.seller }, { by, reason: state.note?.reason ?? refund.reason ?? 'Money given back' }, credited);
    credited = addTotals(credited, note.totals);
  }
}
/**
 * Call right after a tax invoice is stored in place of another. Its credit notes come in the same action; when they
 * can't, the invoice stands, each missing one is on the owner's list, and they are tried again at once and every night.
 */
export async function keepCreditNotes(ctx: MutationCtx, taxInvoice: TaxDocument, root: Id<'receiptSnapshots'>, by: string): Promise<void> {
  const refunds = await refundsOf(ctx, root, taxInvoice);
  if (!refunds.length) return;
  try {
    await ctx.runMutation(internal.pos.paperJobs.renewNotes, { documentId: taxInvoice._id, by }, { transactionLimits: await roomLeft(ctx, refunds.length) });
  } catch (error) {
    console.error('Papers: credit notes not made again', error instanceof Error ? error.name : 'error');
    const missing = refunds.filter(row => !row.stands).map(row => row.refund);
    for (const refund of missing) await noteCredit(ctx, refund, { error });
    await ctx.scheduler.runAfter(0, internal.pos.paperJobs.creditNotes, { snapshotIds: missing.map(refund => refund._id) });
  }
}
/** Puts a refund without its credit note on the owner's list. */
export const noteCredit = (ctx: MutationCtx, refund: Doc<'receiptSnapshots'>, more: { person?: boolean; error?: unknown } = {}) =>
  noteGap(ctx, { key: creditGap(refund._id), kind: 'creditNote', snapshotId: refund._id, branchId: refund.branchId, ...(refund.receiptNumber ? { number: refund.receiptNumber } : {}), ...more });

/** A paper that no longer counts. Its number, words and money stay. */
export async function cancelPaper(ctx: MutationCtx, paper: TaxDocument, made: { by: string; reason: string }): Promise<number> {
  reserveWrites(ctx, 1);
  await ctx.db.patch(paper._id, { status: 'cancelled', cancelled: { ...made, at: Date.now() }, revision: paper.revision + 1 });
  if (paper.kind === 'taxInvoice') await closeGap(ctx, payerGap(paper._id));
  // Its refund has no credit note now. It stays on the list until there is one, or someone says it needs none.
  const refund = paper.kind === 'creditNote' && paper.snapshotId ? await ctx.db.get(paper.snapshotId) : null;
  if (refund) await noteCredit(ctx, refund, { person: true });
  return paper.revision + 1;
}
/** The payment never came: the tax invoice made from it can't stand. Also with the switch off. */
export async function cancelTaxInvoiceOf(ctx: MutationCtx, sourceKey: string, made: { by: string; reason: string }): Promise<void> {
  const paper = await livePaper(ctx, sourceKey, 'taxInvoice');
  if (paper) await cancelPaper(ctx, paper, made);
}
