import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';

/**
 * The active staff member linked to a login (`serviceStaffIdentities`, set with
 * services.intake.setFulfillmentAccount), found by its token or by its team email. A `system:` actor
 * (a payment provider), an unknown email, an unlinked login or an archived person gives null.
 * The email route reads the first grant for that email, so a duplicate grant never throws here.
 */
export async function staffForLogin(ctx: QueryCtx, who: { tokenIdentifier: string } | { email: string }): Promise<Doc<'staff'> | null> {
  let tokenIdentifier: string | undefined;
  if ('tokenIdentifier' in who) tokenIdentifier = who.tokenIdentifier;
  else {
    const email = who.email.trim().toLowerCase();
    if (!email || email.startsWith('system:')) return null;
    const grant = await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', email)).first();
    tokenIdentifier = grant?.tokenIdentifier;
  }
  if (!tokenIdentifier) return null;
  const token = tokenIdentifier;
  const link = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', token)).first();
  if (!link) return null;
  const staff = await ctx.db.get(link.staffId);
  return staff?.status === 'active' ? staff : null;
}
