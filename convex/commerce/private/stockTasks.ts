/**
 * What the Ask AI stock tasks read and write: a purchase request sent for approval, a transfer draft, and what to show
 * for each. Every write is the screens' own, as the person who confirmed the card, with their stock role at the branch.
 * None of them posts stock. The `check*` reads take a task's read-only context: the helpers below them only read the
 * database.
 */
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { readBranch } from '../../branches/model';
import { actorOf, fail, futureIsoDate, itemActive, itemLabel, quantity as purchaseQuantity, readItem, text } from './purchasingCore';
import { approverWarning, deleteRequest, saveRequestDraft, submitRequest, withdrawRequest } from './purchasingRequests';
import { checkReorderPoint as checkPoint, type ReorderPointChange } from './reorderPoint';
import { requireStockAccess } from './stockAccess';
import { stockUnits } from './stockAvailability';
import { checkTransferDraft as checkDraft, loadTransfer } from './stockTransfers';

type Reader = Pick<QueryCtx, 'db' | 'auth'>;
/** The stock read helpers are typed for a query but only use these. */
const asQuery = (ctx: Reader) => ctx as QueryCtx;

export type StockRequestInput = {
  branchId: Id<'branches'>; variantId: Id<'productVariants'>; quantity: number; needBy?: string; note?: string;
};

/** What a request card shows, with the request's own refusals. */
export async function checkStockRequest(ctx: Reader, actor: StaffActor, input: StockRequestInput) {
  const reader = asQuery(ctx);
  const { branch } = await requireStockAccess(reader, actor, input.branchId, 'requester');
  const quantity = purchaseQuantity(input.quantity, 'Requested quantity');
  const needBy = futureIsoDate(input.needBy, 'Need-by date');
  const note = text(input.note, 'Note', 'note');
  const read = await readItem(reader, input.variantId);
  if (!itemActive(read)) fail('ITEM_INACTIVE', 'Choose an active stock item.');
  const noApprover = (await approverWarning(reader, actor, input.branchId)) !== undefined;
  return { item: itemLabel(read.item), branchName: branch.name, quantity, needBy, note, noApprover };
}

/** A request write's new revision; every one of them returns it. */
const revisionOf = (written: { revision?: number }) => written.revision ?? 0;

/** Saves the request and sends it for approval, in the caller's transaction. */
export async function sendStockRequest(ctx: MutationCtx, actor: StaffActor, input: StockRequestInput, key: string) {
  const saved = await saveRequestDraft(ctx, actor, {
    branchId: input.branchId, needBy: input.needBy, note: input.note,
    lines: [{ variantId: input.variantId, quantity: input.quantity }], operationKey: `${key}:save`,
  });
  const sent = await submitRequest(ctx, actor, {
    requestId: saved.id as Id<'purchaseRequests'>, expectedRevision: revisionOf(saved), operationKey: `${key}:send`,
  });
  return { requestId: saved.id as Id<'purchaseRequests'>, reference: saved.reference ?? '', revision: revisionOf(sent) };
}

/** A sent request as it can still be taken back: its requester's, and untouched since `revision`. Else null. */
export async function checkRequestTakeBack(ctx: Reader, actor: StaffActor, requestId: Id<'purchaseRequests'>, revision: number) {
  const reader = asQuery(ctx);
  const request = await reader.db.get(requestId);
  if (!request) return null;
  await requireStockAccess(reader, actor, request.branchId, 'requester');
  if (request.requesterKey !== actorOf(actor).actorKey) fail('STOCK_NOT_REQUESTER', 'Only the person who asked can take this request back.');
  return request.status === 'awaiting_approval' && request.revision === revision
    ? { reference: request.reference, branchName: (await readBranch(reader, request.branchId))?.name ?? '' }
    : null;
}

/** Withdraws the request and deletes the draft that leaves: History keeps both. */
export async function takeBackStockRequest(ctx: MutationCtx, actor: StaffActor, requestId: Id<'purchaseRequests'>, revision: number, key: string) {
  const withdrawn = await withdrawRequest(ctx, actor, { requestId, expectedRevision: revision, operationKey: `${key}:withdraw` });
  await deleteRequest(ctx, actor, { requestId, expectedRevision: revisionOf(withdrawn), operationKey: `${key}:delete` });
}

/** What a reorder point card shows: the point now, with the screen's own refusals. */
export async function checkReorderPointTask(ctx: Reader, actor: StaffActor, change: ReorderPointChange) {
  const { current, branch, variant, product } = await checkPoint(asQuery(ctx), actor, change);
  return {
    item: itemLabel({ productName: product.name, variantLabel: variant.label, ...(variant.sku ? { sku: variant.sku } : {}) }),
    branchName: branch.name, before: current?.quantity ?? null, revision: current?.revision ?? 0,
  };
}

export type TransferInput = {
  originId: Id<'branches'>; destinationId: Id<'branches'>; variantId: Id<'productVariants'>; quantity: number; note?: string;
};

/** What a transfer card shows, with the draft's own refusals. */
export async function checkTransferTask(ctx: Reader, actor: StaffActor, { originId, destinationId, variantId, quantity, note }: TransferInput) {
  const reader = asQuery(ctx);
  const draft = await checkDraft(reader, actor, { originId, destinationId, note, lines: [{ variantId, quantity: stockUnits(quantity) }] });
  const read = await readItem(reader, variantId);
  return {
    item: itemLabel(read.item), originName: draft.originName, destinationName: (await readBranch(reader, destinationId))?.name ?? '',
    quantity: draft.lines[0].quantity, note: draft.note,
  };
}

/** A draft as it can still be cancelled: untouched since it was made. Else null. */
export async function checkTransferCancel(ctx: Reader, actor: StaffActor, transferId: Id<'stockTransfers'>, revision: number) {
  const reader = asQuery(ctx);
  const transfer = await loadTransfer(reader, transferId);
  await requireStockAccess(reader, actor, transfer.originId, 'requester');
  return transfer.state === 'draft' && (transfer.revision ?? 0) === revision
    ? { originName: (await readBranch(reader, transfer.originId))?.name ?? '' }
    : null;
}
