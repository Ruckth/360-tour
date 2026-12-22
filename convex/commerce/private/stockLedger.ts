import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { reserveWrites } from '../../lib/readBudget';
import { sha256 } from '../../shared/displayTokens';
import { readBinPositions } from './stockAvailability';
import { addNewStockToOpenCount } from './stockCountLines';
import { prepareStockExpansionMovement } from './stockExpansionLedger';
import { stockError, stockRead } from './stockReads';
import { valueStockMovement } from './stockValuation';

export type StockMovementInput = {
  branchId: Id<'branches'>;
  variantId: Id<'productVariants'>;
  delta: number;
  kind: Doc<'stockMovements'>['kind'];
  sourceKey: string;
  actor: string;
  actorLabel?: string;
  reason?: string;
  reasonCode?: string;
  sourceRef?: string;
  sourceId?: string;
  originalMovementId?: Id<'stockMovements'>;
  allowNegative?: boolean;
  markRecount?: boolean;
  clearRecount?: boolean;
  /**
   * A count a person verified (stocktake posting): it may release holds the counted stock can no longer cover,
   * even when the line ends below 0 and so can't clear Needs recount. Count movements only.
   */
  verifiedCount?: boolean;
  createdAt?: number;
  lotAllocations?: { lotId: Id<'stockLots'>; quantity: number }[];
  lotReceipt?: { code: string; expiresAt: number };
  reservationId?: Id<'stockReservations'>;
  /** Stock valuation: the satang value of an inbound movement the caller knows (a priced receipt, an entered cost). */
  cost?: { value: number };
};

export { stockError, stockRead };

export function stockQuantity(value: number, label: string, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    stockError('INVALID_STOCK_QUANTITY', label + ' must be a whole number in range.');
  }
  return value;
}

export function stockText(value: string | undefined, label: string, max: number, required = false) {
  const trimmed = value?.trim();
  if ((trimmed?.length ?? 0) > max || (required && !trimmed)) {
    stockError('INVALID_STOCK_TEXT', label + (required ? ' is required and must contain at most ' : ' must contain at most ') + max + ' characters.');
  }
  return trimmed || undefined;
}

export function readStockLevel(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>) {
  return stockRead(ctx, () => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q =>
    q.eq('variantId', variantId).eq('branchId', branchId)).unique());
}

/** Units on open purchase orders still due to the branch, as Balances' On order column reads them. */
export async function readIncomingUnits(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>) {
  return (await stockRead(ctx, () => ctx.db.query('stockIncoming').withIndex('by_branch_variant', q =>
    q.eq('branchId', branchId).eq('variantId', variantId)).unique()))?.quantity ?? 0;
}

export function readReorderPoint(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>) {
  return stockRead(ctx, () => ctx.db.query('stockReorderPoints').withIndex('by_branchId_and_variantId', q =>
    q.eq('branchId', branchId).eq('variantId', variantId)).unique());
}

export function normalizeStockFilter(value: string | undefined, max: number, label: string) {
  return stockText(value?.normalize('NFKC').toLowerCase(), label, max);
}

function humanStockActor(value: string | undefined) {
  const text = value?.trim();
  return text && text.length <= 400 && !text.includes('|') && !/^(https?:\/\/|user_[a-z0-9]+$|eyJ.*\.)/i.test(text) ? text : undefined;
}

export function stockActorLabel(actor: string, label?: string) {
  return humanStockActor(label) ?? humanStockActor(actor);
}

