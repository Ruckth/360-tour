import { newStockText } from "./count-display";
import { parseStockError } from "./stock-format";

/** `useTranslations("Commerce.stock.count")`, as a plain function. */
export type CountCopy = (key: string, values?: Record<string, string | number>) => string;

/** Server refusal codes this module's copy covers, with the argument each message reads. */
const CODES: Record<string, { key: string; arg?: [string, string] }> = {
  COUNT_ALREADY_OPEN: { key: "errors.alreadyOpen", arg: ["branch", "branchName"] },
  COUNT_ITEMS_LIMIT: { key: "errors.itemsLimit" },
  COUNT_ITEMS_REQUIRED: { key: "errors.itemsRequired" },
  COUNT_BIN_EMPTY: { key: "errors.binEmpty", arg: ["name", "binName"] },
  COUNT_BIN_NOT_FOUND: { key: "errors.binRequired" },
  COUNT_CATEGORY_NOT_FOUND: { key: "errors.categoryGone" },
  COUNT_COUNTER_INVALID: { key: "errors.counterInvalid" },
  COUNT_COUNTERS_LIMIT: { key: "errors.countersLimit", arg: ["max", "max"] },
  COUNT_NOT_COUNTING: { key: "errors.notCounting" },
  COUNT_NOT_COUNTER: { key: "errors.notCounter" },
  COUNT_LINE_LOCKED: { key: "errors.lineLocked" },
  COUNT_RECOUNT_NOT_YOURS: { key: "errors.recountNotYours" },
  COUNT_LINE_NOT_FOUND: { key: "errors.lineGone" },
  INVALID_COUNT_QUANTITY: { key: "entry.whole" },
  COUNT_TOO_LARGE: { key: "entry.tooLarge" },
  COUNT_ITEM_NO_LOTS: { key: "errors.noLots", arg: ["product", "item"] },
  COUNT_LINE_CAP: { key: "errors.lineCap" },
  COUNT_SCOPE_FIXED: { key: "errors.scopeFixed" },
  COUNT_ITEM_NOT_IN_SCOPE: { key: "errors.notInScope" },
  COUNT_LOT_ALREADY_LISTED: { key: "lots.alreadyListed", arg: ["code", "code"] },
  LOT_EXPIRY_CONFLICT: { key: "lots.expiryConflict" },
  INVALID_STOCK_LOT: { key: "lots.codeRequired" },
  INVALID_LOT_EXPIRY: { key: "lots.expiryRequired" },
  STOCK_LOT_TRACKING_REQUIRED: { key: "errors.notByLot" },
  COUNT_NEW_STOCK: { key: "send.newStock", arg: ["total", "items"] },
  COUNT_NOT_FINISHED: { key: "send.notFinished", arg: ["total", "lines"] },
  COUNT_NOTHING_COUNTED: { key: "send.nothingCounted" },
  COUNT_RECOUNT_PENDING: { key: "errors.recountPending" },
  COUNT_REASON_REQUIRED: { key: "cancel.reasonRequired" },
  COUNT_NOT_CANCELLABLE: { key: "errors.notCancellable" },
  COUNT_NOT_PREPARING: { key: "errors.notPreparing" },
  STOCK_FORBIDDEN: { key: "errors.forbidden" },
  INVALID_COUNT_RULE: { key: "rule.invalid" },
  STALE_COUNT: { key: "errors.staleCount" },
  COUNT_REVIEW_NOT_READY: { key: "errors.notSent" },
  COUNT_NOT_IN_REVIEW: { key: "errors.notInReview" },
  COUNT_REASONS_REQUIRED: { key: "review.reasonsMissing", arg: ["count", "lines"] },
  COUNT_REASON_INVALID: { key: "errors.reasonInvalid" },
  COUNT_NOTE_REQUIRED: { key: "errors.noteRequired" },
  COUNT_NOTE_TOO_LONG: { key: "errors.noteTooLong" },
  COUNT_LINE_UNCHANGED: { key: "errors.lineUnchanged" },
  COUNT_LINE_NOT_COUNTED: { key: "errors.lineNotCounted" },
  INVALID_COUNT_LINES: { key: "errors.sendBackLimit" },
  COUNT_APPROVER_COUNTED: { key: "errors.approverCounted" },
  COUNT_SELF_APPROVAL: { key: "errors.selfApproval" },
  COUNT_LOT_CODE_TAKEN: { key: "review.lotCodeTaken", arg: ["count", "lines"] },
  COUNT_FOUND_LOTS_LIMIT: { key: "review.tooManyFoundLots" },
  COUNT_STILL_POSTING: { key: "errors.stillPosting" },
  COUNT_NOT_POSTING: { key: "errors.notPosting" },
};

/** The refusal's code (if the server sent one) and the copy for it in the staff member's language. */
export function countError(t: CountCopy, error: unknown, fallbackKey = "errors.generic") {
  const { payload } = parseStockError(error, "");
  const code = payload?.code;
  const known = code ? CODES[code] : undefined;
  if (!known) return { code, text: t(fallbackKey) };
  const data = payload as Record<string, unknown>;
  // Every lead counted in the round: only the owner may approve it.
  if (code === "COUNT_APPROVER_COUNTED" && data.approver === "owner") return { code, text: t("review.ownerOnly") };
  const values: Record<string, string | number> = {};
  if (known.arg) {
    const raw = data[known.arg[1]];
    values[known.arg[0]] = typeof raw === "number" && code === "COUNT_NEW_STOCK" ? newStockText(raw)
      : typeof raw === "number" || typeof raw === "string" ? raw : "";
  }
  return { code, text: t(known.key, values) };
}
