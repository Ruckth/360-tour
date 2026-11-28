/** Profile links carry the opaque customer id only, never a name or contact. */
export const customerPath = (customerId: string) => `/admin/customers/${customerId}`;

/** "Nicha Sutham" → "NS"; one word → its first letter. */
export function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase();
}
