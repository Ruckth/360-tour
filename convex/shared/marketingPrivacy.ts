import type { MarketingRole } from './marketingAccess';

/** Marketing read access alone does not include guest identity or partner contact details. */
/** `personal` false: this person's own staff list opens only today's customers (marketingLimits). */
export function canReadMarketingPersonalData(access: { role: MarketingRole | 'admin' | null; personal?: boolean }) {
  return access.personal !== false && (access.role === 'admin' || access.role === 'manager' || access.role === 'finance');
}

export function withoutPartnerPersonalData<T extends { contactEmail?: string; contactPhone?: string; lineId?: string; notes?: string; updatedByEmail?: string }>(row: T): T {
  const result = { ...row };
  delete result.contactEmail;
  delete result.contactPhone;
  delete result.lineId;
  delete result.notes;
  if (result.updatedByEmail !== undefined) result.updatedByEmail = 'Staff';
  return result;
}

/** Decision reasons are unrestricted finance text, so they may contain personal details. */
export function withMarketingReasonPrivacy<T extends { reason?: string }>(row: T, fullDetail: boolean): Omit<T, 'reason'> & { reason?: string | null; reasonHidden?: boolean } {
  return fullDetail ? row : { ...row, reason: null, reasonHidden: row.reason !== undefined, ...('actor' in row ? { actor: 'Staff' } : {}) };
}

// Campaign/affiliate notes and spend notes are free text too. Coupon and link snapshots
// currently contain only business fields; apply the same boundary to nested history values.
const personalHistoryFields = new Set([
  'contactEmail', 'contactPhone', 'lineId', 'email', 'phone', 'guestName', 'guestEmail', 'guestPhone',
  'customerName', 'customerSnapshot', 'confirmationCode', 'visitorKey', 'visitorId',
  'createdByEmail', 'updatedByEmail', 'note', 'notes', 'terms', 'reason',
  // A partner's bank account holder name (payout history keeps the masked method with it).
  'accountName',
  // The bank transfer reference finance types on a paid statement (free text).
  'transferRef'
]);
export function redactMarketingHistoryValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactMarketingHistoryValue);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !personalHistoryFields.has(key))
    .map(([key, child]) => [key, redactMarketingHistoryValue(child)]));
}
