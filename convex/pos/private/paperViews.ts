import { MAX_ORDER_REFUNDS } from '../../shared/orderMath';
import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { findStaffGrantByEmail, type CustomerActor } from '../../auth/model';
import { creditedNow, paperActions, sellerProblem, type BillState, type PaperActions, type PaperFacts } from '../../shared/papers';
import { refuse } from '../../shared/refuse';
import { billState as billStateOf, guestPaper, guestPaperContent, paperBuyer, paperLanguage, paperLine, paperSeller, paperSource, paperTender, paperTotals, sendChannel, taxDocumentKind, taxDocumentStatus } from '../paperTables';
import { invoiceState, samePerson, sourceCustomer, type PaperSource } from './paperBills';
import { lastCorrection, lastRefund, type Snapshot } from './paperSnapshots';
import { RECEIPT_LINKS_PER_ORDER, receiptLinksEnabled } from './receiptLinkModel';
import { creditFacts, creditIsComing, hadPaper, hasLiveCredit, livePaper, refundCorrection, refundsOf, taxPapersOn, taxSeller, type CreditFacts, type TaxDocument } from './taxPapers';

/** One paper as every page shows it, with the one answer to "what can be done with it now". */

type ReadCtx = QueryCtx | MutationCtx;
export const paperRef = v.union(v.object({ documentId: v.id('taxDocuments') }), v.object({ snapshotId: v.id('receiptSnapshots') }));
const step = v.union(v.null(), v.object({ ok: v.literal(true) }), v.object({ ok: v.literal(false), why: v.string() }));
export const paperView = v.object({
  ref: paperRef, kind: v.union(v.literal('receipt'), v.literal('refund'), taxDocumentKind), number: v.union(v.null(), v.string()), status: taxDocumentStatus,
  at: v.number(), by: v.union(v.null(), v.string()), dueDate: v.union(v.null(), v.string()), currency: v.string(), language: paperLanguage,
  seller: paperSeller, buyer: v.union(v.null(), paperBuyer), lines: v.array(paperLine), totals: paperTotals, tenders: v.array(paperTender),
  source: v.union(v.null(), paperSource),
  creditFor: v.union(v.null(), v.id('taxDocuments')), replaces: v.union(v.null(), v.id('taxDocuments')), replacedBy: v.union(v.null(), v.id('taxDocuments')),
  reason: v.union(v.null(), v.string()), revision: v.number(),
  events: v.array(v.object({
    kind: v.union(v.literal('printed'), v.literal('sent'), v.literal('stopped')), copy: v.optional(v.union(v.literal('original'), v.literal('copy'))), channel: v.optional(sendChannel),
    to: v.optional(v.string()), by: v.string(), at: v.number(),
    /** The link a send made, and whether it still opens the paper. */
    linkId: v.optional(v.id('receiptLinks')), link: v.optional(v.union(v.literal('open'), v.literal('stopped'))),
  })),
  /** When the money moved, where the paper was made on another day. */
  paidAt: v.union(v.null(), v.number()),
  /** Number of the paper this one replaces. */
  replacesNumber: v.union(v.null(), v.string()),
  /** The receipt a tax invoice was made from. */
  receiptNumber: v.union(v.null(), v.string()),
  /** Made from the record on that day, because the payment had no copy. */
  fromRecord: v.union(v.null(), v.number()),
  /** The first paper of a refund or credit note, and what it said before and says now. */
  correction: v.union(v.null(), v.object({ number: v.string(), at: v.number(), before: paperTotals, after: paperTotals })),
  /** Paid back on this receipt so far. */
  refunded: v.number(),
  /** The papers of that money back, oldest first; one of another payer is left out. */
  refunds: v.array(v.object({ snapshotId: v.id('receiptSnapshots'), at: v.number(), total: v.number() })),
  /** An invoice: how its bill stands, and what is still to pay (null once it is closed). */
  billState: v.union(v.null(), billStateOf), left: v.union(v.null(), v.number()),
  /** A tax invoice whose sale has another payer now, so it has to be replaced. The id only for someone who may open that customer. */
  payerChanged: v.union(v.null(), v.object({ customerId: v.union(v.null(), v.id('customers')) })),
  /**
   * What making its tax invoice (again) does to the refunds of this payment, oldest first: each gets a new credit note,
   * in place of the live one named here. Empty while no tax invoice can be made from here.
   */
  renews: v.array(v.object({ number: v.union(v.null(), v.string()), total: v.number() })),
  /** A refund that stays without a credit note, because someone said so. */
  noCredit: v.union(v.null(), v.object({ reason: v.string(), by: v.string(), at: v.number() })),
  /** Why it no longer counts, who said so and when. */
  over: v.union(v.null(), v.object({ reason: v.string(), by: v.string(), at: v.number() })),
  payNote: v.union(v.null(), v.string()), footer: v.union(v.null(), v.string()),
  actions: v.object({ print: v.union(v.literal('original'), v.literal('copy')), send: step, taxInvoice: step, creditNote: step, replace: step, cancel: step, skipCredit: step }),
});
export type PaperView = Infer<typeof paperView>;
export type Paper = { document: TaxDocument } | { snapshot: Snapshot };
export type PaperReader = {
  actor: Pick<CustomerActor, 'permissions'>; /** Names by email, read once per page. */ names: Map<string, string | null>;
  /** Whether this person may open that customer; asked before another customer's paper is named. */ opens: (customerId: Id<'customers'>) => Promise<boolean>;
};

