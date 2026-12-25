/** Whose a row is: by its own main link, never by a guess. */
import type { Doc, TableNames } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { chatOf, ofClosedChat } from './echoes';
import { cleanName, ERASED_NAME, hasEmail, hasPhone, holdsName, nameFits, type Finder, type Identity } from './identity';
import { otherProfiles } from './others';
import { parts, valuesAt, type Row } from './paths';
import { ERASURE_RULES, PARENT_ONLY, type Contact, type ErasureRule } from './rules';

/** `rows`: what this step already read, by id. `chats`: who the chats this job closed were with (echoes.ts). */
export type Subject = { ids: ReadonlySet<string>; identity: Identity; find: Finder; rows: Map<string, Row | null>; chats: Set<string> };
/** `second`: an id of theirs is on it, but its main link is empty and it carries somebody else's name or contact. */
export type Whose = { is: 'theirs' | 'other' | 'second' | 'none'; customerId?: string };
type Place = { table: TableNames; row: Row };

export const ruleOf = (table: TableNames): ErasureRule => (ERASURE_RULES as Partial<Record<TableNames, ErasureRule>>)[table] ?? PARENT_ONLY[table] ?? {};

/** History names a row by its id as text. */
const HISTORY_TABLES: TableNames[] = [
  'customers', 'bookings', 'appointments', 'orders', 'conversations', 'followUps', 'customerFiles', 'customerWarnings', 'visits', 'healthResults', 'healthReviews',
  'healthConsents', 'visitFormAnswers', 'bodyMaps', 'careNotes', 'resultLinks', 'guestDataRequests', 'guestAccounts', 'smsConsents', 'customerCompanies', 'taxDocuments',
  'receiptSnapshots', 'orderLines', 'referralInviters', 'referralLedger', 'customerMemberships', 'vouchers', 'sessionGrants', 'pointsEntries', 'customerConsents', 'guestTransferChecks',
];

type Read = Pick<Subject, 'rows'>;
export async function rowOf(ctx: QueryCtx, subject: Read, table: TableNames, value: unknown): Promise<Row | null> {
  const id = typeof value === 'string' ? ctx.db.normalizeId(table, value) : null;
  if (!id) return null;
  if (!subject.rows.has(id)) subject.rows.set(id, await ctx.db.get(id) as unknown as Row | null);
  return subject.rows.get(id)!;
}

/** The rows this one hangs on, in the rule's order. */
async function parentsOf(ctx: QueryCtx, subject: Read, table: TableNames, row: Row): Promise<Place[]> {
  const found: Place[] = [];
  if (table === 'recordChanges') {
    const change = row as unknown as Doc<'recordChanges'>;
    for (const [parent, id] of [['appointments', change.appointmentId], ...HISTORY_TABLES.map(name => [name, change.entityId])] as [TableNames, unknown][]) {
      const doc = await rowOf(ctx, subject, parent, id);
      if (doc) return [{ table: parent, row: doc }];
    }
    return found;
  }
  if (table === 'channelEvents' && !row.sessionId) {
    const chat = await chatOf(ctx, row);
    return chat ? [{ table: 'conversations', row: chat }] : found;
  }
  for (const [path, parent] of ruleOf(table).parents ?? []) for (const value of valuesAt(row, parts(path))) {
    const doc = await rowOf(ctx, subject, parent, value);
    if (doc) found.push({ table: parent, row: doc });
  }
  return found;
}

// ---------------------------------------------------------------- contacts on a row

export const contactOf = (row: Row, contact: Contact) => ({
  name: contact.name ? valuesAt(row, parts(contact.name))[0] : undefined,
  phones: (contact.phone ?? []).flatMap(path => valuesAt(row, parts(path))),
  emails: (contact.email ?? []).flatMap(path => valuesAt(row, parts(path))),
});

/** Whose a contact on a row of theirs is. `doubt`: another name with a number or address that isn't theirs. */
export async function contactOnTheirRow(ctx: QueryCtx, subject: Subject, rule: ErasureRule, contact: Contact, row: Row): Promise<'theirs' | 'other' | 'doubt'> {
  if (rule.channel) return 'theirs';
  const id = contact.id && valuesAt(row, parts(contact.id))[0];
  if (id) return subject.ids.has(id as string) ? 'theirs' : 'other';
  const { name, phones, emails } = contactOf(row, contact), { identity, ids } = subject;
  if (!name || name === ERASED_NAME) return 'theirs';
  if (phones.every(value => hasPhone(value, identity)) && emails.every(value => hasEmail(value, identity))) return 'theirs';
  if (!nameFits(name, identity.names)) return 'doubt';
  // Their name, on the number of another customer who is called the same.
  return (await otherProfiles(ctx, ids, phones, emails)).some(profile => nameFits(name, [cleanName(profile.name)])) ? 'doubt' : 'theirs';
}

