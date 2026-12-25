/** Numbers and addresses that are somebody else's, or the resort's own: nothing is searched with them. */
import type { Doc } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { readEnv } from '../../../lib/env';
import { addContacts, cleanEmail, phoneForms, type Contacts, type Identity } from './identity';

/** Profiles sharing one number or address looked at. */
const SHARED_ROWS = 100;
/** Suppliers, partners, staff and branches read; a resort has far fewer. */
const PEOPLE = 1000;

/** Other customers' profiles with one of these numbers or addresses. */
export async function otherProfiles(ctx: QueryCtx, ids: ReadonlySet<string>, phones: readonly unknown[], emails: readonly unknown[]) {
  const found: Doc<'customers'>[] = [];
  for (const email of new Set(emails.map(cleanEmail).filter(Boolean))) {
    found.push(...await ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', email)).take(SHARED_ROWS));
  }
  for (const form of new Set(phones.flatMap(phoneForms))) {
    found.push(...await ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', form)).take(SHARED_ROWS));
  }
  return found.filter(row => !ids.has(row._id));
}

/** How the resort, its branches, staff, partners and suppliers are reached. */
async function resortContacts(ctx: QueryCtx): Promise<Contacts> {
  const found: Contacts = { phones: [], emails: [] };
  const add = (phone?: string, email?: string) => addContacts(found, { phone, email });
  for (const name of ['EMAIL_FROM', 'OWNER_NOTIFICATION_EMAIL'] as const) add(undefined, readEnv(name)?.replace(/^.*<|>.*$/g, ''));
  for (const row of await ctx.db.query('siteSettings').take(5)) {
    add(row.contactPhone, row.contactEmail);
    add(row.whatsapp, row.email?.ownerNotificationEmail);
  }
  for (const row of await ctx.db.query('stockBranchPolicies').take(PEOPLE)) add(row.receivingPhone);
  for (const row of await ctx.db.query('staffGrants').take(PEOPLE)) add(undefined, row.email);
  for (const row of await ctx.db.query('marketingGrants').take(PEOPLE)) add(undefined, row.email);
  for (const row of await ctx.db.query('marketingAffiliates').take(PEOPLE)) add(row.contactPhone, row.contactEmail);
  for (const row of await ctx.db.query('partnerPayoutProfiles').take(PEOPLE)) if (row.method && 'email' in row.method) add(undefined, row.method.email);
  for (const row of await ctx.db.query('suppliers').take(PEOPLE)) add(row.phone, row.email);
  // The addresses and numbers the resort's own chats and messages go out from.
  for (const row of await ctx.db.query('smsConsents').take(PEOPLE)) add(row.accountAddress);
  return found;
}

/** Leaves out of `now` and `before` what is not only theirs; answers why something was left out, so nobody reads the list as complete. */
export async function leaveOutOthers(ctx: QueryCtx, ids: ReadonlySet<string>, identity: Identity) {
  const resort = await resortContacts(ctx);
  const unsearched = new Set<'shared' | 'resort'>();
  identity.resort = [...new Set([...identity.resort ?? [], ...identity.emails.filter(email => resort.emails.includes(email))])];
  for (const words of [identity.now, identity.before]) {
    const keep = async (kind: 'phones' | 'emails') => {
      const kept: string[] = [];
      for (const value of words[kind]) {
        if (resort[kind].includes(value)) unsearched.add('resort');
        else if ((await otherProfiles(ctx, ids, kind === 'phones' ? [value] : [], kind === 'emails' ? [value] : [])).length) unsearched.add('shared');
        else kept.push(value);
      }
      return kept;
    };
    words.phones = await keep('phones');
    words.emails = await keep('emails');
  }
  return [...unsearched];
}
