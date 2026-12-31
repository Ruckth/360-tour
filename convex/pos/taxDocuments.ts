import { v } from 'convex/values';
import { customerMutation, customerQuery, requireCustomerPermission, type CustomerActor, type CustomerCtx } from '../auth/model';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { canAccessCheckoutOrderBranch } from './private/checkoutAccess';
import { hasOwnList } from './private/customerAccess';
import { TRIP_RECEIPT_DAYS } from '../bookings/model';
import { listBranchesForAccess, PRIMARY_BRANCH, readBranchByKey, requireBranchAccess } from '../branches/model';
import { addDays, isIsoDate } from '../shared/dates';
import { randomSecret } from '../shared/displayTokens';
import { cleanBuyer, cleanSendTo, INVOICE_DAYS_MAX, PAPER_DEFAULTS, PAPER_NOTE_MAX, PAPER_REASON_MAX, paperNumber, sellerProblem, type PaperBuyer, type PaperStep } from '../shared/papers';
import { refuse } from '../shared/refuse';
import { DAY_MS, resortTodayIso } from '../shared/time';
import { refuseCustomer, requireCustomerSubject, type CustomerSubject } from '../visits/model';
import { gapKind, paperBuyer, paperLanguage, paperSeller, paperSize, paperSource, sendChannel, taxDocumentKind } from './paperTables';
import { invoiceState, readBill, sourceCustomer, sourceId } from './private/paperBills';
import { closeGap, leaveCredit, openGaps, payerGap } from './private/paperGaps';
import { onceFor } from './private/paperRequests';
import { originalPrinted, paperPage, paperRef, paperRow, paperState, paperView, paymentNow, readPaper, snapshotSource, viewPaper, type Paper, type PaperReader } from './private/paperViews';
import { insertReceiptLink, receiptLinksEnabled, receiptTokenHash } from './private/receiptLinkModel';
import { cancelPaper, creditFacts, insertCreditNote, insertPaper, keepCreditNotes, livePaper, shownNumber, taxPapersOn, taxSeller, type TaxDocument } from './private/taxPapers';

/**
 * Receipts, invoices, tax invoices and credit notes on the Money tab. `list`, `get`, `printed` and `sendLink`
 * also cover plain receipts, so they work with TAX_DOCUMENTS_ENABLED off; making or changing a tax paper needs
 * it (`feature: 'tax'`), and with it off no tax paper can be opened at all. Every write asks the same question as the list (`paperState`) before it does anything.
 */

const issued = v.object({ documentId: v.id('taxDocuments'), documentNumber: v.string() });
const buyer = v.union(v.object({ companyId: v.id('customerCompanies') }), v.object({ person: paperBuyer }));
type Buyer = { companyId: Id<'customerCompanies'> } | { person: PaperBuyer };
const answer = (paper: TaxDocument) => ({ documentId: paper._id, documentNumber: paper.documentNumber });

/**
 * The paper with the customer it belongs to; one answer for "gone" and "not yours". That customer is the one on the
 * paper, never the one its bill has now. A paper of nobody is only for someone who may open every customer and see
 * money; `customer` is null while its bill names no one either.
 */