/** Shown of one paper's prints and sends; the original print is looked up on its own. */
const EVENTS = 30;

const eventsOf = (ctx: ReadCtx, paper: Paper) => 'document' in paper
  ? ctx.db.query('paperEvents').withIndex('by_documentId_and_at', q => q.eq('documentId', paper.document._id))
  : ctx.db.query('paperEvents').withIndex('by_snapshotId_and_at', q => q.eq('snapshotId', paper.snapshot._id));
/** The original is always the first print, so the oldest rows tell. */
export async function originalPrinted(ctx: ReadCtx, paper: Paper): Promise<boolean> {
  for await (const row of eventsOf(ctx, paper).order('asc')) if (row.event.kind === 'printed') return true;
  return false;
}
export const paperLinks = (ctx: ReadCtx, paper: Paper) => 'document' in paper
  ? ctx.db.query('receiptLinks').withIndex('by_documentId', q => q.eq('documentId', paper.document._id)).take(RECEIPT_LINKS_PER_ORDER)
  : ctx.db.query('receiptLinks').withIndex('by_snapshotId', q => q.eq('snapshotId', paper.snapshot._id)).take(RECEIPT_LINKS_PER_ORDER);

/** The name staff gave themselves; the email when they have none; nothing for what came from the bank. */
async function nameOf(ctx: ReadCtx, reader: PaperReader, by: string | undefined): Promise<string | null> {
  if (!by || by.startsWith('system:')) return null;
  if (!reader.names.has(by)) reader.names.set(by, (await findStaffGrantByEmail(ctx, by))?.displayName ?? null);
  return reader.names.get(by) ?? by;
}

/** Whether a receipt or refund paper still counts, and what took its place. With tax papers off, none took its place. */
async function snapshotState(ctx: ReadCtx, snapshot: Snapshot): Promise<{ status: TaxDocument['status']; by: Snapshot | null; paper: TaxDocument | null; refundedBy: Snapshot | null; credit: CreditFacts | null }> {
  const refund = snapshot.kind === 'refund', root = snapshot.corrects ? await ctx.db.get(snapshot.corrects) ?? snapshot : snapshot;
  const [last, credit, invoice, refundedBy] = await Promise.all([
    refund ? null : lastCorrection(ctx, root._id),
    taxPapersOn() && refund ? creditFacts(ctx, snapshot) : null,
    taxPapersOn() && !refund ? livePaper(ctx, root.sourceKey, 'taxInvoice') : null,
    refund ? null : lastRefund(ctx, root._id),
  ]);
  // A credit note on a tax invoice that was replaced doesn't count for the one that is live.
  const paper = credit?.stands ? credit.note : invoice;
  if (last && last._id !== snapshot._id) return { status: last.kind === 'void' && last.turn === (snapshot.turn ?? 0) + 1 ? 'cancelled' : 'replaced', by: last, paper, refundedBy, credit };
  return { status: paper ? 'replaced' : 'issued', by: null, paper, refundedBy, credit };
}
/** The payment of a tax invoice as it stands after its corrections. */
export async function paymentNow(ctx: ReadCtx, document: TaxDocument): Promise<{ root: Snapshot; now: Snapshot } | null> {
  const from = document.snapshotId ? await ctx.db.get(document.snapshotId) : null, root = from?.corrects ? await ctx.db.get(from.corrects) : from;
  return root && { root, now: await lastCorrection(ctx, root._id) ?? root };
}
async function payerOf(ctx: ReadCtx, reader: PaperReader, named: Id<'customers'> | undefined, now: Id<'customers'> | undefined): Promise<PaperFacts['payer']> {
  if (await samePerson(ctx, named, now)) return 'same';
  return !now ? 'nobody' : await reader.opens(now) ? 'changed' : 'away';
}

