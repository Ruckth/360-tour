import { unsafeHref, type Href } from "@/platform/href";

// Apart from stock-format.ts: the purchasing route reads its address with this, so it is in the script every page loads.

/** Validate an internal Stock return path so breadcrumbs only navigate within `/admin/stock`. */
export function sanitizeStockReturnTo(raw: string | null): Href | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/admin/stock")) return null;
  if (/[\\\r\n\t]/.test(trimmed)) return null;
  const nextChar = trimmed["/admin/stock".length];
  if (nextChar !== undefined && nextChar !== "/" && nextChar !== "?") return null;
  const url = new URL(trimmed, "https://stock.local");
  if (url.pathname !== "/admin/stock" && !url.pathname.startsWith("/admin/stock/")) return null;
  // From the URL: a same-site /admin/stock path, checked above.
  return unsafeHref(trimmed);
}
