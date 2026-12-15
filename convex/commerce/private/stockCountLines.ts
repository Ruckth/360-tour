import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { reserveWrites } from '../../lib/readBudget';
import { expansionRead, maxActiveLots } from './stockAvailability';
import { legacyUnattributedLotCode, readLotMovement } from './stockExpansionLedger';

/**
 * Count-round line helpers shared by the round endpoints and the stock ledger. The ledger calls
 * `addNewStockToOpenCount` for every movement, so this module must not import the ledger.
 */

/** A round sent with more lines than this counts as partial; adding items stops here. */
export const COUNT_LINE_CAP = 5_000;
/** New stock is counted up to one past this, so the check stays one bounded read: past it, "more than 100". */
export const NEW_STOCK_SHOWN = 100;

/** Why a full send or approve waits for new stock (`countPendingNewStock` items). */
export function newStockMessage(items: number, action: 'send' | 'approve') {
  const what = items > NEW_STOCK_SHOWN ? `More than ${NEW_STOCK_SHOWN} items` : items === 1 ? '1 item' : `${items} items`;
  return `${what} got stock after the count started. ${items === 1 ? 'Count it' : 'Count them'}, or ${action} it as a partial count.`;
}

type Session = Doc<'stockCountSessions'>;
type Line = Doc<'stockCountLines'>;
export type CountLineSeed = Omit<Line, '_id' | '_creationTime'>;
type RoundRef = { _id: Id<'stockCountSessions'>; branchId: Id<'branches'> };

/** Stock arriving at the branch. Sales and counts never add a line. */
const NEW_STOCK_KINDS: ReadonlySet<Doc<'stockMovements'>['kind']> = new Set([
  'opening', 'purchase_receipt', 'direct_receipt', 'transfer_in', 'return', 'taken_back', 'adjust', 'correction', 'lot_adjustment',
]);

/** The branch's open round as the ledger and the sale path see it, without the round document. */
export function readOpenRoundMarker(ctx: QueryCtx, branchId: Id<'branches'>) {
  return expansionRead(ctx, () => ctx.db.query('stockCountOpenRounds').withIndex('by_branchId', q => q.eq('branchId', branchId)).first());
}

/** Drops a round's marker when it closes (cancelled or posted). */
export async function removeOpenRoundMarker(ctx: MutationCtx, sessionId: Id<'stockCountSessions'>) {
  const marker = await ctx.db.query('stockCountOpenRounds').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique();
  if (marker) await ctx.db.delete(marker._id);
}

/** The item's lot with this code, if any (a found lot's code may be one already). */
export function lotByCode(ctx: QueryCtx, variantId: Id<'productVariants'>, code: string) {
  return expansionRead(ctx, () => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', variantId).eq('code', code)).unique());
}

/** Every line of one item in a round: one per lot, plus found lots. */
export function countLinesForItem(ctx: QueryCtx, sessionId: Id<'stockCountSessions'>, variantId: Id<'productVariants'>) {
  return expansionRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q =>
    q.eq('sessionId', sessionId).eq('variantId', variantId)).take(maxActiveLots + 50));
}

export function firstCountLineForItem(ctx: QueryCtx, sessionId: Id<'stockCountSessions'>, variantId: Id<'productVariants'>) {
  return expansionRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q =>
    q.eq('sessionId', sessionId).eq('variantId', variantId)).first());
}

/** Lines that stock arriving after the start added and nobody has counted yet, up to NEW_STOCK_SHOWN + 1. */
export async function countPendingNewStock(ctx: QueryCtx, sessionId: Id<'stockCountSessions'>): Promise<number> {
  return (await expansionRead(ctx, () => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_newStockPending', q =>
    q.eq('sessionId', sessionId).eq('newStockPending', true)).take(NEW_STOCK_SHOWN + 1))).length;
}

/**
 * A line's lot as the count screens show it. Units returned before lot tracking sit in a placeholder lot
 * (`unidentified`): it has no real code, and no date to show.
 */
export async function countLineLot(ctx: QueryCtx, line: Pick<Line, 'lotId' | 'foundLot'>) {
  const lot = line.lotId ? await expansionRead(ctx, () => ctx.db.get(line.lotId!)) : null;
  const unidentified = lot?.code === legacyUnattributedLotCode;
  return {
    lotCode: lot?.code ?? line.foundLot?.code, lotExpiresAt: unidentified ? undefined : lot?.expiresAt ?? line.foundLot?.expiresAt, unidentified,
  };
}

export async function countItemLabel(ctx: QueryCtx, variant: Doc<'productVariants'>) {
  const name = variant.productName ?? (await expansionRead(ctx, () => ctx.db.get(variant.productId)))?.name;
  return name ? `${name} · ${variant.label}` : variant.label;
}

export function countLineBase(round: RoundRef, variant: Doc<'productVariants'>, label: string): CountLineSeed {
  return {
    sessionId: round._id, branchId: round.branchId, variantId: variant._id,
    barcode: variant.barcode?.trim() || undefined, sku: variant.sku, label,
    status: 'pending', snapshotOnHand: 0, changed: false, overRule: false, recountRound: 0, revision: 0,
  };
}

