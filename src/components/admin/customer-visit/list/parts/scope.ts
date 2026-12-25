/** Which list `/admin/customers` shows to someone with the visit list. */
export type ListScope = "today" | "all";

const KEY = "customers.scope";
/** Parameters that only the directory of all customers has. */
const DIRECTORY = ["view", "sort", "filter", "tags", "match", "tier", "unpaid", "birthday", "consent", "qv"];

/**
 * The address says it; a directory link without it means all customers; a bare address opens what this tab
 * showed last, today at first.
 */
export function listScope(search: Record<string, unknown>): ListScope {
  const asked = search.scope === "today" || search.scope === "all" ? search.scope : DIRECTORY.some((key) => search[key] !== undefined && search[key] !== null) ? "all" : null;
  try {
    if (asked) sessionStorage.setItem(KEY, asked);
    return asked ?? (sessionStorage.getItem(KEY) === "all" ? "all" : "today");
  } catch {
    return asked ?? "today";
  }
}
