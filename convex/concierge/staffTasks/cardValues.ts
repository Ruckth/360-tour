import type { Id, TableNames } from '../../_generated/dataModel';
import { refuse } from '../../shared/refuse';
import type { CardValue } from '../../shared/staffTasks';
import type { TaskReadCtx } from './task';

/** The values a card's rows show, and the ids an undo payload stores, for every Ask AI task. */
export const text = (value: string): CardValue => ({ type: 'text', text: value });
export const choice = (value: string): CardValue => ({ type: 'choice', choice: value });
export const date = (value: string): CardValue => ({ type: 'date', date: value });
export const money = (satang: number): CardValue => ({ type: 'money', satang });
export const count = (value: number): CardValue => ({ type: 'count', count: value });

/** An id the payload stored as text, for its table; refuses one that isn't (a payload never written by this task). */
export function storedId<T extends TableNames>(ctx: Pick<TaskReadCtx, 'db'>, table: T, id: string): Id<T> {
  const normalized = ctx.db.normalizeId(table, id);
  if (!normalized) refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
  return normalized;
}