type PaperSubject = Omit<CustomerSubject, 'customer'> & { customer: CustomerSubject['customer'] | null };
async function requirePaper(ctx: CustomerCtx, key: 'money' | 'refund', ref: Parameters<typeof readPaper>[1]): Promise<PaperSubject & { paper: Paper; reader: PaperReader }> {
  const paper = await readPaper(ctx, ref);
  if (!paper) refuseCustomer();
  const own = paperRow(paper).customerId, customerId = own ?? await sourceCustomer(ctx, 'snapshot' in paper ? paper.snapshot : paper.document.source);
  const subject = customerId ? await requireCustomerSubject(ctx, key, customerId) : { actor: await requireCustomerPermission(ctx, key), customer: null, customerIds: [] };
  if (!own && !opensNobody(subject.actor)) refuseCustomer();
  if (!await inBranches(ctx, subject.actor, paper)) refuseCustomer();
  return { ...subject, paper, reader: readerOf(ctx, subject) };
}
/** The same branch rule as the receipt or bill the paper is about, for someone with their own list. */
async function inBranches(ctx: CustomerCtx, actor: CustomerActor, paper: Paper) {
  const source = 'snapshot' in paper ? paper.snapshot : paper.document.source;
  const orderId = source && 'orderId' in source ? source.orderId : undefined;
  if (!hasOwnList(actor) || !orderId) return true;
  const order = await ctx.db.get(orderId);
  return !order || canAccessCheckoutOrderBranch(actor, order);
}
const opensNobody = ({ permissions }: Pick<CustomerActor, 'permissions'>) => permissions.includes('openAll') && permissions.includes('money');
const within = async (ctx: CustomerCtx, actor: CustomerActor, papers: readonly Paper[]) => {
  const open = await Promise.all(papers.map(paper => inBranches(ctx, actor, paper)));
  return papers.filter((_, index) => open[index]);
};
/** Who is looking, for one request: names and customers are looked up once. */
function readerOf(ctx: CustomerCtx, { actor, customerIds }: PaperSubject): PaperReader {
  const known = new Map<Id<'customers'>, Promise<boolean>>(customerIds.map(id => [id, Promise.resolve(true)]));
  return {
    actor, names: new Map(),
    opens: id => {
      if (!known.has(id)) known.set(id, requireCustomerSubject(ctx, 'money', id).then(() => true, () => false));
      return known.get(id)!;
    },
  };
}
function requireStep(step: PaperStep) {
  if (!step) refuse('refused', 'This can\'t be done with this paper.');
  if (!step.ok) refuse('refused', step.why);
}
const checkRevision = (paper: TaxDocument, expected: number) => { if (paper.revision !== expected) refuse('changed', 'This paper changed. Look at it again.'); };
function cleanReason(value: string) {
  const reason = value.trim();
  if (!reason || reason.length > PAPER_REASON_MAX) refuse('reason', `Give a reason of 1 to ${PAPER_REASON_MAX} characters.`);
  return reason;
}
/** The buyer as it goes on the paper. A company is copied, so editing it later changes nothing given out. */
async function readBuyer(ctx: MutationCtx, given: Buyer, customerIds: readonly Id<'customers'>[]): Promise<{ buyer: PaperBuyer; companyId?: Id<'customerCompanies'> }> {
  const company = 'companyId' in given ? await ctx.db.get(given.companyId) : null;
  if ('companyId' in given && (!company || company.archivedAt !== undefined || !customerIds.includes(company.customerId))) refuse('company_gone', 'This company is no longer on the list. Choose again.');
  const clean = cleanBuyer(company ? { name: company.name, taxId: company.taxId, branchCode: company.branchCode, address: company.address, ...(company.email ? { email: company.email } : {}) } : (given as { person: PaperBuyer }).person, Boolean(company));
  if ('problem' in clean) refuse('buyer', clean.problem);
  if (company) await ctx.db.patch(company._id, { lastUsedAt: Date.now() });
  return { buyer: clean.buyer, ...(company ? { companyId: company._id } : {}) };
}
async function branchPaper(ctx: QueryCtx | MutationCtx, branchId: Id<'branches'>) {
  return { ...PAPER_DEFAULTS, ...await ctx.db.query('paperSettings').withIndex('by_branchId', q => q.eq('branchId', branchId)).unique() };
}

const LIST_MAX = 30;
const listResult = v.object({
  papers: v.array(paperView), /** Give it back as `after` for the next page; null at the end. */ next: v.union(v.null(), v.string()),
  /** What a new paper starts with, and why none can be made yet. */
  defaults: v.object({ language: paperLanguage, size: paperSize, invoiceDays: v.number(), problem: v.union(v.null(), v.string()) }),
});
/**
 * Papers of one customer, newest first. `source`: only this customer's papers of that bill, visit or stay, and, for
 * someone who may open every customer, the ones of nobody while it is this customer's. `customerId` null: only the
 * ones of nobody, of one `source`, whoever that bill is for now.
 */
