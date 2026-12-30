import type { Id } from '../../../_generated/dataModel';
import type { CardRow, CardValue } from '../../../shared/staffTasks';
import { refuse } from '../../../shared/refuse';
import type { StaffTaskUndo } from '../../../concierge/aiTaskContract';

/*
 * What the three Ask AI stock tasks share (requestStock, setReorderPoint, draftTransfer). None posts stock. Each checks
 * the person's stock role at the branch, as its screen does (commerce's stockTasks).
 */

export const STOCK_TASK_FLAGS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const text = (value: string): CardValue => ({ type: 'text', text: value });
export const row = (label: string, value: string): CardRow => ({ label, value: text(value) });
export const units = (label: string, value: number): CardRow => ({ label, value: { type: 'count', count: value } });
export const choiceRow = (label: string, choice: string): CardRow => ({ label, value: { type: 'choice', choice } });

/**
 * The redo payload once an Undo deleted or cancelled its record: that is final, so its time limit is the moment the
 * Undo ran, which undoEligibility reads as no undo at all.
 */
export const closedRedo = (undo: StaffTaskUndo): StaffTaskUndo => ({ ...undo, until: Date.now() });

/** The one record an undo payload of these tasks names. */
export function undoTargetOf(undo: StaffTaskUndo, table: string) {
  const target = undo.type === 'fields' ? undo.targets[0] : undefined;
  if (target?.table !== table) refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
  return { ...target, id: target.id as Id<'purchaseRequests'> & Id<'stockTransfers'> & Id<'productVariants'> };
}

export const BRANCH_PARAMETER = { type: 'string', description: 'The branch id.' };
export const ITEM_PARAMETER = { type: 'string', description: 'The stock item (variant) id.' };
export const UNITS_PARAMETER = { type: 'number', description: 'A whole number of units.' };
