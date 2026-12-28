import { STOCK_MODE_REASON_MAX } from "convex/shared/commerce/stock";
import { lastUsableAt } from "convex/shared/commerce/validity";
import type { CommerceCopy, CommerceRefusal, CommerceRefusalCode, ExternalMethod, GuestFact } from "./types";

/*
 * Commerce refusals and guest facts in the page's language. Every commerce command refuses with
 * ConvexError({ code, ...args }) and writes nothing.
 */

/** Every refusal code and its message under Commerce.refusals. */
export const COMMERCE_REFUSAL_MESSAGES = {
  STALE_REVISION: "staleRevision",
  SALE_SWITCH_OFF: "saleSwitchOff",
  SALE_SWITCH_MANAGERS_ONLY: "saleSwitchManagersOnly",
  NEEDS_MANAGER: "needsManager",
  OWNER_ONLY: "ownerOnly",
  CONSENT_REQUIRED: "consentRequired",
  REASON_REQUIRED: "reasonRequired",
  VOUCHER_NOT_FOUND: "voucherNotFound",
  VOUCHER_EXPIRED: "voucherExpired",
  VOUCHER_PAUSED: "voucherPaused",
  VOUCHER_DISABLED: "voucherDisabled",
  VOUCHER_USED_UP: "voucherUsedUp",
  VOUCHER_WRONG_BRANCH: "voucherWrongBranch",
  VOUCHER_NOT_ALLOWED: "voucherNotAllowed",
  VOUCHER_LIMIT: "voucherLimit",
  VOUCHER_REPLACED: "voucherReplaced",
  VOUCHER_TRIES: "voucherTries",
  PAYMENT_ROWS_LIMIT: "paymentRowsLimit",
  STOCK_CONFIRM_NEEDED: "stockConfirmNeeded",
  STOCK_SHORT: "stockShort",
  STOCK_MODE_LOCKED: "stockModeLocked",
  STOCK_BEING_COUNTED: "stockBeingCounted",
  REASON_TOO_LONG: "reasonTooLong",
  OTHER_BRANCH_STOCK: "otherBranchStock",
  OVER_CAP: "overCap",
  ITEM_ARCHIVED: "itemArchived",
  SESSION_UNAVAILABLE: "sessionUnavailable",
  SESSION_EXPIRED: "sessionExpired",
  SESSION_PAUSED: "sessionPaused",
  NO_SESSIONS_LEFT: "noSessionsLeft",
  ATTENDEE_MISMATCH: "attendeeMismatch",
  SESSION_WRONG_BRANCH: "sessionWrongBranch",
  SESSION_CONFIRM_GUEST: "sessionConfirmGuest",
  PACKAGE_NEEDS_GUEST: "packageNeedsGuest",
  PACKAGE_NOT_ALLOWED: "packageNotAllowed",
  PACKAGE_CHOICE: "packageChoice",
  PACKAGE_DISCOUNT: "packageDiscount",
  PAYMENT_IN_PROGRESS: "paymentInProgress",
  PAYMENT_HANDED_OVER: "paymentHandedOver",
  CHECK_PREVIOUS_PAYMENT: "checkPreviousPayment",
  TILL_NEEDS_RELOAD: "tillNeedsReload",
  PRICE_CHANGED: "priceChanged",
  RETURN_IN_PROGRESS: "returnInProgress",
  RETURN_HANDED_OVER: "returnHandedOver",
  RETURN_TOO_LARGE: "returnTooLarge",
  ROOM_CHARGES_OFF: "roomChargesOff",
  STAY_NOT_CHECKED_IN: "stayNotCheckedIn",
  ITEM_WITH_GUEST: "itemWithGuest",
  KEY_CONFLICT: "keyConflict",
  RECEIPT_TOO_OLD: "receiptTooOld",
} as const satisfies Record<CommerceRefusalCode, string>;

/** Stock mode's own server codes (sale checks and the mode setting), in the client's terms. */
const STOCK_CODES: Record<string, (data: Record<string, unknown>) => CommerceRefusal> = {
  stock_short: ({ sellable, shortages }) => ({
    code: "STOCK_SHORT",
    ...(typeof sellable === "number" ? { sellable } : {}),
    ...(Array.isArray(shortages) ? { shortages: shortages as Extract<CommerceRefusal, { code: "STOCK_SHORT" }>["shortages"] } : {}),
  }),
  stock_mode_locked: ({ branchName }) => ({ code: "STOCK_MODE_LOCKED", ...(typeof branchName === "string" ? { branchName } : {}) }),
  // Line edits and payment both send the copy arguments as `args`.
  stock_being_counted: ({ args }) => {
    const { label, scope, lead, otherLead } = (args ?? {}) as Partial<Record<string, string>>;
    return { code: "STOCK_BEING_COUNTED", ...countingValues(label ?? "", scope ?? "", [lead, otherLead].filter((name): name is string => Boolean(name))) };
  },
  reason_required: () => ({ code: "REASON_REQUIRED" }),
  reason_too_long: () => ({ code: "REASON_TOO_LONG", max: STOCK_MODE_REASON_MAX }),
};
/** Pause sales' words (Commerce.refusals.stockBeingCounted): the item, where the count is and up to two leads to ask. */
export function countingValues(label: string, scope: string, leads: readonly string[]) {
  return { label, scope, leads: Math.min(leads.length, 2), lead: leads[0] ?? "", otherLead: leads[1] ?? "" };
}