export const list = customerQuery({
  permission: 'money',
  args: { customerId: v.union(v.null(), v.id('customers')), after: v.optional(v.string()), limit: v.number(), source: v.optional(paperSource) },
  returns: listResult,
  handler: async (ctx, args) => {
    const subject: PaperSubject = args.customerId ? await requireCustomerSubject(ctx, 'money', args.customerId) : { actor: await requireCustomerPermission(ctx, 'money'), customer: null, customerIds: [] }, { actor, customerIds } = subject;
    if (!args.customerId && (!args.source || !opensNobody(actor))) refuseCustomer();
    const owner = args.source && actor.permissions.includes('openAll') ? await sourceCustomer(ctx, args.source) : undefined;
    // Someone being erased is closed to everyone, also the papers from before they were named.
    if (!args.customerId && owner) await requireCustomerSubject(ctx, 'money', owner);
    const limit = Math.min(LIST_MAX, Math.max(1, Math.floor(args.limit) || 1)), reader = readerOf(ctx, subject);
    const { papers, next } = await paperPage(ctx, { customerIds, ...(args.source ? { source: args.source } : {}), unowned: !args.customerId || Boolean(owner && customerIds.includes(owner)) }, args.after, limit);
    const branch = await readBranchByKey(ctx, PRIMARY_BRANCH.key), set = branch ? await branchPaper(ctx, branch._id) : PAPER_DEFAULTS;
    return {
      papers: await Promise.all((await within(ctx, actor, papers)).map(paper => viewPaper(ctx, paper, reader))), next,
      defaults: { language: set.language, size: set.size, invoiceDays: set.invoiceDays, problem: branch ? sellerProblem(branch.issuer) : 'This resort has no branch yet.' },
    };
  },
});

const getResult = v.object({ paper: paperView, size: paperSize, /** Null: a paper of nobody. */ customerId: v.union(v.null(), v.id('customers')) });
/** One paper, for its own page and `?doc=`. */
export const get = customerQuery({
  permission: 'money',
  args: { paper: paperRef },
  returns: getResult,
  handler: async (ctx, args) => {
    const { customer, paper, reader } = await requirePaper(ctx, 'money', args.paper);
    return { paper: await viewPaper(ctx, paper, reader), size: (await branchPaper(ctx, paperRow(paper).branchId)).size, customerId: customer?._id ?? null };
  },
});

