import { findStaffGrantByEmail } from '../../auth/model';
import type { QueryCtx } from '../../_generated/server';
import { readOnce } from '../../lib/readBudget';

/** Staff by their name: an answer never carries an email. One reader per request. */
export const staffNames = (ctx: QueryCtx) => readOnce(async (email: string) => (await findStaffGrantByEmail(ctx, email))?.displayName?.trim() || 'Staff');
