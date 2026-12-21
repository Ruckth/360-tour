import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../auth/model';
import { UNDO_CHAIN_MAX, undoChainState, type UndoChain } from '../../shared/staffTasks';

type Change = Doc<'staffTaskChanges'>;

/**
 * Each change's undo chain (shared undoChainState): the undoOf links up to its forward change give its own role, and
 * the undoneBy links down give the newest undo or redo. It reads one link past UNDO_CHAIN_MAX each way, so the rule can
 * tell a longer chain is cut off. Each row is read once per lookup, and `known` rows (a page the query already loaded)
 * are not read again, so a page that lists a whole chain reads each link once.
 */
export function undoChainLookup(ctx: QueryCtx, known: Iterable<Change> = []) {
  const rows = new Map<Id<'staffTaskChanges'>, Promise<Change | null>>();
  for (const row of known) rows.set(row._id, Promise.resolve(row));
  const load = (id: Id<'staffTaskChanges'>) => {
    let row = rows.get(id);
    if (!row) {
      row = ctx.db.get(id);
      rows.set(id, row);
    }
    return row;
  };
  return async (change: Pick<Change, 'undoOf' | 'undoneBy'>): Promise<UndoChain<Id<'staffTaskChanges'>>> => {
    let depth = 0;
    for (let up = change.undoOf; up && depth <= UNDO_CHAIN_MAX; depth++) up = (await load(up))?.undoOf;
    const links: Change[] = [];
    for (let next = change.undoneBy; next && links.length <= UNDO_CHAIN_MAX;) {
      const link = await load(next);
      if (!link) break;
      links.push(link);
      next = link.undoneBy;
    }
    return undoChainState(depth, links);
  };
}