/** A tax invoice for a paid receipt, or an invoice for something to pay later. */
export const issue = customerMutation({
  permission: 'money', feature: 'tax',
  args: {
    customerId: v.id('customers'),
    paper: v.union(
      v.object({ kind: v.literal('taxInvoice'), snapshotId: v.id('receiptSnapshots') }),
      v.object({ kind: v.literal('invoice'), source: paperSource, /** Of that order, appointment or stay. */ expectedRevision: v.number(), dueDate: v.string() }),
    ),
    buyer, language: paperLanguage, operationKey: v.string(),
  },
  returns: issued,
  handler: async (ctx, args) => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'money', args.customerId);
    return onceFor(ctx, { by: actor.email, action: 'issue', args }, async () => {
      const made = { language: args.language, issuedBy: actor.email };
      if (args.paper.kind === 'taxInvoice') {
        const { paper, reader, customerIds: owners } = await requirePaper(ctx, 'money', { snapshotId: args.paper.snapshotId });
        if (!('snapshot' in paper) || !owners.includes(customer._id)) refuseCustomer();
        const { snapshot } = paper, source = snapshotSource(snapshot);
        requireStep((await paperState(ctx, paper, reader)).actions.taxInvoice);
        if (!source) refuse('refused', 'This receipt has no bill.');
        // The key of the first receipt, so a corrected payment can't get a second tax invoice.
        const root = snapshot.corrects ? (await ctx.db.get(snapshot.corrects))! : snapshot;
        const taxInvoice = await insertPaper(ctx, {
          ...made, ...await readBuyer(ctx, args.buyer, customerIds), kind: 'taxInvoice', branchId: snapshot.branchId, customerId: customer._id, source, sourceKey: root.sourceKey, snapshotId: snapshot._id,
          seller: await taxSeller(ctx, snapshot.seller, snapshot.branchId), lines: snapshot.lines, totals: snapshot.totals, tenders: snapshot.tenders, currency: snapshot.currency, paidAt: snapshot.at,
          ...(snapshot.receiptNumber ? { receiptNumber: snapshot.receiptNumber } : {}), ...(snapshot.footer ? { footer: snapshot.footer } : {}),
        });
        // Made again after a refund: the refund's credit note belongs to this one now.
        await keepCreditNotes(ctx, taxInvoice, root._id, actor.email);
        return answer(taxInvoice);
      }
      const { source, expectedRevision, dueDate } = args.paper, bill = await readBill(ctx, source);
      if (!bill?.customerId || !customerIds.includes(bill.customerId)) refuseCustomer();
      if (bill.revision !== expectedRevision) refuse('changed', 'This bill changed. Look at it again.');
      if (bill.problem) refuse('refused', bill.problem);
      if (!bill.branch) refuse('seller_missing', 'This resort has no branch yet.');
      const today = resortTodayIso();
      if (!isIsoDate(dueDate) || dueDate < today || dueDate > addDays(today, INVOICE_DAYS_MAX)) refuse('due_date', 'Choose a day from today to one year from now.');
      const sourceKey = `invoice:${sourceId(source)}`, live = await livePaper(ctx, sourceKey, 'invoice');
      if (live) {
        if ((await invoiceState(ctx, live)).state !== 'closed') refuse('refused', `Invoice ${live.documentNumber} is already made for this. Fix or cancel it first.`);
        // It asks for something that is no longer so; one bill has one live invoice.
        await cancelPaper(ctx, live, { reason: 'The bill changed', by: actor.email });
      }
      const set = await branchPaper(ctx, bill.branch._id);
      return answer(await insertPaper(ctx, {
        ...made, ...await readBuyer(ctx, args.buyer, customerIds), kind: 'invoice', branchId: bill.branch._id, customerId: customer._id, source, sourceKey, sourceRevision: bill.revision,
        seller: bill.branch.issuer, lines: bill.lines, totals: bill.totals, currency: bill.currency, dueDate, ...(set.payNote ? { payNote: set.payNote } : {}), ...(set.footer ? { footer: set.footer } : {}),
      }));
    });
  },
});

const cancelResult = v.object({ revision: v.number() });
export const cancel = customerMutation({
  permission: 'refund', feature: 'tax',
  args: { documentId: v.id('taxDocuments'), expectedRevision: v.number(), reason: v.string(), operationKey: v.string() },
  returns: cancelResult,
  handler: async (ctx, args) => {
    const { actor, paper, reader } = await requirePaper(ctx, 'refund', { documentId: args.documentId });
    if (!('document' in paper)) refuseCustomer();
    return onceFor(ctx, { by: actor.email, action: 'cancel', args }, async () => {
      const reason = cleanReason(args.reason);
      checkRevision(paper.document, args.expectedRevision);
      requireStep((await paperState(ctx, paper, reader)).actions.cancel);
      return { revision: await cancelPaper(ctx, paper.document, { reason, by: actor.email }) };
    });
  },
});