/** Whether the row says nobody else's name, number or address. */
function nobodyElses(subject: Subject, table: TableNames, row: Row) {
  return (ruleOf(table).contacts ?? []).every(contact => {
    const { name, phones, emails } = contactOf(row, contact), { identity } = subject;
    return (!name || name === ERASED_NAME || nameFits(name, identity.names)) && phones.every(value => hasPhone(value, identity)) && emails.every(value => hasEmail(value, identity));
  });
}

// ---------------------------------------------------------------- the row

function mainLink(table: TableNames, row: Row) {
  const { link } = ruleOf(table);
  return link && valuesAt(row, parts(link))[0] as string | undefined;
}

/** The customer the main links lead to, the row's own or those of what it hangs on: read off ids alone, never off words. */
export async function customerOf(ctx: QueryCtx, subject: Read, table: TableNames, row: Row, depth = 0): Promise<string | null> {
  if (table === 'customers') return row._id;
  if (table === 'recordChanges' && row.entityType === 'customer') return row.entityId as string;
  const link = mainLink(table, row);
  if (link || depth >= 4) return link ?? null;
  const guest = table === 'occupantRegistrations' ? await rowOf(ctx, subject, 'stayingGuests', row.occupantId) : null;
  for (const parent of guest ? [{ table: 'stayingGuests' as const, row: guest }] : await parentsOf(ctx, subject, table, row)) {
    const found = await customerOf(ctx, subject, parent.table, parent.row, depth + 1);
    if (found) return found;
  }
  return null;
}

export async function whose(ctx: QueryCtx, subject: Subject, table: TableNames, row: Row, depth = 0): Promise<Whose> {
  const by = (customerId: string): Whose => subject.ids.has(customerId) ? { is: 'theirs', customerId } : { is: 'other', customerId };
  if (table === 'customers') return by(row._id);
  if (table === 'occupantRegistrations') return registration(ctx, subject, row);
  // The profile's own history is theirs by its id, whether or not the profile can still be read.
  if (table === 'recordChanges' && row.entityType === 'customer') return by(row.entityId as string);
  if (table === 'channelEvents' && !row.sessionId && await ofClosedChat(ctx, subject.chats, row)) return { is: 'theirs' };
  const rule = ruleOf(table);
  const link = mainLink(table, row);
  if (link) return by(link);
  let found: Whose = { is: 'none' };
  if (depth < 4) for (const parent of await parentsOf(ctx, subject, table, row)) {
    found = await whose(ctx, subject, parent.table, parent.row, depth + 1);
    if (found.is !== 'none') break;
  }
  const second = found.is === 'none' && (rule.second ?? []).some(path => valuesAt(row, parts(path)).some(id => subject.ids.has(id as string)));
  if (second) found = { is: 'theirs' };
  // The row's own link is empty: another id is enough only while nobody else is named here.
  return found.is === 'theirs' && (second || rule.link) && !nobodyElses(subject, table, row) ? { is: 'second' } : found;
}

/** Theirs only by both the stay's link and the name on the document; another name on their stay is for the owner to judge. */
async function registration(ctx: QueryCtx, subject: Subject, row: Row): Promise<Whose> {
  const guest = await rowOf(ctx, subject, 'stayingGuests', row.occupantId);
  const stay = guest && await whose(ctx, subject, 'stayingGuests', guest, 1);
  if (stay?.is !== 'theirs') return stay ?? { is: 'none' };
  return holdsName(Object.values((row as unknown as Doc<'occupantRegistrations'>).answers), subject.identity.names) ? stay : { is: 'second' };
}

/** The rows a line of the owner's list can stand for with everything that hangs on them. */
const ROOTS: TableNames[] = ['conversations', 'bookings', 'appointments', 'orders'];
const isRoot = (table: TableNames) => ROOTS.includes(table);

/** The chat, stay, visit or bill a row is part of; the row itself when it is part of none. */
export async function rootOf(ctx: QueryCtx, subject: Subject, table: TableNames, row: Row): Promise<Place> {
  let at: Place = { table, row };
  for (let depth = 0; depth < 4 && !isRoot(at.table); depth++) {
    const parents: Place[] = at.table === 'occupantRegistrations' || at.table === 'customers' ? [] : await parentsOf(ctx, subject, at.table, at.row);
    if (!parents[0]) return { table, row };
    at = parents[0];
  }
  return isRoot(at.table) ? at : { table, row };
}