/** A server error's data as a commerce refusal, or null when it isn't one. */
export function refusalFromData(data: unknown): CommerceRefusal | null {
  if (!data || typeof data !== "object") return null;
  const code = (data as { code?: unknown }).code;
  if (typeof code !== "string") return null;
  if (Object.hasOwn(COMMERCE_REFUSAL_MESSAGES, code)) return data as CommerceRefusal;
  return Object.hasOwn(STOCK_CODES, code) ? STOCK_CODES[code](data as Record<string, unknown>) : null;
}

/** The server's commerce refusal, or null for any other error, including a lost answer. */
export function commerceRefusal(err: unknown): CommerceRefusal | null {
  return refusalFromData(err && typeof err === "object" && "data" in err ? (err as { data?: unknown }).data : undefined);
}

const METHOD_KEYS = { cash: "pay.cash", promptpay: "pay.promptPay", card: "pay.card", transfer: "pay.transfer" } as const satisfies Record<ExternalMethod, string>;

/** A refusal as one sentence in the page's language. */
export function refusalText(refusal: CommerceRefusal, { t, money, date }: CommerceCopy): string {
  const key = `refusals.${COMMERCE_REFUSAL_MESSAGES[refusal.code]}`;
  switch (refusal.code) {
    case "SALE_SWITCH_OFF":
    case "SALE_SWITCH_MANAGERS_ONLY":
      return t(key, { kind: t(`kinds.${refusal.kind}`) });
    case "VOUCHER_EXPIRED":
      // The stored end is exclusive: say the last day it could be used.
      return t(key, { code: refusal.maskedCode, date: date(lastUsableAt(refusal.expiredAt)) });
    case "VOUCHER_REPLACED":
    case "VOUCHER_PAUSED":
    case "VOUCHER_DISABLED":
    case "VOUCHER_USED_UP":
      return t(key, { code: refusal.maskedCode });
    case "VOUCHER_WRONG_BRANCH":
      return t(key, { code: refusal.maskedCode, branch: refusal.branchName });
    case "VOUCHER_LIMIT":
    case "PAYMENT_ROWS_LIMIT":
    case "OVER_CAP":
    case "REASON_TOO_LONG":
      return t(key, { max: refusal.max });
    case "STOCK_CONFIRM_NEEDED":
      return t(key, { count: refusal.onHand, variant: refusal.variantLabel });
    case "ITEM_ARCHIVED":
      return t(key, { name: refusal.name });
    case "SESSION_EXPIRED":
      return t(key, { name: refusal.packageName, date: date(refusal.expiredAt) });
    case "SESSION_PAUSED":
    case "NO_SESSIONS_LEFT":
      return t(key, { name: refusal.packageName });
    case "SESSION_WRONG_BRANCH":
      return t(key, { name: refusal.packageName, branch: refusal.branchName });
    case "SESSION_CONFIRM_GUEST":
    case "ATTENDEE_MISMATCH":
      return t(key, { name: refusal.ownerName });
    case "PAYMENT_IN_PROGRESS":
      return t(key, { till: refusal.tillLabel, staff: refusal.staffName });
    case "CHECK_PREVIOUS_PAYMENT":
      return t(key, { method: t(METHOD_KEYS[refusal.method]), amount: money(refusal.amount) });
    case "ROOM_CHARGES_OFF":
      return t(key, { room: refusal.roomLabel });
    case "STOCK_MODE_LOCKED":
      return refusal.branchName ? t("refusals.stockModeLockedAt", { branch: refusal.branchName }) : t(key);
    case "STOCK_BEING_COUNTED":
      return t(key, countingValues(refusal.label, refusal.scope, [refusal.lead, refusal.otherLead].slice(0, refusal.leads)));
    default:
      return t(key);
  }
}

/** A history row's plain-language fact, the same words for staff and for Show guest. */
export function guestFactText(fact: GuestFact, { t, money, date }: CommerceCopy): string {
  const key = `history.facts.${fact.key}`;
  switch (fact.key) {
    case "purchased":
    case "renamed":
      return t(key, { name: fact.name });
    case "issued":
    case "spent":
    case "refundCredit":
      return t(key, { amount: money(fact.amount) });
    case "used":
    case "serviceAdded":
      return t(key, { service: fact.service });
    case "extended":
    case "resumed":
      // A benefit's stored end is exclusive: say the last day it can be used.
      return t(key, { date: date(lastUsableAt(fact.date)) });
    case "roomCharge":
      return t(key, { room: fact.room });
    case "valuationStarted":
      return t(key, { method: t(`stock.valuation.methods.${fact.method}`) });
    case "valuationMethodChanged":
    case "valuationMethodChangeCancelled":
      return t(key, { method: t(`stock.valuation.methods.${fact.method}`), date: date(fact.date) });
    default:
      return t(key);
  }
}