/** Issues a new paper in place of a wrong one; both stay. The credit notes of a tax invoice are made again for the new one in the same action. A tax invoice follows the payment as it stands now: when the payer was corrected, the new one is that person's. */
export const replace = customerMutation({
  permission: 'refund', feature: 'tax',
  args: { documentId: v.id('taxDocuments'), expectedRevision: v.number(), buyer, language: paperLanguage, reason: v.string(), operationKey: v.string() },
  returns: issued,
  handler: async (ctx, args) => {
    const { actor, customerIds, paper, reader } = await requirePaper(ctx, 'refund', { documentId: args.documentId });
    if (!('document' in paper)) refuseCustomer();
    return onceFor(ctx, { by: actor.email, action: 'replace', args }, async () => {
      const { document } = paper, reason = cleanReason(args.reason), now = Date.now();
      checkRevision(document, args.expectedRevision);
      const { actions, payerChanged } = await paperState(ctx, paper, reader);
      requireStep(actions.replace);
      const paid = document.kind === 'taxInvoice' ? await paymentNow(ctx, document) : null, payment = paid?.now, payer = payerChanged?.customerId ? await requireCustomerSubject(ctx, 'refund', payerChanged.customerId) : null;
      const { branchId, kind, source, sourceKey, sourceRevision, seller, lines, totals, currency, dueDate, payNote, footer, receiptNumber } = document;
      const customerId = payer?.customer._id ?? document.customerId, snapshotId = payment?._id ?? document.snapshotId, paidAt = payment?.at ?? document.paidAt, tenders = payment?.tenders ?? document.tenders;
      // Off first, so there is never a moment with two live papers for one payment.
      await ctx.db.patch(document._id, { status: 'replaced', cancelled: { reason, by: actor.email, at: now }, revision: document.revision + 1 });
      const next = await insertPaper(ctx, {
        branchId, kind, source, sourceKey, seller, lines, totals, currency, ...(customerId ? { customerId } : {}), ...(snapshotId ? { snapshotId } : {}), ...(sourceRevision === undefined ? {} : { sourceRevision }),
        ...(dueDate ? { dueDate } : {}), ...(paidAt === undefined ? {} : { paidAt }), ...(tenders ? { tenders } : {}), ...(payNote ? { payNote } : {}), ...(footer ? { footer } : {}), ...(receiptNumber ? { receiptNumber } : {}),
        ...await readBuyer(ctx, args.buyer, payer?.customerIds ?? customerIds), language: args.language, reason, replaces: document._id, replacesNumber: document.documentNumber, issuedBy: actor.email,
      });
      await ctx.db.patch(document._id, { replacedBy: next._id });
      await closeGap(ctx, payerGap(document._id));
      if (paid) await keepCreditNotes(ctx, next, paid.root._id, actor.email);
      return answer(next);
    });
  },
});

/** The credit note for one refund event (`refundSnapshotId`); one per event, however many methods it was paid back with. */
export const creditFor = customerMutation({
  permission: 'refund', feature: 'tax',
  args: { refundSnapshotId: v.id('receiptSnapshots'), reason: v.string(), operationKey: v.string() },
  returns: issued,
  handler: async (ctx, args) => {
    const { actor, paper, reader } = await requirePaper(ctx, 'refund', { snapshotId: args.refundSnapshotId });
    if (!('snapshot' in paper)) refuseCustomer();
    return onceFor(ctx, { by: actor.email, action: 'creditFor', args }, async () => {
      const reason = cleanReason(args.reason);
      requireStep((await paperState(ctx, paper, reader)).actions.creditNote);
      return answer(await insertCreditNote(ctx, await creditFacts(ctx, paper.snapshot), { by: actor.email, reason }));
    });
  },
});

const skipCreditResult = v.null();
/** Someone decides that a refund stays without a credit note, and why. Then it is no longer missing. */
export const skipCredit = customerMutation({
  permission: 'refund', feature: 'tax',
  args: { refundSnapshotId: v.id('receiptSnapshots'), reason: v.string(), operationKey: v.string() },
  returns: skipCreditResult,
  handler: async (ctx, args) => {
    const { actor, paper, reader } = await requirePaper(ctx, 'refund', { snapshotId: args.refundSnapshotId });
    if (!('snapshot' in paper)) refuseCustomer();
    return onceFor(ctx, { by: actor.email, action: 'skipCredit', args }, async () => {
      const reason = cleanReason(args.reason);
      requireStep((await paperState(ctx, paper, reader)).actions.skipCredit);
      await leaveCredit(ctx, paper.snapshot._id, { reason, by: actor.email });
      return null;
    });
  },
});

const paperId = (paper: Paper) => 'document' in paper ? { documentId: paper.document._id } : { snapshotId: paper.snapshot._id };

