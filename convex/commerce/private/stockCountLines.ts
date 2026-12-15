import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { reserveWrites } from '../../lib/readBudget';
import { expansionRead, maxActiveLots } from './stockAvailability';
import { readLotMovement } from './stockExpansionLedger';

/**
 * Count-round line helpers shared by the round endpoints and the stock ledger. The ledger calls
 * `addNewStockToOpenCount` for every movement, so this module must not import the ledger.
 */

/** A round never holds more lines than this; the rest is counted in another round. */
export const COUNT_LINE_CAP = 5_000;

type Session = Doc<'stockCountSessions'>;
type Line = Doc<'stockCountLines'>;
export type CountLineSeed = Omit<Line, '_id' | '_creationTime'>;

/** States in which a round still gains lines. Posting and closed rounds are left alone. */
const OPEN_FOR_LINES: ReadonlySet<Session['state']> = new Set(['preparing', 'counting', 'review', 'recount']);

/** Stock arriving at the branch. Sales and counts never add a line. */
const NEW_STOCK_KINDS: ReadonlySet<Doc<'stockMovements'>['kind']> = new Set([
  'opening', 'purchase_receipt', 'direct_receipt', 'transfer_in', 'return', 'taken_back', 'adjust', 'correction', 'lot_adjustment',
]);

export function readOpenCount(ctx: QueryCtx, branchId: Id<'branches'>) {
  return expansionRead(ctx, () => ctx.db.query('stockCountSessions')
    .withIndex('by_branchId_and_open', q => q.eq('branchId', branchId).eq('open', true)).first());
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

export async function countItemLabel(ctx: QueryCtx, variant: Doc<'productVariants'>) {
  const name = variant.productName ?? (await expansionRead(ctx, () => ctx.db.get(variant.productId)))?.name;
  return name ? `${name} · ${variant.label}` : variant.label;
}

export function countLineBase(session: Session, variant: Doc<'productVariants'>, label: string): CountLineSeed {
  return {
    sessionId: session._id, branchId: session.branchId, variantId: variant._id,
    barcode: variant.barcode?.trim() || undefined, sku: variant.sku, label,
    status: 'pending', snapshotOnHand: 0, snapshotRevision: 0, changed: false, overRule: false, recountRound: 0, revision: 0,
  };
}

export async function insertCountLines(ctx: MutationCtx, seeds: CountLineSeed[]) {
  reserveWrites(ctx, seeds.length);
  const ids: Id<'stockCountLines'>[] = [];
  for (const seed of seeds) ids.push(await ctx.db.insert('stockCountLines', seed));
  return ids;
}

/**
 * Called by the ledger after every movement. When stock arrives at a branch with an open round:
 * - a found-lot line whose code now names a real lot of the item is tied to that lot, so the
 *   round never lists one lot twice (any scope);
 * - in a whole-branch round, an item or lot with no line gets a pending line (`addedAfterStart`),
 *   so a full send waits until it is counted. Past the line cap the round becomes partial.
 * Costs one indexed read when no round is open; the line lookups run only when one is.
 */
export async function addNewStockToOpenCount(ctx: MutationCtx, movement: {
  branchId: Id<'branches'>; variantId: Id<'productVariants'>; delta: number; kind: Doc<'stockMovements'>['kind'];
  movementId: Id<'stockMovements'>; variant: Doc<'productVariants'>; level: { onHand: number; revision: number };
  /** The ledger wrote lot allocations for this movement (only lot-tracked stock has them). */
  lotEvidence: boolean;
}) {
  if (movement.delta <= 0 || !NEW_STOCK_KINDS.has(movement.kind)) return;
  const session = await readOpenCount(ctx, movement.branchId);
  if (!session || !OPEN_FOR_LINES.has(session.state)) return;
  const wholeBranch = session.scope.kind === 'branch';
  const evidence = movement.lotEvidence ? await readLotMovement(ctx, movement.movementId) : null;
  if (!evidence && !wholeBranch) return;
  const seed = async () => ({
    ...countLineBase(session, movement.variant, await countItemLabel(ctx, movement.variant)), addedAfterStart: true,
  });
  const seeds: CountLineSeed[] = [];
  if (!evidence) {
    if (await firstCountLineForItem(ctx, session._id, movement.variantId)) return;
    seeds.push({ ...await seed(), snapshotOnHand: movement.level.onHand, snapshotRevision: movement.level.revision });
  } else {
    const listed = await countLinesForItem(ctx, session._id, movement.variantId);
    for (const lotId of new Set(evidence.allocations.map(row => row.lotId))) {
      if (listed.some(line => line.lotId === lotId)) continue;
      const unresolved = listed.filter(line => line.foundLot && !line.lotId);
      const lot = unresolved.length ? await expansionRead(ctx, () => ctx.db.get(lotId)) : null;
      const found = lot && unresolved.find(line => line.foundLot!.code === lot.code);
      if (found) {
        reserveWrites(ctx, 1);
        await ctx.db.patch(found._id, { lotId });
        found.lotId = lotId;
        continue;
      }
      if (!wholeBranch) continue;
      const balance = await expansionRead(ctx, () => ctx.db.query('stockLotBalances')
        .withIndex('by_branchId_and_lotId', q => q.eq('branchId', movement.branchId).eq('lotId', lotId)).unique());
      seeds.push({ ...await seed(), lotId, snapshotOnHand: balance?.onHand ?? 0, snapshotRevision: balance?.revision ?? 0 });
    }
  }
  if (!seeds.length) return;
  const kept = seeds.slice(0, Math.max(0, COUNT_LINE_CAP - session.totals.lines));
  await insertCountLines(ctx, kept);
  reserveWrites(ctx, 1);
  await ctx.db.patch(session._id, {
    totals: { ...session.totals, lines: session.totals.lines + kept.length, newStock: (session.totals.newStock ?? 0) + kept.length },
    revision: session.revision + 1,
    ...(kept.length < seeds.length ? { partial: true } : {}),
  });
}