/** Everything `paperActions` asks, read fresh. The list and every write use this one. */
type PaperState = {
  actions: PaperActions; status: TaxDocument['status']; bill: BillState | null; left: number | null; refunded: number; replaced: Snapshot | null; paper: TaxDocument | null; links: Doc<'receiptLinks'>[];
  payerChanged: PaperView['payerChanged']; renews: PaperView['renews']; noCredit: Doc<'paperGaps'>['left'] | null;
};
export async function paperState(ctx: ReadCtx, paper: Paper, reader: PaperReader): Promise<PaperState> {
  const { permissions } = reader.actor;
  const facts: PaperFacts = {
    kind: 'receipt', status: 'issued', mayMoney: permissions.includes('money'), mayTax: permissions.includes('money'), mayRefund: permissions.includes('refund'),
    taxOn: taxPapersOn(), linksOn: receiptLinksEnabled(), linksLeft: true, printed: false,
    vat: 0, sellerProblem: null, liveTaxInvoice: null, refunded: false, hadTaxInvoice: false, named: true, liveCreditNote: null, original: false, creditWaits: false, liveCredits: false, creditsWait: false, payer: 'same', bill: null,
  };
  const [links, printed] = await Promise.all([paperLinks(ctx, paper), originalPrinted(ctx, paper)]);
  facts.linksLeft = links.length < RECEIPT_LINKS_PER_ORDER;
  facts.printed = printed;
  let left: number | null = null, refunded = 0, replaced: Snapshot | null = null, made: TaxDocument | null = null, payerChanged: PaperView['payerChanged'] = null, renews: PaperView['renews'] = [], noCredit: Doc<'paperGaps'>['left'] | null = null;
  const renewed = (rows: Awaited<ReturnType<typeof refundsOf>>) => rows.map(({ refund, note }) => ({ number: note?.documentNumber ?? null, total: refund.totals.total }));
  if ('document' in paper) {
    const { document } = paper;
    Object.assign(facts, { kind: document.kind, status: document.status });
    if (document.kind === 'taxInvoice') {
      const [credited, payment] = await Promise.all([hasLiveCredit(ctx, document._id), paymentNow(ctx, document)]);
      facts.liveCredits = credited;
      if (payment) {
        refunded = creditedNow((await lastRefund(ctx, payment.root._id) ?? payment.root).credited);
        if (document.status === 'issued') facts.payer = await payerOf(ctx, reader, document.customerId, payment.now.customerId);
        if (document.status === 'issued' && refunded) {
          const refunds = await refundsOf(ctx, payment.root._id, document);
          renews = renewed(refunds);
          for (const row of refunds) facts.creditsWait ||= await creditIsComing(ctx, row);
        }
        if (facts.payer !== 'same') payerChanged = { customerId: facts.payer === 'changed' ? payment.now.customerId! : null };
      }
    }
    if (document.kind === 'invoice' && document.status === 'issued') ({ state: facts.bill, left } = await invoiceState(ctx, document));
  } else {
    const { snapshot } = paper, state = await snapshotState(ctx, snapshot), root = snapshot.corrects ? await ctx.db.get(snapshot.corrects) : snapshot;
    // A copy made from the record already says what had gone back before it.
    const credited = snapshot.kind === 'refund' ? undefined : (state.refundedBy ?? root)?.credited;
    refunded = creditedNow(credited);
    replaced = state.by;
    made = state.paper;
    if (state.credit) {
      const { gap, note } = state.credit;
      facts.creditWaits = !state.credit.stands && gap !== null && gap.state !== 'done';
      noCredit = !note && gap?.state === 'done' ? gap.left ?? null : null;
    } else if (facts.taxOn) {
      facts.named = Boolean(snapshot.customerId ?? await sourceCustomer(ctx, snapshot));
      if (root && state.refundedBy) facts.hadTaxInvoice = await hadPaper(ctx, root.sourceKey, 'taxInvoice');
      if (root && facts.hadTaxInvoice && !made && state.status === 'issued') renews = renewed(await refundsOf(ctx, root._id, null));
    }
    Object.assign(facts, {
      kind: snapshot.kind === 'refund' ? 'refund' : 'receipt', status: state.status, vat: snapshot.totals.vat, refunded: refunded > 0 || Boolean(state.refundedBy), original: Boolean(snapshot.original),
      sellerProblem: facts.taxOn ? sellerProblem(await taxSeller(ctx, snapshot.seller, snapshot.branchId)) : null,
      ...(snapshot.kind === 'refund' ? { liveCreditNote: made?.documentNumber ?? null } : { liveTaxInvoice: made?.documentNumber ?? null }),
    });
    if (made && !await samePerson(ctx, made.customerId, snapshot.customerId)) {
      facts.payer = 'changed';
      // Another person's paper took its place: said, but not opened from here.
      if (!made.customerId || !await reader.opens(made.customerId)) made = null;
    }
  }
  return { actions: paperActions(facts), status: facts.status, bill: facts.bill, left, refunded, replaced, paper: made, links, payerChanged, renews, noCredit };
}