const printedResult = v.null();
/** Call it before the print window opens. There is one original; the second person to ask for it prints a copy. */
export const printed = customerMutation({
  permission: 'money',
  args: { paper: paperRef, copy: v.union(v.literal('original'), v.literal('copy')), operationKey: v.string() },
  returns: printedResult,
  handler: async (ctx, args) => {
    const { actor, customer, paper } = await requirePaper(ctx, 'money', args.paper);
    return onceFor(ctx, { by: actor.email, action: 'printed', args }, async () => {
      if (args.copy === 'original' && await originalPrinted(ctx, paper)) refuse('already_printed', 'The original is already printed. Print a copy.');
      await ctx.db.insert('paperEvents', { ...paperId(paper), ...(customer ? { customerId: customer._id } : {}), event: { kind: 'printed', copy: args.copy }, by: actor.email, at: Date.now() });
      return null;
    });
  },
});

const sendLinkResult = v.object({ secret: v.string(), expiresAt: v.number() });
/**
 * A link that opens only this paper, and a record of who sent it where. Works only while GUEST_RECEIPT_LINKS_ENABLED
 * is on. One tap has one link: only its hash is kept, so the same tap again gives that link a new secret.
 */
export const sendLink = customerMutation({
  permission: 'money',
  args: { paper: paperRef, channel: sendChannel, to: v.optional(v.string()), operationKey: v.string() },
  returns: sendLinkResult,
  handler: async (ctx, args) => {
    const { actor, customer, paper, reader } = await requirePaper(ctx, 'money', args.paper);
    if (!receiptLinksEnabled()) refuse('links_off', 'Sending papers is switched off. Print it instead.');
    const now = Date.now(), secret = randomSecret(), secretHash = await receiptTokenHash(secret), expiresAt = now + TRIP_RECEIPT_DAYS * DAY_MS;
    await onceFor(ctx, { by: actor.email, action: 'sendLink', args }, async () => {
      const to = cleanSendTo(args.channel, args.to);
      if ('problem' in to) refuse('send_to', to.problem);
      requireStep((await paperState(ctx, paper, reader)).actions.send);
      const linkId = await insertReceiptLink(ctx, { ...paperId(paper), secretHash, createdAt: now, expiresAt });
      await ctx.db.insert('paperEvents', { ...paperId(paper), ...(customer ? { customerId: customer._id } : {}), event: { kind: 'sent', channel: args.channel, ...(to.to ? { to: to.to } : {}), linkId }, by: actor.email, at: now });
      return { linkId };
    }, async ({ linkId }) => {
      if (!await ctx.db.get(linkId)) refuse('link_stopped', 'This link was stopped. Send the paper again.');
      await ctx.db.patch(linkId, { secretHash, expiresAt });
    });
    return { secret, expiresAt };
  },
});

const stopLinkResult = v.null();
/** From now on the link opens nothing. That it was sent, and to whom, stays on record. */
export const stopLink = customerMutation({
  permission: 'money',
  args: { paper: paperRef, linkId: v.id('receiptLinks'), operationKey: v.string() },
  returns: stopLinkResult,
  handler: async (ctx, args) => {
    const { actor, customer, paper } = await requirePaper(ctx, 'money', args.paper), id = paperId(paper);
    return onceFor(ctx, { by: actor.email, action: 'stopLink', args }, async () => {
      const link = await ctx.db.get(args.linkId);
      if (!link || link.documentId !== id.documentId || link.snapshotId !== id.snapshotId) refuse('link_stopped', 'This link is already stopped.');
      await ctx.db.delete(link._id);
      await ctx.db.insert('paperEvents', { ...id, ...(customer ? { customerId: customer._id } : {}), event: { kind: 'stopped', linkId: link._id }, by: actor.email, at: Date.now() });
      return null;
    });
  },
});

