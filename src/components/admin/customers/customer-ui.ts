/** Profile links carry the opaque customer id only, never a name or contact. */
export const customerPath = (customerId: string) => `/admin/customers/${customerId}`;

export const directoryPath = (archived: boolean) => (archived ? "/admin/customers?view=archived" : "/admin/customers");

/** "Nicha Sutham" → "NS"; one word → its first letter. */
export function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase();
}

/**
 * Where the directory was: view, search and page. Kept in this tab's session storage, never the
 * URL, so search text stays out of links and history. Storage can be unavailable; then nothing is kept.
 */
export type DirectoryState = { archived: boolean; query: string; cursors: (string | null)[] };

const KEY = "admin:customers:directory";

export function readDirectoryState(): DirectoryState | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as DirectoryState | null;
    return value && typeof value.query === "string" && Array.isArray(value.cursors) ? value : null;
  } catch {
    return null;
  }
}

export function saveDirectoryState(state: DirectoryState) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Private windows and blocked storage: returning to page one is fine.
  }
}
