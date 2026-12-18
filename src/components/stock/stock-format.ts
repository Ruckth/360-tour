import { unsafeHref, withSearch, type AppHref, type Href } from "@/platform/href";
import { isLowStock, type PurchasePack } from "convex/shared/commerce/stock";
import { bahtToSatang, MAX_MONEY } from "convex/shared/money";
import { DAY_MS, resortDay, resortMidnight } from "convex/shared/time";
import type { Tone } from "@/components/admin/status-tones";
import { errorText } from "@/shared/format/errors";
import { formatMoney, formatNumber } from "@/shared/format";
import type {
  CatalogueStatus,
  PurchaseHoldStatus,
  PurchaseOrderStatus,
  PurchaseRequestStatus,
  StockMovementKind,
  StockLineDraft,
  StockProblemStatus,
  SupplierReceiptKind,
  SupplierStatus,
} from "./stock-types";

export const STOCK_MAX_LINES = 50;
export const STOCK_PAGE_SIZE = 25;
/** Receiving warns about a lot that expires within this many days (the expiry list's 30-day window). */
const LOT_SHORT_DATE_DAYS = 30;

/**
 * Receiving check for a picked lot expiry (YYYY-MM-DD, stored as that day's resort midnight): already expired, which the
 * server refuses, or short dated, which staff may still receive after checking the box.
 */
export function lotExpiryCheck(date: string, now = Date.now()): { kind: "expired" } | { kind: "short"; days: number } | null {
  if (!date) return null;
  const expiresAt = resortMidnight(date);
  if (!Number.isFinite(expiresAt)) return null;
  if (expiresAt <= now) return { kind: "expired" };
  const days = Math.round((expiresAt - resortDay(now)) / DAY_MS);
  return days <= LOT_SHORT_DATE_DAYS ? { kind: "short", days } : null;
}
export const STOCK_MAX_QUANTITY = 1_000_000;

/** Parse a comma-separated `variants` query param into deduplicated, capped variant ID strings. */
export function parseVariantIdsParam(raw: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= STOCK_MAX_LINES) break;
  }
  return out;
}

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

/** Human-readable back link label for a sanitized `/admin/stock...` return path. */
export function stockReturnLabel(returnTo: string | null, fallback: string): string {
  if (!returnTo) return fallback;
  if (returnTo.startsWith("/admin/stock/balances")) return "Balances";
  if (returnTo.startsWith("/admin/stock/activity")) return "Activity";
  if (returnTo.startsWith("/admin/stock/products")) return "Products";
  if (returnTo.startsWith("/admin/stock/expansion")) return "Transfers & Lots";
  if (returnTo.startsWith("/admin/stock/purchasing/orders/")) return "Order";
  if (returnTo.startsWith("/admin/stock/purchasing/requests/")) return "Request";
  if (returnTo.startsWith("/admin/stock/purchasing/receipts/")) return "Receipt";
  if (returnTo.startsWith("/admin/stock/purchasing")) {
    const tab = new URL(returnTo, "https://stock.local").searchParams.get("tab");
    if (tab === "requests") return "Requests";
    if (tab === "receipts") return "Receipts";
    if (tab === "holds") return "Held goods";
    if (tab === "suppliers") return "Suppliers";
    return "Orders";
  }
  return fallback;
}

export function stockLotHref(variantId: string, returnTo?: string, lotId?: string) {
  const params = new URLSearchParams({ variantId });
  if (lotId) params.set("lotId", lotId);
  if (returnTo) params.set("returnTo", returnTo);
  return withSearch("/admin/stock/expansion", params);
}

export function stockDetailHref(path: AppHref, returnTo: string | null) {
  return returnTo ? withSearch(path, new URLSearchParams({ returnTo })) : path;
}

/** Build a clean pathname+search string with consumed auto-open query params stripped. */
export function stripSearchParams(
  pathname: AppHref,
  searchParams: URLSearchParams,
  keys: readonly string[],
): AppHref {
  const next = new URLSearchParams(searchParams.toString());
  for (const key of keys) next.delete(key);
  return withSearch(pathname, next);
}

/** Parse a user-entered THB unit cost string into integer satang (or undefined when blank). */
export function parseOptionalSatang(raw: string): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const trimmed = raw.trim().replaceAll(",", "");
  if (!trimmed) return { ok: true, value: undefined };
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return { ok: false, error: "Enter a valid THB amount with up to 2 decimal places." };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false, error: "Amount must be zero or more." };
  }
  const satang = bahtToSatang(parsed);
  if (satang > MAX_MONEY) {
    return { ok: false, error: `Amount cannot exceed ${formatMoney(MAX_MONEY)}.` };
  }
  return { ok: true, value: satang };
}

