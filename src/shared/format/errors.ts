import { ConvexError } from "convex/values";
import { resortMidnight } from "convex/shared/time";
import { staffDate } from "./dates";
import { formatMoney } from "./money";

/*
 * The sentence to show for a failed Convex call. Server refusals come from `refuse()` in
 * convex/shared/refuse.ts as `ConvexError({ ...data, code, message })`.
 */

/** The sentence a refusal carries: `data.message`, or string `data`. Undefined for anything else. */
export function readRefusalMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('data' in error)) return undefined;
  const data: unknown = error.data;
  if (typeof data === 'string') return data || undefined;
  if (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string') return data.message || undefined;
  return undefined;
}

/** Messages a browser, a library or a broken page writes: never for people. The raw text is already in the console and the error log. */
const COMPUTER_TEXT = /^\[CONVEX |Server Error|\bUncaught \w|^(?:Failed to fetch|Load failed|NetworkError|Script error)|ArgumentValidationError|InvalidCursor|is not (?:a function|an object|defined|iterable)|(?:cannot|can't) (?:read propert|access)|dynamically imported module|JSON/i;
const isComputerText = (error: Error) => !error.message || error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError || error instanceof ReferenceError || COMPUTER_TEXT.test(error.message);

/**
 * A screen's own sentence for a failure, always with a next step: one that only says what went wrong
 * ("Could not save.") gets "Try again." A failed write saved nothing, so trying again is safe. English
 * staff sentences only; guest texts carry their next step in every language.
 */
export function withNextStep(sentence: string) {
  const text = sentence.trim();
  if (!/^(?:Could(?:n['’]t| not)|Unable to|(?:That|The|This) .+ (?:didn['’]t|could(?:n['’]t| not))) /.test(`${text} `) || /[.!?;]\s|\bagain\b/.test(text)) return sentence;
  return `${text.replace(/\.$/, "")}. Try again.`;
}

/**
 * The sentence to show for a failed Convex call. Refusals (`refuse()` / `ConvexError`) carry it in
 * `data` in every environment. Everything else that a computer wrote shows `fallback` with a next step
 * (`withNextStep`); development's "Uncaught Error: …" text is only a last resort for older errors.
 */
export function errorText(err: unknown, fallback: string) {
  const refusal = readRefusalMessage(err);
  if (refusal) return refusal;
  if (err instanceof ConvexError || !(err instanceof Error)) return withNextStep(fallback);
  const development = err.message.match(/Uncaught Error: (.+?)(?:\n|$)/)?.[1];
  if (development) return development;
  return isComputerText(err) ? withNextStep(fallback) : err.message;
}

/** A refusal's `data` object (its `code` and fields), or null for a lost answer or any other error. */
export const refusalData = (err: unknown) => {
  const data = err && typeof err === "object" && "data" in err ? (err as { data?: unknown }).data : undefined;
  return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
};
const businessDay = (iso: string) => {
  const at = resortMidnight(iso);
  return Number.isNaN(at) ? iso : staffDate(at);
};

/**
 * One short line for the checkout's refund-era typed errors, so staff never read a code; anything
 * else falls back to errorText. Shared by refunds, approvals, void and payment fixes.
 */
export function checkoutErrorText(err: unknown, fallback: string) {
  const data = refusalData(err);
  switch (data?.code) {
    case "REFUND_EXCEEDS_REMAINING": {
      const remaining = typeof data.remaining === "number" ? data.remaining : null;
      if (remaining === null) return "That's more than is left to refund on this line.";
      return remaining > 0 ? `Only ${formatMoney(remaining, "THB")} left to refund on this line.` : "Nothing is left to refund on this line.";
    }
    case "ORDER_HAS_REFUNDS":
      return "This receipt has refunds, so it can't be voided.";
    case "PAYMENT_DATE_AFTER_REFUND":
      return typeof data.earliestRefundBusinessDate === "string"
        ? `The payment date can't be after the first refund (${businessDay(data.earliestRefundBusinessDate)}).`
        : "The payment date can't be after the first refund.";
    case "NEEDS_APPROVAL":
      return "This needs a manager. Send it as a request.";
    case "PENDING_APPROVAL":
      return "A request is already waiting on this order.";
    case "IDEMPOTENCY_CONFLICT":
      return "Already recorded with other details. Check the receipt.";
    case "INVALID_REFUND_REASON":
      return "Add a reason, up to 500 characters.";
    case "INVALID_REFUND_AMOUNT":
      return "Enter an amount above ฿0.";
    case "INVALID_IDEMPOTENCY_KEY":
      return "Close the form and try again.";
    case "LINE_NOT_REFUNDABLE":
      return "Refund this on its booking or appointment.";
    case "LINE_HAS_REFUNDS":
      return "This line has refunds, so it can't be linked.";
    case "ORDER_NOT_PAID":
      return "Only a paid receipt can be refunded.";
    case "ORDER_NOT_FOUND":
      return "Receipt not found.";
    case "REFUND_CURRENCY_MISMATCH":
      return "The currency doesn't match this receipt.";
    case "REFUND_HISTORY_LIMIT":
      return "This receipt has too many refunds to add another.";
  }
  return errorText(err, fallback);
}