export const snapshotSource = (row: Pick<Snapshot, 'orderId' | 'appointmentId' | 'bookingId'>): PaperSource | null =>
  row.orderId ? { orderId: row.orderId } : row.appointmentId ? { appointmentId: row.appointmentId } : row.bookingId ? { bookingId: row.bookingId } : null;

async function refundPapers(ctx: ReadCtx, paper: Paper, reader: PaperReader): Promise<PaperView['refunds']> {
  const payment = 'document' in paper
    ? (await paymentNow(ctx, paper.document))?.root._id
    : paper.snapshot.corrects ?? paper.snapshot._id;
  const owner = 'document' in paper ? paper.document.customerId : paper.snapshot.customerId;
  if (!payment) return [];
  const rows = await ctx.db.query('receiptSnapshots').withIndex('by_refundOf', q => q.eq('refundOf', payment)).take(MAX_ORDER_REFUNDS);
  const shown = await Promise.all(rows.map(async row => await samePerson(ctx, row.customerId, owner) || row.customerId && await reader.opens(row.customerId) ? { snapshotId: row._id, at: row.at, total: row.totals.total } : null));
  return shown.flatMap(row => row ? [row] : []).sort((a, b) => a.at - b.at);
}

export async function viewPaper(ctx: ReadCtx, paper: Paper, reader: PaperReader): Promise<PaperView> {
  const [state, events] = await Promise.all([paperState(ctx, paper, reader), eventsOf(ctx, paper).order('desc').take(EVENTS)]);
  const shown = await Promise.all(events.map(async ({ event, by, at }) => ({
    ...event, by: await nameOf(ctx, reader, by) ?? by, at, ...(event.kind === 'sent' ? { link: state.links.some(link => link._id === event.linkId) ? 'open' as const : 'stopped' as const } : {}),
  })));
  const base = { status: state.status, refunded: state.refunded, refunds: state.refunded ? await refundPapers(ctx, paper, reader) : [], billState: state.bill, left: state.left, payerChanged: state.payerChanged, actions: state.actions, events: shown, renews: state.renews,
    noCredit: state.noCredit ? { ...state.noCredit, by: await nameOf(ctx, reader, state.noCredit.by) ?? state.noCredit.by } : null };
  if ('document' in paper) {
    const { document: row } = paper;
    // The other half of a replacement may be someone else's paper: its number is on this one, its page is not.
    const near = async (id: Id<'taxDocuments'> | undefined) => {
      const other = id ? await ctx.db.get(id) : null;
      return other && (await samePerson(ctx, other.customerId, row.customerId) || other.customerId && await reader.opens(other.customerId)) ? other._id : null;
    };
    return {
      ...base, ref: { documentId: row._id }, kind: row.kind, number: row.documentNumber, at: row.issuedAt, by: row.issuedByName ?? await nameOf(ctx, reader, row.issuedBy), dueDate: row.dueDate ?? null,
      currency: row.currency, language: row.language, seller: row.seller, buyer: row.buyer, lines: row.lines, totals: row.totals, tenders: row.tenders ?? [], source: row.source,
      creditFor: row.creditFor ?? null, replaces: await near(row.replaces), replacedBy: await near(row.replacedBy), reason: row.reason ?? null, revision: row.revision,
      paidAt: row.paidAt ?? null, replacesNumber: row.replacesNumber ?? null, receiptNumber: row.receiptNumber ?? null, fromRecord: null, correction: row.correction ?? null,
      over: row.cancelled ? { ...row.cancelled, by: await nameOf(ctx, reader, row.cancelled.by) ?? row.cancelled.by } : null, payNote: row.payNote ?? null, footer: row.footer ?? null,
    };
  }
  const { snapshot: row } = paper;
  return {
    ...base, ref: { snapshotId: row._id }, kind: row.kind === 'refund' ? 'refund' : 'receipt', number: row.receiptNumber ?? null, at: row.at, by: row.byName ?? await nameOf(ctx, reader, row.by), dueDate: null,
    currency: row.currency, language: 'both', seller: row.seller, buyer: row.buyer ?? null, lines: row.lines, totals: row.totals, tenders: row.tenders, source: snapshotSource(row),
    creditFor: null, replaces: null, replacedBy: state.paper?._id ?? null, reason: row.reason ?? null, revision: 1, paidAt: null, replacesNumber: null, receiptNumber: null, fromRecord: row.fromRecord ?? null,
    correction: refundCorrection(row),
    over: state.replaced ? { reason: state.replaced.reason ?? '', by: state.replaced.byName ?? await nameOf(ctx, reader, state.replaced.by) ?? 'Online payment', at: state.replaced.createdAt } : null,
    payNote: null, footer: row.footer ?? null,
  };
}

