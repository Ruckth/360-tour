import { parseVisitKey } from "convex/shared/visitKey";

/** Where Checkout or a receipt leads back to: the customer, and the visit, that sent staff there for that one bill. */
const KEY = "cv:money-return";

export type Return = { customerId: string; orderId: string; visit?: string; tab?: "money" };

export function saveReturn(customerId: string, orderId: string, visit?: string, tab?: "money") {
  try { sessionStorage.setItem(KEY, JSON.stringify({ customerId, orderId, ...(visit ? { visit } : {}), ...(tab ? { tab } : {}) })); } catch { /* Back still works. */ }
}

/** Only ids and a visit's address are kept, never a name. */
export function savedReturn(): Return | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Partial<Return> | null;
    return typeof value?.customerId === "string" && /^[a-z0-9;]{4,64}$/i.test(value.customerId) && typeof value.orderId === "string"
      ? { customerId: value.customerId, orderId: value.orderId, ...(parseVisitKey(value.visit) ? { visit: value.visit } : {}), ...(value.tab === "money" ? { tab: value.tab } : {}) } : null;
  } catch {
    return null;
  }
}

export function clearReturn() {
  try { sessionStorage.removeItem(KEY); } catch { /* Nothing kept. */ }
}