/**
 * Sent or approved as partial, or past the line cap. A partial round never sets `lastFullCountAt` or unlocks Block,
 * and a full approve of a whole-branch round waits for its new stock.
 */
export function roundIsPartial(session: Pick<Session, 'partial' | 'totals'>) {
  return session.partial === true || session.totals.lines > COUNT_LINE_CAP;
}

type TotalsKey = 'counted' | 'changed' | 'overRule' | 'reasoned' | 'overLines' | 'shortUnits' | 'overUnits';

/** What one line adds to its round's totals. A save or a send-back applies the difference between two states of a line. */
export function lineTotals(line: Pick<Line, 'status' | 'changed' | 'overRule' | 'diff' | 'reasonCode'>): Record<TotalsKey, number> {
  const counted = line.status === 'counted';
  const diff = counted ? line.diff ?? 0 : 0;
  return {
    counted: Number(counted), changed: Number(counted && line.changed), overRule: Number(counted && line.overRule),
    reasoned: Number(counted && line.changed && line.reasonCode !== undefined),
    overLines: Number(diff > 0), shortUnits: Math.max(0, -diff), overUnits: Math.max(0, diff),
  };
}

export function changeTotals(totals: Session['totals'], before: ReturnType<typeof lineTotals>, after: ReturnType<typeof lineTotals>): Session['totals'] {
  const next = { ...totals };
  for (const key of Object.keys(after) as TotalsKey[]) next[key] = (totals[key] ?? 0) + after[key] - before[key];
  return next;
}

export async function insertCountLines(ctx: MutationCtx, seeds: CountLineSeed[]) {
  reserveWrites(ctx, seeds.length);
  const ids: Id<'stockCountLines'>[] = [];
  for (const seed of seeds) ids.push(await ctx.db.insert('stockCountLines', seed));
  return ids;
}

/**
 * Called by the ledger after every movement. When stock arrives at a branch with an open round:
 * - a found-lot line whose code and expiry are those of a real lot of the item is tied to that lot,
 *   so the round never lists one lot twice (any scope);
 * - in a whole-branch round, an item or lot with no line gets a pending line flagged `newStockPending`,
 *   so a full send waits until it is counted.
 * Reads the branch's open-round marker and the round's lines, never the round document, so receipts
 * never conflict with counters saving. Costs one indexed read when no round is open.
 */
export async function addNewStockToOpenCount(ctx: MutationCtx, movement: {
  branchId: Id<'branches'>; variantId: Id<'productVariants'>; delta: number; kind: Doc<'stockMovements'>['kind'];
  movementId: Id<'stockMovements'>; variant: Doc<'productVariants'>; level: { onHand: number };
  /** The ledger wrote lot allocations for this movement (only lot-tracked stock has them). */
  lotEvidence: boolean;
}) {
  if (movement.delta <= 0 || !NEW_STOCK_KINDS.has(movement.kind)) return;
  const marker = await readOpenRoundMarker(ctx, movement.branchId);
  if (!marker?.acceptsNewStock) return;
  const { sessionId } = marker;
  const { branchId, variantId } = movement;
  const wholeBranch = marker.scopeKind === 'branch';
  const evidence = movement.lotEvidence ? await readLotMovement(ctx, movement.movementId) : null;
  if (!evidence && !wholeBranch) return;
  const seed = async (): Promise<CountLineSeed> => ({
    ...countLineBase({ _id: sessionId, branchId }, movement.variant, await countItemLabel(ctx, movement.variant)),
    addedAfterStart: true, newStockPending: true,
  });
  const lotLines = (lotId: Id<'stockLots'> | undefined) => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q =>
    q.eq('sessionId', sessionId).eq('variantId', variantId).eq('lotId', lotId));
  const seeds: CountLineSeed[] = [];
  if (!evidence) {
    if (await firstCountLineForItem(ctx, sessionId, variantId)) return;
    seeds.push({ ...await seed(), snapshotOnHand: movement.level.onHand });
  } else {
    for (const lotId of new Set(evidence.allocations.map(row => row.lotId))) {
      if (await expansionRead(ctx, () => lotLines(lotId).first())) continue;
      const unresolved = (await expansionRead(ctx, () => lotLines(undefined).take(maxActiveLots))).filter(line => line.foundLot);
      const lot = unresolved.length ? await expansionRead(ctx, () => ctx.db.get(lotId)) : null;
      // The counter found this very lot: same code and expiry. A different expiry is another lot, with its own line.
      const found = lot && unresolved.find(line => line.foundLot!.code === lot.code && line.foundLot!.expiresAt === lot.expiresAt);
      if (found) {
        reserveWrites(ctx, 1);
        await ctx.db.patch(found._id, { lotId });
        continue;
      }
      if (!wholeBranch) continue;
      const balance = await expansionRead(ctx, () => ctx.db.query('stockLotBalances')
        .withIndex('by_branchId_and_lotId', q => q.eq('branchId', branchId).eq('lotId', lotId)).unique());
      seeds.push({ ...await seed(), lotId, snapshotOnHand: balance?.onHand ?? 0 });
    }
  }
  if (seeds.length) await insertCountLines(ctx, seeds);
}