type Row = { at: number; made: number; id: string; paper: Paper };
/** Newest first; papers of the same moment by when they were written, then by id, so a page never splits or repeats them. */
const newer = (a: Omit<Row, 'paper'>, b: Omit<Row, 'paper'>) => b.at - a.at || b.made - a.made || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
const cursorOf = (row: Row) => `${row.at}:${row.made}:${row.id}`;
function readCursor(value: string): Omit<Row, 'paper'> {
  const [at, made, id] = value.split(':');
  if (!id || !Number.isFinite(Number(at)) || !Number.isFinite(Number(made))) refuse('cursor', 'Open the list again.');
  return { at: Number(at), made: Number(made), id };
}
/** Read of one bill, visit or stay, or of one single moment. */
const SOURCE_ROWS = 100;

/**
 * Papers of one customer, newest first; `source`: only those of one bill, visit or stay. Each is there because its
 * own customer is this one, whoever the bill belongs to now. `unowned`: also the ones of that source made before
 * anyone was named. Tax papers are left out while they are switched off.
 */
export async function paperPage(ctx: QueryCtx, from: { customerIds: readonly Id<'customers'>[]; source?: PaperSource; unowned: boolean }, after: string | undefined, limit: number): Promise<{ papers: Paper[]; next: string | null }> {
  const snapshot = (row: Snapshot): Row => ({ at: row.at, made: row._creationTime, id: row._id, paper: { snapshot: row } }), document = (row: TaxDocument): Row => ({ at: row.issuedAt, made: row._creationTime, id: row._id, paper: { document: row } });
  const cursor = after === undefined ? null : readCursor(after), taxOn = taxPapersOn(), rows: Row[] = [];
  if (from.source) {
    const { source } = from;
    const [snapshots, documents] = await Promise.all([
      'orderId' in source ? ctx.db.query('receiptSnapshots').withIndex('by_orderId', q => q.eq('orderId', source.orderId)).order('desc').take(SOURCE_ROWS)
        : 'appointmentId' in source ? ctx.db.query('receiptSnapshots').withIndex('by_appointmentId', q => q.eq('appointmentId', source.appointmentId)).order('desc').take(SOURCE_ROWS)
          : ctx.db.query('receiptSnapshots').withIndex('by_bookingId', q => q.eq('bookingId', source.bookingId)).order('desc').take(SOURCE_ROWS),
      !taxOn ? [] : 'orderId' in source ? ctx.db.query('taxDocuments').withIndex('by_source_orderId', q => q.eq('source.orderId', source.orderId)).order('desc').take(SOURCE_ROWS)
        : 'appointmentId' in source ? ctx.db.query('taxDocuments').withIndex('by_source_appointmentId', q => q.eq('source.appointmentId', source.appointmentId)).order('desc').take(SOURCE_ROWS)
          : ctx.db.query('taxDocuments').withIndex('by_source_bookingId', q => q.eq('source.bookingId', source.bookingId)).order('desc').take(SOURCE_ROWS),
    ]);
    const mine = (row: { customerId?: Id<'customers'> }) => row.customerId ? from.customerIds.includes(row.customerId) : from.unowned;
    rows.push(...snapshots.filter(mine).map(snapshot), ...documents.filter(mine).map(document));
  } else {
    const until = cursor?.at ?? Number.MAX_SAFE_INTEGER;
    for (const customerId of from.customerIds) {
      const [snapshots, documents, sameSnapshots, sameDocuments] = await Promise.all([
        ctx.db.query('receiptSnapshots').withIndex('by_customerId_and_at', q => q.eq('customerId', customerId).lt('at', until)).order('desc').take(limit + 1),
        taxOn ? ctx.db.query('taxDocuments').withIndex('by_customerId_and_issuedAt', q => q.eq('customerId', customerId).lt('issuedAt', until)).order('desc').take(limit + 1) : [],
        cursor ? ctx.db.query('receiptSnapshots').withIndex('by_customerId_and_at', q => q.eq('customerId', customerId).eq('at', cursor.at).lte('_creationTime', cursor.made)).order('desc').take(SOURCE_ROWS) : [],
        cursor && taxOn ? ctx.db.query('taxDocuments').withIndex('by_customerId_and_issuedAt', q => q.eq('customerId', customerId).eq('issuedAt', cursor.at).lte('_creationTime', cursor.made)).order('desc').take(SOURCE_ROWS) : [],
      ]);
      rows.push(...[...snapshots, ...sameSnapshots].map(snapshot), ...[...documents, ...sameDocuments].map(document));
    }
  }
  const left = rows.filter(row => !cursor || newer(row, cursor) > 0).sort(newer), page = left.slice(0, limit);
  return { papers: page.map(row => row.paper).filter(paper => !('snapshot' in paper) || paper.snapshot.kind !== 'void'), next: left.length > limit ? cursorOf(page[page.length - 1]) : null };
}

