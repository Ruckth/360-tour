import type { TableNames } from '../../../_generated/dataModel';

/**
 * What erasing a customer does, table by table. tests/unit/customer-erasure-fields.test.ts walks the schema
 * and fails for a text, file or free-form field that is neither named here nor on its reviewed list of
 * fields that are kept: a new field cannot be added without somebody deciding.
 *
 * Whose a row is (whose.ts): its `link` says so. A row whose link is empty, or that has none of its own,
 * goes by the row it hangs on (`parents`, the first that knows), then by a `second` id; with a link of its
 * own both count only while the row carries nobody else's name or contact. Nothing else makes a row the
 * person's. On their rows the listed fields change. On every other row the same fields are only searched
 * for their words (find.ts), and change when the owner ticks the row.
 */
export type Contact = { name?: string; phone?: string[]; email?: string[]; /** Says by itself whose the contact is. */ id?: string };
export type ErasureRule = {
  link?: string;
  parents?: [path: string, table: TableNames][];
  second?: string[];
  /** Who a row is about, as typed. On the person's rows it goes, unless it is somebody else's. */
  contacts?: Contact[];
  /** The contacts are of whoever writes there, never typed for another person: on the person's rows they always go. */
  channel?: true;
  /** The whole row goes. */
  drop?: true;
  /** These say "Erased customer". */
  name?: string[];
  /** These are removed, or emptied where the row needs them. */
  erase?: string[];
  /** Text that stays without their words. */
  text?: string[];
  /** Who did something. Only their own address is taken out: a name there is also a word or part of a colleague's address. */
  by?: string[];
  /** Typed by staff on a custom item of a bill, so without their words; on any other line it names what the resort sells (paths.ts `isCustom`). */
  custom?: string[];
  /** Copies of a typed request: replaced, so the same request sent again is refused and never carried out twice. */
  spent?: string[];
  /** Changed by their own code in apply.ts; named here for the schema test and for searching. */
  handled?: string[];
  /** What a guest said (`text`), and who (`by`): theirs also on a row that is somebody else's by now. */
  agreed?: { by: string; text: string };
};

const guest: Contact = { name: 'guestName', phone: ['guestPhone', 'guestPhoneDigits', 'guestPhoneLast4'], email: ['guestEmail', 'guestEmailNormalized'] };
const byCustomer = { link: 'customerId' };
const byAppointment: ErasureRule = { parents: [['appointmentId', 'appointments']] };
const byBooking: ErasureRule = { parents: [['bookingId', 'bookings']] };
const byOrder: ErasureRule = { parents: [['orderId', 'orders']] };
const byChat: ErasureRule = { parents: [['sessionId', 'conversations']] };
/** A friend's copy of this person's invitation. */
const invite = (at: string) => [`${at}.firstName`, `${at}.code`];
const invites = [...invite('promotion.invite'), ...invite('affiliateSnapshot.invite')];

/** Chat routing and words, on a conversation's last delivery and on each channel event alike. */
const EVENT_WORDS = [
  'messageText', 'postbackData', 'recipient', 'recipientPhone', 'profileName', 'replyToken', 'claimToken', 'responseText', 'responseCardJson',
  'toolResults[].resultJson', 'staffDraft.text', 'draft.json', 'lineUserId', 'facebookUserId', 'instagramUserId', 'whatsappUserId', 'previousRecipient',
  'attachments[].url', 'attachments[].mediaId', 'attachments[].title', 'serviceAttendee.email', 'error',
];
const QUOTE_WORDS = ['intakeAnswers'];

/**
 * In the order the job runs them. History and links go first (nothing opens any more, and history
 * still finds its rows), then stored files and care records, then the rows that stay, the profiles last.
 * `recordChanges`, `occupantRegistrations`, `customerTagLinks`, `customerFiles`, `customerFileTickets`,
 * `referralInviters`, `conversations` and `customers` have steps of their own in whose.ts and apply.ts.
 */