function sameLegacyMovement(row: Doc<'stockMovements'>, input: StockMovementInput) {
  const legacyKey = ((row.kind === 'sale' || row.kind === 'room_bill') && /^(sale|room_bill):/.test(row.sourceKey)) ||
    ((row.kind === 'return' || row.kind === 'write_off') && row.sourceKey.startsWith('return:')) ||
    ((row.kind === 'taken_back' || row.kind === 'write_off') && /^(adjustment|approval|approved|take_back|taken_back):/.test(row.sourceKey)) ||
    (['purchase_receipt', 'direct_receipt', 'correction', 'supplier_return'].includes(row.kind) && row.sourceKey.startsWith('purchasing:'));
  const sameEvidence = <T>(stored: T | undefined, supplied: T | undefined) =>
    stored === supplied || (legacyKey && stored === undefined);
  const sourceInKey = /^(sale|return|room_bill):([^:]+):/.exec(row.sourceKey)?.[2];
  return row.branchId === input.branchId && row.variantId === input.variantId && row.delta === input.delta &&
    row.kind === input.kind && row.actor === input.actor && row.reason === input.reason &&
    sameEvidence(row.actorLabel, input.actorLabel) &&
    sameEvidence(normalizeStockFilter(row.reasonCode, 60, 'Reason code'), normalizeStockFilter(input.reasonCode, 60, 'Reason code')) &&
    sameEvidence(row.sourceRef, input.sourceRef) && sameEvidence(row.sourceId, input.sourceId) &&
    (!sourceInKey || input.sourceId === undefined || input.sourceId === sourceInKey) &&
    sameEvidence(row.originalMovementId, input.originalMovementId) &&
    input.lotAllocations === undefined && input.lotReceipt === undefined && input.reservationId === undefined;
}

export async function movementFingerprint(input: StockMovementInput) {
  return sha256(JSON.stringify([
    input.branchId, input.variantId, input.delta, input.kind, input.actor, input.actorLabel,
    input.reason, input.reasonCode, input.sourceRef, input.sourceId, input.originalMovementId,
    !!input.allowNegative, !!input.markRecount, !!input.clearRecount,
    input.lotReceipt && [input.lotReceipt.code, input.lotReceipt.expiresAt],
    input.lotAllocations?.map(({ lotId, quantity }) => [lotId, quantity]), input.reservationId,
    // Added only when set, so every movement written before the flag keeps its fingerprint.
    ...(input.verifiedCount ? ['verifiedCount'] : []),
  ]));
  // The valuation `cost` stays out: the receipt or operation line its source key names fixes it.
}

/** Apply one ledger line and its balance atomically. Callers authorize source and branch before writing. */
export async function writeStockMovement(ctx: MutationCtx, input: StockMovementInput, knownStock?: Doc<'stockLevels'> | null) {
  const { delta, sourceKey } = input;
  stockQuantity(delta, 'Movement quantity', -Number.MAX_SAFE_INTEGER);
  stockText(sourceKey, 'Movement source', 400, true);
  const fingerprint = await movementFingerprint(input);
  const previous = await stockRead(ctx, () => ctx.db.query('stockMovements')
    .withIndex('by_sourceKey', q => q.eq('sourceKey', sourceKey)).unique());
  if (previous) {
    if (previous.fingerprint ? previous.fingerprint !== fingerprint : !sameLegacyMovement(previous, input)) {
      stockError('STOCK_KEY_CONFLICT', 'This movement key was already used for a different action.');
    }
    return { movementId: previous._id, before: previous.before, after: previous.after };
  }

  return applyStockMovement(ctx, input, fingerprint, knownStock);
}

/** The receipt command deduplicates retries before inserting new receipt lines. */
export async function writeNewReceiptMovement(ctx: MutationCtx, lineId: Id<'supplierReceiptLines'>, movement: Omit<StockMovementInput, 'sourceKey'>) {
  const input = { ...movement, sourceKey: `purchasing:receipt:${lineId}` };
  stockQuantity(input.delta, 'Received quantity', 1);
  return applyStockMovement(ctx, input, await movementFingerprint(input));
}

