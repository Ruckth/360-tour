import type { Infer } from 'convex/values';
import type { MutationCtx } from '../../_generated/server';
import { sha256 } from '../../shared/displayTokens';
import { refuse } from '../../shared/refuse';
import type { requestResult } from '../paperTables';

/** The same words in the same order, whatever order the browser sent them in. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([key, part]) => [key, stable(part)]));
  return value;
}

/** Trying the same tap again can't help: the screen makes a new one when it opens. */
const AGAIN = 'This was not saved. Close this, open it again and check what is already there before you repeat it.';

/**
 * One tap, one result. The key is good for one person, action, subject and content; with anything else it is
 * refused. Call it after the checks on who may, and before those a first try has changed.
 */
export async function onceFor<Result extends Infer<typeof requestResult>>(
  ctx: MutationCtx, asked: { by: string; action: string; args: { operationKey: string } }, work: () => Promise<Result>, again?: (result: Result) => Promise<void>,
): Promise<Result> {
  const { operationKey, ...content } = asked.args;
  if (!operationKey || operationKey.length > 100) refuse('operation_key', AGAIN);
  const request = await sha256(`paper-request:v1:${JSON.stringify(stable([asked.by, asked.action, content]))}`);
  const before = await ctx.db.query('paperRequests').withIndex('by_operationKey', q => q.eq('operationKey', operationKey)).unique();
  if (before) {
    if (before.request !== request) refuse('operation_key', AGAIN);
    await again?.(before.result as Result);
    return before.result as Result;
  }
  const result = await work();
  await ctx.db.insert('paperRequests', { operationKey, request, result });
  return result;
}
