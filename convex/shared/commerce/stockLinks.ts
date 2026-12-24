import { BRANCH_LINK_PARAM } from '../branchTypes';
import type { StockExpiryWindow } from './stock';

/**
 * The Stock views a link can open already filtered, and the search params they read. Stock › Balances reads `view`
 * and `q`. Lots (`/admin/stock/expansion?view=lots`) reads `expiry` for its expiry window, or `variantId` and
 * `lotId` for one item's lots. Purchasing opens a new request or order for `variants`. Links from outside the admin (the
 * morning stock digest) also name their branch, which the admin adopts for that tab (BRANCH_LINK_PARAM).
 */
export const STOCK_BALANCES_PATH = '/admin/stock/balances';
/** Balances' Low stock view: every item at or below its reorder point (reorderAlert). */
export const LOW_STOCK_VIEW = 'low-stock';

type BranchRef = string;

const withBranch = (path: string, params: Record<string, string>, branchId: BranchRef) =>
  `${path}?${new URLSearchParams({ ...params, [BRANCH_LINK_PARAM]: branchId })}`;

/** Balances, Low stock view, at the branch. */
export function branchLowStockHref(branchId: BranchRef) {
  return withBranch(STOCK_BALANCES_PATH, { view: LOW_STOCK_VIEW }, branchId);
}

/** Lots, with the branch expiry list on one window. */
export function stockExpiryHref(window: StockExpiryWindow, branchId: BranchRef) {
  return withBranch('/admin/stock/expansion', { view: 'lots', expiry: window }, branchId);
}

/** Lots for one item at the branch, with one of its lots picked (as Balances' lot link opens it). */
export function itemLotsHref(variantId: string, branchId: BranchRef, lotId?: string) {
  return withBranch('/admin/stock/expansion', { view: 'lots', variantId, ...(lotId ? { lotId } : {}) }, branchId);
}

/** Who may start buying from a link: Requesters raise a request; buyers at a direct-order branch go straight to an order. */
export type PurchaseAct = 'request' | 'order';

/**
 * Purchasing with a new request (or, for `order`, a new purchase order) open for these items. Either holds at most
 * 50 lines; the page keeps the first 50.
 */
export function purchaseStartHref(act: PurchaseAct, variantIds: readonly string[], branchId: BranchRef) {
  return withBranch('/admin/stock/purchasing', { tab: act === 'order' ? 'orders' : 'requests', new: '1', variants: variantIds.join(',') }, branchId);
}

/** Balances' All branches view: on-hand and incoming units for each item at every branch the viewer reads. */
export const COMPARE_VIEW = 'all-branches';

/** Balances at the branch, searched for one item (its SKU, else its name). */
export function itemAtBranchHref(search: string, branchId: BranchRef) {
  return withBranch(STOCK_BALANCES_PATH, { q: search }, branchId);
}

/** A transfer on the Transfers page of the branch that sends it. */
export function transferHref(transferId: string, originId: BranchRef) {
  return withBranch('/admin/stock/expansion', { view: 'transfers', transferId }, originId);
}