async function applyStockMovement(ctx: MutationCtx, input: StockMovementInput, fingerprint: string, knownStock?: Doc<'stockLevels'> | null) {
  const { branchId, variantId, delta, kind, sourceKey, actor } = input;
  if (knownStock && (knownStock.branchId !== branchId || knownStock.variantId !== variantId)) {
    stockError('STOCK_SOURCE_MISMATCH', 'The prepared stock belongs to a different branch or item.');
  }
  if (input.cost && (delta <= 0 || !Number.isSafeInteger(input.cost.value) || input.cost.value < 0)) {
    stockError('INVALID_STOCK_COST', 'A stock value must be whole satang on an inbound movement.');
  }
  // A caller may reuse a balance it read in this same mutation, provided it has not written that row since.
  const [variant, stock] = await Promise.all([
    stockRead(ctx, () => ctx.db.get(variantId)),
    knownStock === undefined ? readStockLevel(ctx, branchId, variantId) : knownStock,
  ]);
  if (!variant) stockError('STOCK_VARIANT_NOT_FOUND', 'This stock item no longer exists.');
  const { productId } = variant;
  const before = stock?.onHand ?? 0;
  const after = stockQuantity(before + delta, 'Stock balance', -Number.MAX_SAFE_INTEGER);
  // Positive receipts can improve an existing discrepancy without making it worse.
  if (delta < 0 && after < 0 && !input.allowNegative) {
    stockError('STOCK_SHORTAGE', 'This action would make stock negative.');
  }
  if (input.clearRecount && (kind !== 'count' || after < 0)) {
    stockError('INVALID_RECOUNT', 'Only a verified count can clear Needs recount.');
  }
  if (input.verifiedCount && kind !== 'count') stockError('INVALID_RECOUNT', 'Only a count can be a verified count.');
  const bins = delta < 0 ? await readBinPositions(ctx, { branchId, variantId }) : undefined;
  const unassigned = bins?.length ? before - bins.reduce((sum, position) => sum + position.quantity, 0) : null;
  if (unassigned !== null && unassigned + delta < 0) {
    stockError('STOCK_BIN_SHORTAGE', 'Move the affected units to Unassigned before posting this movement.');
  }
  const finalizeExpansion = await prepareStockExpansionMovement(ctx, input, before, after, bins);
  const needsRecount = input.clearRecount ? false : input.markRecount || after < 0 || stock?.needsRecount;
  const revision = (stock?.revision ?? 0) + 1;
  // A new reason to recount makes earlier lot counts too old. A movement that only carries the flag along doesn't:
  // that includes a delivery into stock that is already below zero.
  const raised = !input.clearRecount && (input.markRecount || after < 0 && (delta < 0 || !stock?.needsRecount));
  if (delta || input.clearRecount || input.markRecount || !stock) {
    const patch = {
      onHand: after, revision, needsRecount,
      ...(input.clearRecount ? { recountSince: undefined } : raised ? { recountSince: Date.now() } : {}),
    };
    reserveWrites(ctx, 1);
    if (stock) await ctx.db.patch(stock._id, patch);
    else await ctx.db.insert('stockLevels', { branchId, variantId, productId, ...patch });
  }

  const actorLabel = stockActorLabel(actor, input.actorLabel);
  const createdAt = input.createdAt ?? Date.now();
  reserveWrites(ctx, 1);
  const movementId = await ctx.db.insert('stockMovements', {
    branchId, variantId, delta, kind, sourceKey, actor, before, after, fingerprint,
    createdAt,
    actorLabel, actorSearch: normalizeStockFilter(actorLabel, 400, 'Staff member'),
    reason: input.reason, reasonCode: normalizeStockFilter(input.reasonCode, 60, 'Reason code'),
    sourceRef: input.sourceRef, sourceId: input.sourceId, originalMovementId: input.originalMovementId,
    itemLabel: variant.productName ? `${variant.productName} · ${variant.label}` : undefined, sku: variant.sku,
  });
  await finalizeExpansion?.(movementId);
  // Cost layers for the same movement, in this transaction. Valuation not started: one settings read.
  await valueStockMovement(ctx, {
    _id: movementId, branchId, variantId, delta, kind, createdAt, sourceKey, originalMovementId: input.originalMovementId,
  }, variant, input.cost);
  // Stock that arrives while a count round is open joins it as an uncounted line. With no round open: one indexed read.
  await addNewStockToOpenCount(ctx, {
    branchId, variantId, delta, kind, movementId, variant, level: { onHand: after }, lotEvidence: finalizeExpansion !== undefined,
  });
  return { movementId, before, after };
}
