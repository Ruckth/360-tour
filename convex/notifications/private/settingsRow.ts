import type { QueryCtx } from '../../_generated/server';

/** The owner's settings; none until they saved any. */
export const settingsRow = (ctx: Pick<QueryCtx, 'db'>) => ctx.db.query('notificationSettings').withIndex('by_key', (q) => q.eq('key', 'default')).unique();