const settingsResult = v.array(v.object({
  branchId: v.id('branches'), name: v.string(), seller: paperSeller, /** Why this branch can't make tax papers yet. */ problem: v.union(v.null(), v.string()),
  size: paperSize, language: paperLanguage, invoiceDays: v.number(), footer: v.string(), payNote: v.string(), revision: v.number(),
  /** The next numbers this year, to look at only: they follow from the papers. */
  next: v.array(v.object({ kind: taxDocumentKind, number: v.string() })), taxOn: v.boolean(),
  /** What is missing or waits for someone: a receipt copy, a credit note, a tax invoice whose payer changed. */
  attention: v.array(v.object({
    kind: gapKind, number: v.union(v.null(), v.string()), at: v.number(), /** For a person; otherwise it is tried again every night. */ waits: v.boolean(),
    /** The paper to open, for someone who may open every customer's. */ paper: v.union(v.null(), paperRef),
  })),
}));
const KINDS = ['invoice', 'taxInvoice', 'creditNote'] as const;
/** Settings, Receipts: one entry per branch. The company details themselves are the branch's own (branches.update). */
export const settings = customerQuery({
  permission: 'setup',
  args: {},
  returns: settingsResult,
  handler: async ctx => {
    // eslint-disable-next-line convex-queries/no-clock -- the year in the next tax paper's number, by the resort's calendar
    const opens = opensNobody(ctx.customerStaff), year = Number(resortTodayIso().slice(0, 4)), taxOn = taxPapersOn(), gaps = (await openGaps(ctx)).filter(gap => taxOn || gap.kind === 'copy');
    return Promise.all((await listBranchesForAccess(ctx, ctx.customerStaff)).filter(branch => branch.state !== 'archived').map(async (branch, index) => {
      const [set, next] = await Promise.all([branchPaper(ctx, branch._id), Promise.all(KINDS.map(async kind => {
        return { kind, number: paperNumber(kind, year, branch.issuer.branchCode, await shownNumber(ctx, branch.issuer, kind, year)) };
      }))]);
      return {
        branchId: branch._id, name: branch.name, seller: branch.issuer, problem: sellerProblem(branch.issuer), size: set.size, language: set.language, invoiceDays: set.invoiceDays,
        footer: set.footer, payNote: set.payNote, revision: set.revision, next, taxOn,
        // One that names no branch stands on the first.
        attention: gaps.filter(gap => gap.branchId ? gap.branchId === branch._id : !index).map(gap => ({ kind: gap.kind, number: gap.number ?? null, at: gap.at, waits: gap.state === 'person', paper: !opens ? null : gap.documentId ? { documentId: gap.documentId } : gap.snapshotId ? { snapshotId: gap.snapshotId } : null })),
      };
    }));
  },
});

const saveSettingsResult = v.object({ revision: v.number() });
/** How one branch prints from now on; papers already made keep their words. */
export const saveSettings = customerMutation({
  permission: 'setup',
  args: { branchId: v.id('branches'), expectedRevision: v.number(), size: paperSize, language: paperLanguage, invoiceDays: v.number(), footer: v.string(), payNote: v.string(), operationKey: v.string() },
  returns: saveSettingsResult,
  handler: async (ctx, args) => {
    const branch = await requireBranchAccess(ctx, ctx.customerStaff, args.branchId);
    return onceFor(ctx, { by: ctx.customerStaff.email, action: 'settings', args }, async () => {
      const row = await ctx.db.query('paperSettings').withIndex('by_branchId', q => q.eq('branchId', branch._id)).unique();
      if ((row?.revision ?? 0) !== args.expectedRevision) refuse('changed', 'Someone else changed these settings. Look at them again.');
      if (!Number.isInteger(args.invoiceDays) || args.invoiceDays < 0 || args.invoiceDays > INVOICE_DAYS_MAX) refuse('invoice_days', `Choose 0 to ${INVOICE_DAYS_MAX} days.`);
      const footer = args.footer.trim(), payNote = args.payNote.trim();
      if (footer.length > PAPER_NOTE_MAX || payNote.length > PAPER_NOTE_MAX) refuse('too_long', `Use at most ${PAPER_NOTE_MAX} characters.`);
      const next = { size: args.size, language: args.language, invoiceDays: args.invoiceDays, footer, payNote, revision: args.expectedRevision + 1, updatedAt: Date.now(), updatedBy: ctx.customerStaff.email };
      if (row) await ctx.db.patch(row._id, next);
      else await ctx.db.insert('paperSettings', { branchId: branch._id, ...next });
      return { revision: next.revision };
    });
  },
});