/** A tax paper is as good as gone while tax papers are switched off. */
export async function readPaper(ctx: ReadCtx, ref: Infer<typeof paperRef>): Promise<Paper | null> {
  if ('documentId' in ref) { const document = taxPapersOn() ? await ctx.db.get(ref.documentId) : null; return document && { document }; }
  const snapshot = await ctx.db.get(ref.snapshotId);
  return snapshot && snapshot.kind !== 'void' ? { snapshot } : null;
}
export const paperRow = (paper: Paper): Doc<'taxDocuments'> | Doc<'receiptSnapshots'> => 'document' in paper ? paper.document : paper.snapshot;

/** What a guest's link reads with: no rights, and no other customer. */
const GUEST = (): PaperReader => ({ actor: { permissions: [] }, names: new Map(), opens: async () => false });
/** Which paper it is, for anyone who has the link; nothing about the buyer or what was bought. */
export async function guestSummary(ctx: QueryCtx, paper: Paper): Promise<Infer<typeof guestPaper>> {
  const { kind, number, at, currency, totals, seller, status, billState, left, dueDate, refunded } = await viewPaper(ctx, paper, GUEST());
  return { state: 'paper', kind, number, at, currency, total: totals.total, from: seller.legalName, status, billState, left, dueDate, refunded };
}
export async function guestContent(ctx: QueryCtx, paper: Paper): Promise<Infer<typeof guestPaperContent>> {
  const view = await viewPaper(ctx, paper, GUEST());
  const { kind, number, status, billState, at, by, dueDate, currency, language, seller, totals, tenders, paidAt, replacesNumber, receiptNumber, fromRecord, correction, refunded, left, payNote, footer } = view;
  return {
    state: 'content', kind, number, status, billState, at, by: by?.includes('@') ? null : by, dueDate, currency, language, seller, totals, tenders, paidAt, replacesNumber, receiptNumber, fromRecord, correction, refunded, left, payNote, footer,
    // Printed on the paper: the names, address and tax ID it was made out to; not how to reach the person.
    buyer: view.buyer && { name: view.buyer.name, ...(view.buyer.taxId ? { taxId: view.buyer.taxId } : {}), ...(view.buyer.branchCode ? { branchCode: view.buyer.branchCode } : {}), ...(view.buyer.address ? { address: view.buyer.address } : {}) },
    lines: view.lines.map(line => { const shown = { ...line }; delete shown.key; return shown; }),
    // A credit note must say why; a correction's reason is for staff.
    reason: kind === 'creditNote' ? view.reason : null,
  };
}
