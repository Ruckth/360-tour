import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { paperBuyer, paperLanguage, paperLine, paperSeller, paperSize, paperTender, paperTotals } from '../shared/paperValidators';

export { paperBuyer, paperLanguage, paperLine, paperSeller, paperSize, paperTender, paperTotals };

/**
 * Papers of the customer visit page: what a receipt said when it was paid, and the tax papers made from
 * it. All money is integer satang. A paper is drawn from these copies, never from live settings.
 * `customerId` is the customer as written then; read with customerIdSet (private/customerIds).
 */

export const taxDocumentKind = v.union(v.literal('invoice'), v.literal('taxInvoice'), v.literal('creditNote'));
export const taxDocumentStatus = v.union(v.literal('issued'), v.literal('replaced'), v.literal('cancelled'));
export const sendChannel = v.union(v.literal('email'), v.literal('sms'), v.literal('line'), v.literal('whatsapp'), v.literal('chat'), v.literal('copy'), v.literal('qr'));

/** What money event a snapshot or paper came from. */
const source = {
	orderId: v.optional(v.id('orders')), appointmentId: v.optional(v.id('appointments')), bookingId: v.optional(v.id('bookings')),
	customerId: v.optional(v.id('customers')),
};

/** What a tax paper is about: exactly one of the three. */
export const paperSource = v.union(v.object({ orderId: v.id('orders') }), v.object({ appointmentId: v.id('appointments') }), v.object({ bookingId: v.id('bookings') }));

/** How the bill of an invoice stands (shared/papers BillState). */
export const billState = v.union(v.literal('open'), v.literal('partPaid'), v.literal('paid'), v.literal('closed'));
const guestKind = v.union(v.literal('receipt'), v.literal('refund'), taxDocumentKind);
/** What a link to one paper says before the guest asks for more: never who it is made out to or what was bought. */
export const guestPaper = v.object({
  state: v.literal('paper'), kind: guestKind, number: v.union(v.null(), v.string()), at: v.number(), currency: v.string(), total: v.number(), from: v.string(),
  status: taxDocumentStatus, billState: v.union(v.null(), billState), left: v.union(v.null(), v.number()), dueDate: v.union(v.null(), v.string()), refunded: v.number(),
});
/**
 * The paper itself, after the tap. No staff emails, ids, customer record, who printed it, or why it was cancelled.
 * Voucher codes are masked when the copy is made (paperSnapshots).
 */
export const guestPaperContent = v.object({
  state: v.literal('content'), kind: guestKind, number: v.union(v.null(), v.string()), status: taxDocumentStatus, billState: v.union(v.null(), billState),
  at: v.number(), by: v.union(v.null(), v.string()), dueDate: v.union(v.null(), v.string()), currency: v.string(), language: paperLanguage, seller: paperSeller, buyer: v.union(v.null(), paperBuyer),
  lines: v.array(paperLine), totals: paperTotals, tenders: v.array(paperTender), paidAt: v.union(v.null(), v.number()), replacesNumber: v.union(v.null(), v.string()), receiptNumber: v.union(v.null(), v.string()),
  fromRecord: v.union(v.null(), v.number()),
  correction: v.union(v.null(), v.object({ number: v.string(), at: v.number(), before: paperTotals, after: paperTotals })), refunded: v.number(), left: v.union(v.null(), v.number()),
  reason: v.union(v.null(), v.string()), payNote: v.union(v.null(), v.string()), footer: v.union(v.null(), v.string()),
});

/** One bill as it was paid, worked out by the payment itself. */
const paidBill = v.object({
  customerId: v.optional(v.id('customers')), branchId: v.optional(v.id('branches')), buyer: v.optional(paperBuyer), lines: v.array(paperLine), tenders: v.array(paperTender),
  currency: v.string(), revision: v.number(), receiptNumber: v.string(), key: v.string(), at: v.number(), by: v.string(),
  /** What checkout works VAT out from, and the parts of it that visits and stays had already paid. */
  vatBase: v.number(), advances: v.array(v.object({ appointmentId: v.optional(v.id('appointments')), bookingId: v.optional(v.id('bookings')), base: v.number() })),
});
const fix = { reason: v.string(), by: v.string() }, wasPaid = v.object({ method: v.string(), at: v.number() });
/** One money event that needs its copy. It can be stored and done again later: everything else is read from the record. */
export const paperJob = v.union(
  v.object({ kind: v.literal('orderPayment'), orderId: v.id('orders'), paid: v.optional(paidBill) }),
  /** `rows` not set: read from what the return (`returnId`) recorded for each row. `refundId`: the record this event is, so it isn't counted twice. */
  v.object({
    kind: v.literal('orderRefund'), orderId: v.id('orders'), key: v.string(), refundId: v.optional(v.id('orderRefunds')), returnId: v.optional(v.id('orderReturns')), returned: v.boolean(),
    rows: v.optional(v.array(v.object({ key: v.string(), amount: v.number(), vatBase: v.optional(v.number()) }))), tenders: v.array(paperTender), at: v.number(), ...fix,
  }),
  v.object({ kind: v.literal('visitPayment'), paymentId: v.id('appointmentPayments') }), v.object({ kind: v.literal('visitRefund'), refundId: v.id('appointmentRefunds') }),
  v.object({ kind: v.literal('stayPayment'), paymentId: v.id('bookingPayments') }), v.object({ kind: v.literal('stayRefund'), refundId: v.id('bookingRefunds') }),
  /** `was`: how the payment stood before the correction, for one that has no copy yet. */
  v.object({
    kind: v.literal('orderCorrection'), orderId: v.id('orders'), ...fix,
    was: v.object({ customerId: v.optional(v.id('customers')), buyer: v.optional(paperBuyer), at: v.optional(v.number()), tenders: v.optional(v.array(paperTender)) }),
  }),
  v.object({ kind: v.literal('orderVoid'), orderId: v.id('orders'), ...fix }),
  v.object({ kind: v.literal('visitCorrection'), paymentId: v.id('appointmentPayments'), was: wasPaid, ...fix }),
  v.object({ kind: v.literal('stayCorrection'), paymentId: v.id('bookingPayments'), was: wasPaid, ...fix }),
);

