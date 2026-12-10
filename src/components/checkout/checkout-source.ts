import type { AppHref } from "@/platform/href";
/**
 * What `/admin/checkout` opens with: a new order, one order, the order for one booking or
 * appointment, or a new order for one customer. `?bill=` is the old name for `?order=`; it still opens the order (`legacy`), and
 * the checkout route redirects it to `?order=` before the page renders.
 */
export type CheckoutSource =
  | { kind: "new" }
  | { kind: "order"; id: string; legacy?: true }
  | { kind: "booking"; id: string }
  | { kind: "appointment"; id: string }
  | { kind: "customer"; id: string }
  | { kind: "invalid"; reason: string };

const KEYS = ["order", "bill", "booking", "appointment", "customer"] as const;

/** Strict URL shape only; the backend checks table-specific IDs with db.normalizeId. */
export function parseCheckoutSource(params: URLSearchParams): CheckoutSource {
  const present = KEYS.filter((key) => params.has(key));
  if (present.length === 0) return { kind: "new" };
  if (present.length > 1) return { kind: "invalid", reason: `Open checkout with only one of ${present.map((k) => `?${k}=`).join(", ")}.` };
  const key = present[0];
  const values = params.getAll(key);
  if (values.length !== 1) return { kind: "invalid", reason: `?${key}= is given more than once.` };
  const id = values[0].trim();
  if (!/^[a-z0-9]{8,64}$/i.test(id)) return { kind: "invalid", reason: `?${key}= is not a valid id.` };
  if (key === "bill") return { kind: "order", id, legacy: true };
  return { kind: key, id };
}

export const orderPath = (orderId: string): AppHref => `/admin/checkout?order=${orderId}`;
export const receiptPath = (orderId: string): AppHref => `/admin/receipt/${orderId}`;
/** A new order with this customer linked as the payer. */
export const customerCheckoutPath = (customerId: string): AppHref => `/admin/checkout?customer=${customerId}`;
