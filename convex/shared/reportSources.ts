import type { Doc, Id, TableNames } from '../_generated/dataModel';

/**
 * What the stored report rows are made from (`reportSales`, `commissionGaps`; marketing/private/reportRows).
 * A source is one bill, stay or visit. Every row made from it is made again whenever one of these fields
 * changes; auth/private/reportSources watches for that in every mutation.
 */
export type ReportSource = Id<'orders'> | Id<'bookings'> | Id<'appointments'>;

type Watched<T extends TableNames> = {
  /** Every field the rows are made from, `recordedAt` for the order they come in. The code that makes them can read no other (`ReportDoc`). */
  fields: readonly (keyof Doc<T> & string)[];
  /** The fields that name the row's sources; none when the row is a source itself. */
  owners: readonly (keyof Doc<T> & string)[];
};

export const REPORT_TABLES = {
  orders: {
    owners: [],
    fields: ['status', 'voidUnreceived', 'currency', 'paidAt', 'paymentEffectiveAt', 'orderNumber', 'receiptNumber', 'bookingId',
      'customerSnapshot', 'amendedCustomer', 'amendedTenders', 'returnedTotal', 'vatVersion', 'promotion'],
  },
  orderLines: {
    owners: ['orderId'],
    fields: ['orderId', 'kind', 'name', 'unitPrice', 'qty', 'discount', 'priceOverride', 'deposit', 'couponDiscount', 'memberDiscount',
      'saleSnapshot', 'retailRange', 'membershipPlanId', 'appointmentId', 'staffId', 'sellerId'],
  },
  orderPayments: { owners: ['orderId'], fields: ['orderId', 'method', 'amount'] },
  orderRefunds: { owners: ['orderId'], fields: ['orderId', 'lineId', 'method', 'amount', 'businessDate', 'returnId'] },
  returnPayouts: { owners: ['orderId'], fields: ['orderId', 'method', 'amount', 'businessDate'] },
  // The visit too: covered by a bill, it needs no payment rows of its own.
  orderLineLinks: { owners: ['orderId', 'appointmentId'], fields: ['orderId', 'lineId', 'appointmentId', 'status'] },
  // Its key names a bill's line or a visit.
  commissionSourceRules: { owners: ['sourceKey'], fields: ['sourceKey', 'shares'] },
  bookings: {
    owners: [],
    fields: ['propertyId', 'guestName', 'confirmationCode', 'source', 'chatSessionId', 'currency', 'createdAt', 'paidAt', 'amountPaid',
      'rangeOffer', 'rangeFinal', 'promotion', 'priceOverride', 'marketingAttribution', 'heardFrom'],
  },
  bookingPayments: { owners: ['bookingId', 'orderId'], fields: ['bookingId', 'orderId', 'method', 'amount', 'effectiveAt', 'recordedAt', 'status', 'origin'] },
  bookingRefunds: { owners: ['bookingId'], fields: ['bookingId', 'method', 'amount', 'effectiveAt', 'recordedAt'] },
  appointments: {
    owners: [],
    fields: ['guestName', 'serviceNameSnapshot', 'bookingId', 'currency', 'paidAt', 'amountPaid', 'rangeOffer', 'rangeFinal'],
  },
  appointmentPayments: { owners: ['appointmentId'], fields: ['appointmentId', 'method', 'amount', 'effectiveAt', 'recordedAt', 'status'] },
  appointmentRefunds: { owners: ['appointmentId', 'orderId'], fields: ['appointmentId', 'orderId', 'method', 'amount', 'effectiveAt', 'recordedAt', 'status', 'returnId'] },
} as const satisfies { [T in TableNames]?: Watched<T> };

export type ReportTable = keyof typeof REPORT_TABLES;
export const REPORT_TABLE_NAMES = Object.keys(REPORT_TABLES) as ReportTable[];

/** A row as the stored rows may read it. Reading a field that is not watched does not compile. */
export type ReportDoc<T extends ReportTable> = Pick<Doc<T>, Extract<(typeof REPORT_TABLES)[T]['fields'][number], keyof Doc<T>> | '_id'>;

/** The bills, stays and visits a row belongs to. A line's own commission rule names the line; the bill is on that. */
export function sourcesOf(table: ReportTable, row: Record<string, unknown>): { sources: ReportSource[]; line?: Id<'orderLines'> } {
  const owners = REPORT_TABLES[table].owners.map(field => row[field]).filter(owner => typeof owner === 'string');
  if (table !== 'commissionSourceRules') return { sources: owners as ReportSource[] };
  // A visit's own rule ('appointment:<id>') changes no stored row.
  const line = owners[0]?.startsWith('line:') ? owners[0].slice('line:'.length) as Id<'orderLines'> : undefined;
  return { sources: [], ...(line ? { line } : {}) };
}

/**
 * Raised when the rows are made by another rule than before: every stored row is then made again, and the
 * reports wait for it. Never let rows of two rules stand beside each other.
 */
export const REPORT_RULES = 1;