export const gapKind = v.union(v.literal('copy'), v.literal('creditNote'), v.literal('payer'));
export const requestResult = v.union(
  v.null(), v.object({ documentId: v.id('taxDocuments'), documentNumber: v.string() }), v.object({ companyId: v.id('customerCompanies'), revision: v.number() }),
  v.object({ revision: v.number() }), v.object({ linkId: v.id('receiptLinks') }),
);

export const paperTables = {
	/** Written in the same transaction as the payment or refund, once per `sourceKey`; never changed. A payment older than these copies gets one from the record (`fromRecord`) before its first correction or refund. */
	receiptSnapshots: defineTable({
		/** `order:<id>:<settlement>`, `appointment:<id>:<payment>`, `booking:<payment>`, `refund:<event>` or `correction:<first copy>:<turn>`. Only ever compared as a whole: what belongs together is in `corrects` and `refundOf`. */
		sourceKey: v.string(),
		/** `void`: the payment was recorded by mistake; no money came. */
		kind: v.union(v.literal('payment'), v.literal('refund'), v.literal('void')),
		...source,
		branchId: v.id('branches'),
		seller: paperSeller, buyer: v.optional(paperBuyer), lines: v.array(paperLine), totals: paperTotals, tenders: v.array(paperTender),
		currency: v.string(), orderRevision: v.optional(v.number()),
		/** As printed: an order's number, or the text an appointment or stay uses. */
		receiptNumber: v.optional(v.string()),
		/** A refund's payment snapshot. */
		refundOf: v.optional(v.id('receiptSnapshots')),
		/** A correction: the first snapshot of this payment. The first one stays as it was. */
		corrects: v.optional(v.id('receiptSnapshots')),
		/** Which correction of that payment it is, from 1. */
		turn: v.optional(v.number()),
		/** Made from the record on that day, not by the payment itself. */
		fromRecord: v.optional(v.number()),
		/** Why money went back, or why the payment was corrected or voided. */
		reason: v.optional(v.string()),
		/** Who took or gave the money. */
		by: v.optional(v.string()),
		/** Their name as it was then. */
		byName: v.optional(v.string()),
		/** The words under the paper as they were set then. */
		footer: v.optional(v.string()),
		/** A refund: the paper it pays back, as it was, and what is paid back of each line after this refund. A copy made from the record: what had been paid back before it. */
		original: v.optional(v.object({ number: v.string(), at: v.number(), totals: paperTotals })),
		credited: v.optional(v.array(v.object({ key: v.string(), amount: v.number(), vatBase: v.number() }))),
		/** When the money moved; `createdAt` is when it was recorded. */
		at: v.number(), createdAt: v.number(),
	}).index('by_sourceKey', ['sourceKey'])
		.index('by_customerId_and_at', ['customerId', 'at'])
		.index('by_orderId', ['orderId']).index('by_appointmentId', ['appointmentId']).index('by_bookingId', ['bookingId'])
		.index('by_refundOf', ['refundOf']).index('by_corrects', ['corrects']),

	/** Invoices, tax invoices and credit notes. Content never changes; only `status` and what goes with it. */
	taxDocuments: defineTable({
		branchId: v.id('branches'), kind: taxDocumentKind,
		/** The company and branch code it is from (shared/papers issuerKey), resort year of issue, and the number within those and the kind. */
		issuer: v.string(), year: v.number(), number: v.number(), documentNumber: v.string(),
		status: taxDocumentStatus,
		customerId: v.optional(v.id('customers')), source: paperSource,
		/** The event it is for; the key of the first copy of the payment, or of the refund; an invoice has that of its bill. At most one live paper per kind. */
		sourceKey: v.string(), snapshotId: v.optional(v.id('receiptSnapshots')), sourceRevision: v.optional(v.number()),
		/** A credit note's tax invoice. */
		creditFor: v.optional(v.id('taxDocuments')),
		companyId: v.optional(v.id('customerCompanies')),
		seller: paperSeller, buyer: paperBuyer, lines: v.array(paperLine), totals: paperTotals, currency: v.string(), language: paperLanguage,
		dueDate: v.optional(v.string()), reason: v.optional(v.string()),
		/** When the money moved, where that is not the day of issue. */
		paidAt: v.optional(v.number()), tenders: v.optional(v.array(paperTender)),
		/** Credit note: the first paper, what it said before this credit note, and what is right. */
		correction: v.optional(v.object({ number: v.string(), at: v.number(), before: paperTotals, after: paperTotals })),
		/** An invoice: how to pay. */
		payNote: v.optional(v.string()), footer: v.optional(v.string()),
		/** Number of the receipt a tax invoice was made from, and of the paper it replaced. */
		receiptNumber: v.optional(v.string()), replacesNumber: v.optional(v.string()),
		replaces: v.optional(v.id('taxDocuments')), replacedBy: v.optional(v.id('taxDocuments')),
		issuedAt: v.number(), issuedBy: v.string(), issuedByName: v.optional(v.string()),
		cancelled: v.optional(v.object({ reason: v.string(), by: v.string(), at: v.number() })),
		revision: v.number(),
	}).index('by_issuer_and_kind_and_year_and_number', ['issuer', 'kind', 'year', 'number'])
		.index('by_customerId_and_issuedAt', ['customerId', 'issuedAt'])
		.index('by_sourceKey_and_kind_and_status', ['sourceKey', 'kind', 'status'])
		.index('by_source_orderId', ['source.orderId']).index('by_source_appointmentId', ['source.appointmentId']).index('by_source_bookingId', ['source.bookingId'])
		.index('by_creditFor_and_status', ['creditFor', 'status']),

	/** The last number given out, per company and branch code, kind and resort year of issue. Raised in the issuing mutation, so no number is skipped. */
	taxDocumentCounters: defineTable({ issuer: v.string(), kind: taxDocumentKind, year: v.number(), value: v.number() })
		.index('by_issuer_and_kind_and_year', ['issuer', 'kind', 'year']),

	/** Who printed or sent which paper, and where to. Append only. Exactly one of `documentId` and `snapshotId`. */
	paperEvents: defineTable({
		documentId: v.optional(v.id('taxDocuments')), snapshotId: v.optional(v.id('receiptSnapshots')), customerId: v.optional(v.id('customers')),
		event: v.union(
			v.object({ kind: v.literal('printed'), copy: v.union(v.literal('original'), v.literal('copy')) }),
			/** One link each; the link itself is gone once it is stopped or too old. */
			v.object({ kind: v.literal('sent'), channel: sendChannel, to: v.optional(v.string()), linkId: v.id('receiptLinks') }),
			v.object({ kind: v.literal('stopped'), linkId: v.id('receiptLinks') }),
		),
		by: v.string(), at: v.number(),
	}).index('by_documentId_and_at', ['documentId', 'at']).index('by_snapshotId_and_at', ['snapshotId', 'at'])
		.index('by_customerId_and_at', ['customerId', 'at']),

	/** What one tap asked for and what it got, so the same tap again gets the same answer and nothing else ever does. Kept for a month. */
	paperRequests: defineTable({
		operationKey: v.string(), /** Hash of person, action, subject and content. */ request: v.string(), result: requestResult,
	}).index('by_operationKey', ['operationKey']),

	/** A copy or credit note that is missing (`retry`: tried again every night), or something a person has to do (`person`): replace a tax invoice whose payer changed, or make the credit note someone cancelled. */
	paperGaps: defineTable({
		key: v.string(), kind: gapKind, state: v.union(v.literal('retry'), v.literal('person'), v.literal('done')),
		job: v.optional(paperJob), snapshotId: v.optional(v.id('receiptSnapshots')), documentId: v.optional(v.id('taxDocuments')), branchId: v.optional(v.id('branches')), number: v.optional(v.string()),
		/** A person said this refund stays without a credit note. */
		left: v.optional(v.object({ reason: v.string(), by: v.string(), at: v.number() })),
		/** Name of the last error; never its text, which can quote a bill. */
		error: v.optional(v.string()), tries: v.number(), at: v.number(), triedAt: v.number(),
	}).index('by_key', ['key']).index('by_state_and_triedAt', ['state', 'triedAt']),

	/** Companies a customer has papers made out to. Editing one never changes an issued paper. */
	customerCompanies: defineTable({
		customerId: v.id('customers'), name: v.string(), taxId: v.string(), branchCode: v.string(), address: v.string(), email: v.optional(v.string()),
		archivedAt: v.optional(v.number()), lastUsedAt: v.optional(v.number()),
		revision: v.number(), updatedAt: v.number(), updatedBy: v.string(),
	}).index('by_customerId_and_archivedAt', ['customerId', 'archivedAt']),

	/** How one branch prints its papers. The company itself is branches.issuer. */
	paperSettings: defineTable({
		branchId: v.id('branches'), size: paperSize, language: paperLanguage, invoiceDays: v.number(), footer: v.string(), payNote: v.string(),
		revision: v.number(), updatedAt: v.number(), updatedBy: v.string(),
	}).index('by_branchId', ['branchId']),
};