export const ERASURE_RULES = {
  recordChanges: { erase: ['before', 'after', 'reason', 'appointmentAudit.reason', 'appointmentAudit.changes[].from', 'appointmentAudit.changes[].to'] },

  receiptLinks: { parents: [['orderId', 'orders'], ['documentId', 'taxDocuments'], ['snapshotId', 'receiptSnapshots']], drop: true },
  resultLinks: { ...byCustomer, drop: true },
  guestPayGrants: { ...byOrder, drop: true },
  chatBrowserHandoffs: { ...byChat, drop: true },
  // Copies of emails: before the trip links, which some of them hang on.
  tripRecoveryDeliveries: { ...byBooking, erase: ['recipient', 'envelope.to', 'envelope.subject', 'envelope.html', 'envelope.text', 'issue'] },
  guestEmailDeliveries: { parents: [['sourceId', 'bookings'], ['sourceId', 'appointments']], erase: ['recipient', 'envelope.to', 'envelope.subject', 'envelope.html', 'envelope.text', 'issue'] },
  // Before the messages they hang on.
  whatsappSends: { parents: [['jobId', 'notificationJobs']], drop: true },
  staffSends: { parents: [['jobId', 'notificationJobs']], drop: true },
  // Staff's own chats, never a customer's. A guest's (part 7) hangs on their booking and goes with them.
  lineLinks: { parents: [['ownerId', 'bookings']], drop: true },
  lineLinkCodes: { parents: [['ownerId', 'bookings']], drop: true },
  // Who it was for can be a phone or an email; what went out and when stays.
  notificationJobs: { parents: [['subjectId', 'bookings'], ['subjectId', 'appointments'], ['subjectId', 'conversations']], erase: ['person', 'tripLink', 'covers[].who', 'told[].who'] },
  tripLinkGrants: { ...byBooking, drop: true },

  customerFiles: { ...byCustomer, drop: true },
  customerFileTickets: { ...byCustomer, erase: ['purpose.name'] },
  healthGoals: { ...byCustomer, drop: true },
  healthReviews: { ...byCustomer, drop: true },
  healthResults: { ...byCustomer, drop: true },
  healthConsents: { ...byCustomer, drop: true },
  visitFormAnswers: { ...byCustomer, drop: true },
  customerWarnings: { ...byCustomer, drop: true },
  bodyMaps: { ...byCustomer, drop: true },
  careNotes: { ...byCustomer, drop: true },
  visitCareEdits: { ...byCustomer, drop: true },
  careReads: { ...byCustomer, drop: true },
  visits: { ...byCustomer, parents: [['appointmentId', 'appointments'], ['bookingId', 'bookings']], drop: true },
  // Nobody waits for a guest who is erased. One that was typed and not linked is on the owner's list, and a tick takes it off whole.
  spaWaiting: { ...byCustomer, ...byBooking, drop: true },
  // One of an appointment that isn't over keeps its questions, and so does one they left with their answers on it (apply.ts).
  appointmentIntakeAnswers: { ...byAppointment, drop: true },
  // What is left says only when answers were set aside, which the next customer's still count from.
  setAsideIntakeAnswers: { ...byCustomer, erase: ['answered'], handled: ['customerId'] },
  occupantRegistrations: { drop: true },

  // Issued papers, their copies and the copies still being made keep what they say.
  paperEvents: { ...byCustomer, parents: [['documentId', 'taxDocuments']], erase: ['event.to'] },
  paperRequests: { parents: [['result.documentId', 'taxDocuments'], ['result.companyId', 'customerCompanies'], ['result.linkId', 'receiptLinks']], erase: ['request'] },
  customerCompanies: { ...byCustomer, drop: true },

  customerTagLinks: { ...byCustomer, drop: true },
  customerMetrics: { ...byCustomer, drop: true },
  customerChase: { ...byCustomer, drop: true },
  followUps: { ...byCustomer, drop: true },
  customerConsents: { by: ['by', 'byName'], ...byCustomer },
  smsConsents: { ...byCustomer, drop: true },
  leads: { drop: true },
  guestContactChanges: { ...byCustomer, drop: true },
  guestStayPreferences: { ...byCustomer, drop: true },
  guestDataRequests: { ...byCustomer, erase: ['tokenIdentifier'] },
  guestAccounts: { ...byCustomer, drop: true },
  referralLedger: { ...byCustomer, erase: ['note'] },
  referralInviters: { ...byCustomer, erase: ['statusReason'], handled: ['code'] },
  affiliateCredits: { text: ['reason'], link: 'inviterCustomerId', second: ['payee.customerId'], parents: [['bookingId', 'bookings'], ['orderId', 'orders']], erase: ['deviceKey', 'snapshot.deviceKey'], handled: invite('snapshot.invite') },

  messages: { ...byChat, erase: ['content', 'payCard'] },
  adminReplyAttempts: { ...byChat, erase: ['content', 'error'] },
  channelEvents: {
    parents: [['sessionId', 'conversations']], second: ['serviceAttendee.customerId'], contacts: [{ name: 'profileName', phone: ['recipientPhone'] }], channel: true, erase: EVENT_WORDS,
  },
  providerMessages: { ...byChat, erase: ['errorTitle'] },
  staffChannelRefs: { ...byChat, drop: true },
  staffChannelInbound: { ...byChat, erase: ['error'] },
  howToMissing: { text: ['topic'] },
  chatUnknownQuestions: { text: ['detectedTopic'], ...byChat, erase: ['userQuestion', 'normalizedQuestion', 'userId', 'pageUrl'] },
  conversations: {
    ...byCustomer, second: ['lastDeliveryStatus.serviceAttendee.customerId'], channel: true, handled: ['visitorId'], by: ['serviceWhatsapp.by'],
    contacts: [{ name: 'visitorName', phone: ['visitorPhone', 'visitorPhoneDigits', 'visitorPhoneLast4', 'smsConsent.phoneE164'], email: ['visitorEmail', 'emailFollowUpConsent.email'] }],
    name: ['pendingBookingQuote.guestName', 'pendingServiceQuote.guestName', 'pendingServiceQuotes.items[].guestName', 'confirmedServiceContact.guestName'],
    erase: [
      ...EVENT_WORDS.map(path => `lastDeliveryStatus.${path}`), 'lastMessagePreview.content', 'lastMessagePreview.payCard', 'emailThread.subject', 'emailThread.replyToken', 'channelRecipientId',
      'visitorUsername', 'visitorContactHandle', 'adminSearchText', 'visitorPhoneDigits', 'visitorPhoneLast4', 'staffTask', 'userAgent', 'referrer', 'inboxSendError',
      'pendingBookingQuote.guestPhone', 'confirmedServiceContact.guestPhone',
      ...['pendingServiceQuote', 'pendingServiceQuotes.items[]'].flatMap(at => ['guestPhone', ...QUOTE_WORDS].map(path => `${at}.${path}`)),
    ],
  },

  staffAssistantThreads: { text: ['title'] },
  staffAssistantMessages: { text: ['text', 'choices[]'] },
  staffAssistantWords: { text: ['text'] },
  staffTaskChanges: { text: ['input.args', 'input.undo.reason', 'input.undo.targets[].before', 'card.typedValue', 'card.rows[].value.text', 'card.rows[].before.text', 'refusal', 'cancelReason', 'outcome.reason', 'result.rows[].value.text', 'result.rows[].before.text', 'progress.rows[].value.text', 'progress.rows[].before.text', 'undo.reason', 'undo.targets[].before'] },
  staffDays: { text: ['note', 'breaks[].label'] },
  cashCounts: { text: ['note'] },
  staffTimeOff: { text: ['label'] },
  businessFacts: { text: ['title', 'body', 'searchText'] },
  commerceAdjustments: { parents: [['targetId', 'sessionGrants'], ['targetId', 'vouchers'], ['targetId', 'orders']], spent: ['fingerprint'], text: ['before', 'after', 'reasonText'], erase: ['consent.evidence'], agreed: { by: 'consent.customerId', text: 'consent.evidence' } },
  paymentAttempts: { ...byOrder, spent: ['fingerprint'], text: ['refusal.message', 'legs[].reference', 'resolution.giveBackLegs[].reference'] },
  bookingCreateAttempts: { ...byBooking, spent: ['fingerprint'], by: ['actor'] },
  stayGatewayEvents: { text: ['note'] },
  stripeCaptureReviews: { text: ['reason', 'resolution'] },
  serviceStripeCaptureReviews: { text: ['reason', 'resolution'] },
  occupantRegistrationEvents: { ...byBooking, by: ['actor'] },
  dateBlocks: { text: ['reason'] },
  icalStays: { text: ['title', 'guestName', 'link', 'uid'] },
  icalSources: { text: ['skipped[].title'] },

  branches: { text: ['stateReason'] },
  tills: { text: ['paymentRollout.retired.reason'] },
  commerceSettings: { text: ['stockCosting.changes[].reason'] },
  rosterBatches: { text: ['label'] },
  rosterBatchItems: { text: ['previous.note'] },
  appointmentSaves: { text: ['rows[].bill.rows[].priceOverride.note', 'timeOff[].was.label', 'timeOff[].now.label'] },
  appointmentFeeAttempts: { ...byOrder, spent: ['fingerprint'] },
  retailCartAdds: { ...byOrder, spent: ['fingerprint'] },
  serviceCostSchedules: { text: ['reason'] },
  serviceFinanceMonths: { text: ['reason'] },
  marketingAffiliates: { text: ['notes'] },
  affiliateCreditChanges: { text: ['reason'] },
  marketingCampaigns: { text: ['notes'] },
  marketingSpend: { text: ['note'] },
  affiliateProgramVersions: { text: ['reason'] },
  payProgrammeVersions: { text: ['reason'] },
  staffPayPlans: { text: ['reason'] },
  payChangeRequests: { text: ['decision.reason'] },
  commissionSourceRules: { text: ['reason'] },
  // What the owner typed on a bonus or deduction. Only the words change, never the amount.
  payLines: { text: ['label', 'reason'] },
  suppliers: { text: ['note'] },
  purchaseRequests: { text: ['note', 'lastReason'] },
  purchaseOrders: { text: ['note', 'supplierReference', 'closedReason'] },
  purchaseOrderRevisions: { text: ['note', 'reason'] },
  supplierReceipts: { text: ['note', 'reason', 'duplicateReason'] },
  supplierReceiptLines: { text: ['rejectReason'] },
  supplierReceiptAdjustments: { text: ['reason'] },
  purchaseHolds: { text: ['reason', 'resolution', 'handoff.note'] },
  purchaseEvents: { text: ['reason', 'changes[].before', 'changes[].after'] },
  purchaseOperations: { text: ['fingerprint'] },
  stockLotCorrections: { text: ['reason'] },
  stockTransfers: { text: ['note', 'shortageReason', 'creationFingerprint'] },
  stockTransferEvents: { text: ['reason', 'fingerprint'] },
  stockOperations: { text: ['reason'] },
  stockOperationKeys: { text: ['fingerprint'] },
  stockProblemReports: { text: ['reason', 'resolution'] },
  stockCountSessions: { text: ['cancelReason'] },
  stockCountLines: { text: ['note'] },
  stockCountEntries: { text: ['fingerprint'] },
  stockValuationLayers: { text: ['reason'] },
  stockMovements: { text: ['reason', 'fingerprint'] },

  staffApprovalRequests: { ...byOrder, second: ['payload.customer.customerId'], erase: ['reason', 'resolutionReason', 'payload.reason', 'payload.note', 'payload.name', 'payload.consent'] },
  sessionUses: { text: ['changes.before', 'changes.after'], link: 'beneficiaryId', parents: [['grantId', 'sessionGrants']], erase: ['guestFact.args.name', 'guestFact.args.room', 'reasonText'] },
  // Their own vouchers. A name staff wrote on a voucher nobody is linked to is its receiver's: it is only searched.
  vouchers: { ...byCustomer, erase: ['name'] },
  voucherEntries: { text: ['changes.before', 'changes.after'], parents: [['voucherId', 'vouchers']], erase: ['guestFact.args.name', 'guestFact.args.room', 'reasonText'] },
  orderAudit: { ...byCustomer, ...byOrder, erase: ['note'] },
  orderCorrections: {
    ...byOrder, erase: ['reason'],
    contacts: [['customerBefore', 'customerIdBefore'], ['customerAfter', 'customerIdAfter']].map(([at, id]) => ({ name: `${at}.name`, phone: [`${at}.phone`], email: [`${at}.email`], id })),
  },
  orderReturns: { ...byOrder, spent: ['fingerprint'], text: ['claims[].reference'], erase: ['reason', 'consent'], agreed: { by: 'consentFrom[]', text: 'consent' } },
  returnPayouts: { parents: [['orderId', 'orders'], ['returnId', 'orderReturns']], text: ['reference'] },
  orderRefunds: { ...byOrder, erase: ['reason'] },
  orderLineLinks: { ...byOrder, erase: ['reason', 'unlinkReason'] },
  onlineRefunds: { ...byOrder, erase: ['reason', 'resolution.note'] },
  onlinePaymentAttempts: { ...byOrder, erase: ['providerRequest.input.payerEmail'] },
  orderLines: { custom: ['name', 'saleSnapshot.label'], link: 'coverage.attendeeId', parents: [['orderId', 'orders']], erase: ['staffNote', 'flight', 'rangeCancellation.reason', 'fee.reason', 'priceOverride.note', 'retailRange.finalReason', 'voucherSale.name'] },
  appointmentPayments: { ...byAppointment, erase: ['cancelReason'] },
  appointmentPaymentCorrections: { ...byAppointment, spent: ['requestFingerprint'], erase: ['reason'] },
  appointmentRefunds: { ...byAppointment, erase: ['reason'] },
  bookingPayments: { ...byBooking, erase: ['note', 'cancelReason', 'rangeRefund.reason'] },
  stayRefundRequests: { parents: [['paymentId', 'bookingPayments']] },
  bookingRefunds: { ...byBooking, spent: ['requestFingerprint'], erase: ['reason'] },
  guestTransferChecks: { parents: [['bookingId', 'bookings'], ['orderId', 'orders']], text: ['credit.reference'], erase: ['credit.note', 'phoneHash'] },
  guestTransferCredits: { text: ['reference'], parents: [['bookingId', 'bookings'], ['checkId', 'guestTransferChecks']], erase: ['note', 'resolution.note'] },
  bookingConfirmationDeliveries: {
    ...byBooking, contacts: [{ name: 'details.guestName', phone: ['guestPhone'], email: ['details.guestEmail'] }], erase: ['envelope.to', 'envelope.subject', 'envelope.html', 'issue'],
  },

  appointments: {
    by: ['createdBy', 'cancelledBy', 'statusStep.actor', 'whatsappUpdates.by', 'whatsappRefused.by'], link: 'attendeeId', second: ['reportCustomerId'], parents: [['bookingId', 'bookings']], contacts: [guest], text: ['statusStep.bill.rows[].priceOverride.note'],
    erase: ['notes', 'cancellationReason', 'checkoutRequest.guestEmail', 'rangeFinal.condition', 'guestTimeZone'],
  },
  bookings: { by: ['createdBy', 'cancelledBy', 'cancellationException.by', 'stayStatusTransition.actor', 'stayStatusTransition.prior.actor', 'whatsappUpdates.by', 'whatsappRefused.by'],
    ...byCustomer, contacts: [guest],
    erase: ['adminNotes', 'cancelReason', 'cancellationException.reason', 'priceOverride.reason', 'checkoutRequest.guestEmail', 'stayStatusTransition.reason', 'stayStatusTransition.prior.reason', 'rangeFinal.condition', 'affiliateSnapshot.deviceKey', 'guestTimeZone', 'siteStay.link', 'siteStay.uid'],
    // An agent is somebody else, unless it is the guest's own name.
    text: ['agentName'],
    handled: invites,
  },
  orders: { by: ['createdBy'],
    ...byCustomer, parents: [['bookingId', 'bookings'], ['appointmentId', 'appointments']],
    // A corrected payer leaves the first one's name in the snapshot.
    contacts: ['customerSnapshot', 'amendedCustomer'].map(at => ({ name: `${at}.name`, phone: [`${at}.phone`], email: [`${at}.email`] })),
    erase: ['voidReason', 'discardReason', 'label', 'affiliateSnapshot.deviceKey'],
    handled: invites,
  },

  customerMergeJobs: {
    link: 'destinationId',
    contacts: ['source', 'destination'].map(at => ({ name: `before.${at}.name`, phone: [`before.${at}.phone`], email: [`before.${at}.email`], id: `${at}Id` })),
    erase: ['reason', 'before.source.notes', 'before.destination.notes'],
  },
  customers: {
    name: ['name'],
    erase: ['phone', 'phoneDigits', 'phoneLast4', 'email', 'emailNormalized', 'notes', 'birthday', 'anniversary', 'mergeReason'],
  },
} satisfies Partial<Record<TableNames, ErasureRule>>;

type ErasureTable = keyof typeof ERASURE_RULES;

/** Rows other tables hang on that erasing itself leaves alone. */
export const PARENT_ONLY: Partial<Record<TableNames, ErasureRule>> = {
  receiptSnapshots: { ...byCustomer, ...byOrder },
  taxDocuments: byCustomer,
  sessionGrants: { link: 'ownerId' },
  stayingGuests: byBooking,
};

/** The person's former contacts are read off these. */
export const COLLECT_TABLES = ['guestAccounts', 'bookings', 'appointments', 'orders', 'conversations', 'referralInviters'] as const satisfies readonly ErasureTable[];

const TABLES = Object.keys(ERASURE_RULES);
type ErasurePhase = 'look' | 'erase';
/** `look` changes nothing but its own list. `erase` begins with what was ticked; every table goes twice, for what arrived meanwhile. */
export const ERASURE_STAGES: Record<ErasurePhase, string[]> = {
  look: ['profile', ...COLLECT_TABLES.map(table => `collect:${table}`), 'own', ...TABLES.map(table => `find:${table}`), 'recheck'],
  erase: ['ticks', 'own', ...TABLES, ...TABLES.map(table => `again:${table}`), 'recheck'],
};
