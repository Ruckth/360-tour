import { findStaffGrantByEmail } from '../../auth/model';
import type { QueryCtx } from '../../_generated/server';

/** Staff by their name: an answer never carries an email. One reader per request. */
export function staffNames(ctx: QueryCtx) {
  const names = new Map<string, Promise<string>>();
  return (email: string) => {
    let name = names.get(email);
    if (!name) names.set(email, name = findStaffGrantByEmail(ctx, email).then(grant => grant?.displayName?.trim() || 'Staff'));
    return name;
  };
}