/** Parse a whole-number quantity string. */
export function parseWholeQuantity(
  raw: string,
  options: { allowZero?: boolean; allowBlank?: boolean; max?: number; label?: string } = {},
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const { allowZero = false, allowBlank = false, max = STOCK_MAX_QUANTITY, label = "Quantity" } = options;
  const trimmed = raw.trim();
  if (!trimmed) {
    if (allowBlank) return { ok: true, value: undefined };
    return { ok: false, error: `${label} is required.` };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: `${label} must be a whole number.` };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    return { ok: false, error: `${label} is out of range.` };
  }
  if (!allowZero && value <= 0) {
    return { ok: false, error: `${label} must be at least 1.` };
  }
  if (value > max) {
    return { ok: false, error: `${label} cannot exceed ${formatNumber(max)}.` };
  }
  return { ok: true, value };
}

/** Generate an idempotency operation key for stock/purchasing writes. */
export function createOperationKey(prefix: string): string {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}:${random}`;
}

export function formatSignedDelta(delta: number): string {
  if (delta > 0) return `+${formatNumber(delta)}`;
  if (delta < 0) return `−${formatNumber(Math.abs(delta))}`;
  return "0";
}

/** Attention badges for a stock balance row; omits healthy tracked rows so problems stand out. */
export function balanceStatusBadges(row: {
  hasBalance: boolean;
  onHand: number;
  needsRecount: boolean;
  reorderPoint?: number;
}): { label: string; tone: Tone }[] {
  const badges: { label: string; tone: Tone }[] = [];
  if (row.needsRecount) {
    badges.push({ label: "Needs recount", tone: "warning" });
  }
  if (!row.hasBalance) {
    badges.push({ label: "Never stocked", tone: "neutral" });
  } else if (row.onHand < 0) {
    badges.push({ label: "Negative", tone: "danger" });
  } else if (row.onHand === 0) {
    badges.push({ label: "Out", tone: "danger" });
  } else if (isLowStock(row.onHand, row.reorderPoint)) {
    badges.push({ label: "Low", tone: "warning" });
  }
  return badges;
}

export type StockErrorPayload = {
  code?: string;
  message?: string;
  existingReceiptId?: string;
  existingReceiptReference?: string;
  /** The lot a refused lot write named (STALE_STOCK_LOT, STOCK_FOUND_NOT_FREE). */
  lotId?: string;
  availableByLine?: Record<string, number>;
  details?: Record<string, unknown>;
};

/** The line a `LOT_ALREADY_EXPIRED` refusal names (an order line, or an item on a direct receipt), else null. */
export function expiredLotRefusal(error: unknown): { orderLineId: string } | { variantId: string } | null {
  const data = error && typeof error === "object" && "data" in error ? (error as { data?: unknown }).data : undefined;
  if (!data || typeof data !== "object" || (data as { code?: unknown }).code !== "LOT_ALREADY_EXPIRED") return null;
  const { orderLineId, variantId } = data as { orderLineId?: unknown; variantId?: unknown };
  if (typeof orderLineId === "string") return { orderLineId };
  return typeof variantId === "string" ? { variantId } : null;
}

export function parseStockError(error: unknown, fallback: string): { message: string; payload: StockErrorPayload | null } {
  if (error && typeof error === "object" && "data" in error) {
    const data = (error as { data?: unknown }).data;
    if (data && typeof data === "object") {
      const payload = data as StockErrorPayload;
      if (typeof payload.message === "string" && payload.message.trim()) {
        return { message: payload.message, payload };
      }
      return { message: errorText(error, fallback), payload };
    }
  }
  return { message: errorText(error, fallback), payload: null };
}

export const REQUEST_STATUS_META: Record<PurchaseRequestStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  awaiting_approval: { label: "Awaiting approval", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  needs_changes: { label: "Needs changes", tone: "warning" },
  declined: { label: "Declined", tone: "danger" },
  closed: { label: "Closed", tone: "muted" },
  deleted: { label: "Deleted", tone: "muted" },
};

export const ORDER_STATUS_META: Record<PurchaseOrderStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  ordered: { label: "Ordered", tone: "info" },
  partially_received: { label: "Partially received", tone: "warning" },
  received: { label: "Received", tone: "success" },
  closed_short: { label: "Closed short", tone: "muted" },
  cancelled: { label: "Cancelled", tone: "muted" },
  deleted: { label: "Deleted", tone: "muted" },
  awaiting_approval: { label: "Awaiting approval", tone: "warning" },
};

export const RECEIPT_KIND_META: Record<SupplierReceiptKind, { label: string; tone: Tone }> = {
  order: { label: "Order receipt", tone: "success" },
  direct: { label: "Direct receipt", tone: "info" },
  rejected: { label: "Rejected delivery", tone: "danger" },
};

export const HOLD_STATUS_META: Record<PurchaseHoldStatus, { label: string; tone: Tone }> = {
  open: { label: "Held for buyer", tone: "warning" },
  accepted: { label: "Accepted", tone: "success" },
  declined: { label: "Declined", tone: "muted" },
};

export const SUPPLIER_STATUS_META: Record<SupplierStatus, { label: string; tone: Tone }> = {
  active: { label: "Active", tone: "success" },
  inactive: { label: "Inactive", tone: "muted" },
};

export const CATALOGUE_STATUS_META: Record<CatalogueStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  active: { label: "Active", tone: "success" },
  archived: { label: "Archived", tone: "muted" },
};

export const PROBLEM_STATUS_META: Record<StockProblemStatus, { label: string; tone: Tone }> = {
  open: { label: "Needs review", tone: "warning" },
  resolved: { label: "Resolved", tone: "success" },
};

export const MOVEMENT_KIND_META: Record<StockMovementKind, { label: string; tone: Tone }> = {
  opening: { label: "Opening stock", tone: "info" },
  sale: { label: "Sale", tone: "neutral" },
  room_bill: { label: "Room bill", tone: "neutral" },
  taken_back: { label: "Taken back", tone: "info" },
  return: { label: "Customer return", tone: "success" },
  write_off: { label: "Write-off", tone: "danger" },
  adjust: { label: "Adjustment", tone: "warning" },
  count: { label: "Stock count", tone: "info" },
  purchase_receipt: { label: "PO receipt", tone: "success" },
  direct_receipt: { label: "Direct receipt", tone: "success" },
  correction: { label: "Correction", tone: "accent" },
  supplier_return: { label: "Supplier return", tone: "danger" },
  transfer_out: { label: "Transfer out", tone: "info" },
  transfer_in: { label: "Transfer in", tone: "success" },
  transfer_short: { label: "Transfer shortage", tone: "danger" },
  lot_adjustment: { label: "Lot adjustment", tone: "warning" },
};

export const ADJUST_REMOVE_REASONS = [
  { code: "damaged", label: "Damaged" },
  { code: "expired", label: "Expired" },
  { code: "lost", label: "Lost" },
  { code: "other", label: "Other" },
] as const;

export const ADJUST_ADD_REASONS = [
  { code: "found", label: "Found" },
  { code: "other", label: "Other" },
] as const;

export const STOCK_ACTIVITY_REASONS = {
  opening_stock: "Opening stock",
  found: "Found",
  damaged: "Damaged",
  expired: "Expired",
  lost: "Lost",
  verified_count: "Verified count",
  count_variance: "Count variance",
  verified_lot_count: "Verified lot count",
  correction: "Correction",
  other: "Other",
} as const;

export function movementProblemReasons(kind: StockMovementKind): readonly string[] {
  if (kind === "transfer_out" || kind === "transfer_in" || kind === "transfer_short") {
    return ["Incorrect quantity dispatched", "Wrong destination", "Stock missing in transit", "Other"];
  }
  if (kind === "purchase_receipt" || kind === "direct_receipt") {
    return ["Supplier quantity mismatch", "Wrong item supplied", "Damage on delivery", "Other"];
  }
  return ["Wrong quantity", "Wrong item", "Duplicate entry", "Other"];
}

export const COUNT_VARIANCE_CHIPS = [
  "Shelf recount",
  "Unrecorded breakage",
  "Display sample",
  "Supplier miscount",
] as const;

export const DIRECT_RECEIPT_REASON_CHIPS = [
  "Opening stock",
  "Urgent local purchase",
  "Unplanned supplier drop-off",
  "Wrong-item follow-up",
] as const;

/** Counting and posting errors only. Damaged goods go back to the supplier through a return, not a correction. */
export const CORRECTION_REASON_CHIPS = [
  "Overcount on delivery",
  "Posted against wrong SKU",
  "Duplicate entry",
] as const;

export const SUPPLIER_RETURN_REASON_CHIPS = [
  "Damaged goods",
  "Wrong item supplied",
  "Expired or short-dated",
  "Quality defect",
] as const;

/** Fixed rejection reasons at the door (stored as `rejectReasonCode`). */
export const REJECT_REASON_OPTIONS = [
  { code: "damaged", label: "Damaged" },
  { code: "expired", label: "Expired / short dated" },
  { code: "wrong_item", label: "Wrong item" },
  { code: "not_ordered", label: "Not ordered" },
  { code: "quality", label: "Quality" },
] as const;
export type RejectReasonCodeValue = (typeof REJECT_REASON_OPTIONS)[number]["code"];
export function rejectReasonLabel(code: string | undefined): string | undefined {
  return REJECT_REASON_OPTIONS.find((option) => option.code === code)?.label;
}

/** What the supplier will do about returned goods. */
export const RETURN_OUTCOME_OPTIONS = [
  { value: "credit_expected", label: "Credit note expected", hint: "The supplier owes a credit for these units." },
  { value: "replacement_expected", label: "Replacement expected", hint: "Opens a linked replacement order next." },
  { value: "no_action", label: "No action", hint: "Nothing further is expected from the supplier." },
] as const;
export type ReturnOutcomeValue = (typeof RETURN_OUTCOME_OPTIONS)[number]["value"];
export function returnOutcomeLabel(value: string | undefined): string | undefined {
  return RETURN_OUTCOME_OPTIONS.find((option) => option.value === value)?.label;
}

/**
 * Invoice price variance against the recorded receipt value. Flagged when the difference exceeds ฿1 or 1% of the
 * receipt value, whichever is larger. `null` when either amount is missing.
 */
export function invoiceVariance(invoiceTotal: number | undefined, acceptedValue: number | undefined) {
  if (invoiceTotal === undefined || acceptedValue === undefined) return null;
  const difference = invoiceTotal - acceptedValue;
  const threshold = Math.max(100, Math.round(acceptedValue / 100));
  return { difference, flagged: Math.abs(difference) > threshold };
}

/** Whole days a hold has been open, with the queue's amber (>3 d) and red (>7 d) thresholds. */
export function holdAge(createdAt: number, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - createdAt) / DAY_MS));
  const tone: Tone = days > 7 ? "danger" : days > 3 ? "warning" : "neutral";
  return { days, label: `Held ${days} d`, tone };
}

/** Units a PO line may accept beyond due under the branch tolerance (mirrors the server rule). */
export function overReceiptAllowance(line: { ordered: number; cancelled: number; accepted: number; due: number }, tolerancePct: number) {
  if (!(tolerancePct > 0) || line.due <= 0) return 0;
  const net = line.ordered - line.cancelled;
  return Math.max(0, Math.floor((net * tolerancePct) / 100) - Math.max(0, line.accepted - net));
}

type PurchaseLine = { pack?: PurchasePack; item: { stockUnit?: string } };

export function purchaseQuantity(units: number | undefined, { pack, item }: PurchaseLine) {
  if (units === undefined) return "";
  const base = units.toLocaleString("en-US");
  if (!pack) return item.stockUnit ? `${base} ${item.stockUnit}` : base;
  const stock = `${base} ${item.stockUnit ?? "units"}`;
  const whole = Math.floor(units / pack.size);
  if (!whole) return stock;
  const loose = units % pack.size;
  return `${whole.toLocaleString("en-US")} ${pack.label}${loose ? ` + ${loose} ${item.stockUnit ?? "units"}` : ""} (${stock})`;
}

export function balanceQuantity(units: number, row: { stockUnit?: string; purchasePack?: PurchasePack }) {
  const base = units.toLocaleString("en-US");
  const pack = row.purchasePack;
  if (!pack) return row.stockUnit ? `${base} ${row.stockUnit}` : base;
  const loose = Math.abs(units) % pack.size;
  const parts = `${Math.floor(Math.abs(units) / pack.size)} ${pack.label}${loose ? ` + ${loose} loose` : ""}`;
  return `${base} ${row.stockUnit ?? "units"} (${units < 0 ? "−" : ""}${parts})`;
}

export function purchaseDraft(units: number, { pack, item }: PurchaseLine) {
  return {
    stockUnit: item.stockUnit, pack,
    quantityText: String(pack ? Math.floor(units / pack.size) : units),
    looseText: pack && units % pack.size ? String(units % pack.size) : "",
  };
}

export function parsePurchaseQuantity(line: Pick<StockLineDraft, "quantityText" | "looseText" | "pack" | "maxQuantity">, allowZero = false, label = "Quantity") {
  if (!line.pack) return parseWholeQuantity(line.quantityText, { allowZero, max: line.maxQuantity, label });
  const packs = parseWholeQuantity(line.quantityText.trim() || "0", { allowZero: true, label: "Packs" });
  const loose = parseWholeQuantity(line.looseText?.trim() || "0", { allowZero: true, label: "Loose units" });
  if (!packs.ok) return packs;
  if (!loose.ok) return loose;
  const units = (packs.value ?? 0) * line.pack.size + (loose.value ?? 0);
  return parseWholeQuantity(String(units), { allowZero, max: line.maxQuantity, label: "Total stock units" });
}
