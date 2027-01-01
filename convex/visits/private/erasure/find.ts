/** Reading one row for the owner's list: whether it says something of the person's, why, and where the line for it sits. */
import type { Doc, TableNames } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { sha256 } from '../../../shared/displayTokens';
import type { ErasureKind, ErasureReason } from '../../validators';
import { holdsName } from './identity';
import { isCustom, parts, strings, textPaths, valuesAt, type Row } from './paths';
import { contactOf, contactOnTheirRow, customerOf, rootOf, rowOf, ruleOf, whose, type Subject, type Whose } from './whose';

/** Strongest first: a line says the first that is true. */
export const REASONS: ErasureReason[] = ['numberNow', 'numberBefore', 'counted', 'invite', 'anotherName', 'sameName'];
/** The order of the list. */
export const KINDS: ErasureKind[] = ['chat', 'lead', 'consent', 'stay', 'visit', 'bill', 'registration', 'waiting', 'customer', 'note'];
const KIND: Partial<Record<TableNames, ErasureKind>> = {
  leads: 'lead', smsConsents: 'consent', bookings: 'stay', appointments: 'visit', orders: 'bill', occupantRegistrations: 'registration', spaWaiting: 'waiting', customers: 'customer',
};
/** What can go as a whole, so it can still be ticked when the person's words are gone. */
export const WHOLE: ErasureKind[] = ['chat', 'lead', 'consent', 'registration', 'waiting'];

export type Found = { table: TableNames; row: Row; kind: ErasureKind; reason: ErasureReason };

/** The fields of a row that are searched, the same ones a tick changes; who acted (`by`) is searched for an address only. */
export function searched(table: TableNames, row: Row): string[] {
  // Another customer's own name, number and address are theirs; only what staff wrote there is read.
  if (table === 'customers') return ['notes', 'mergeReason'];
  const rule = ruleOf(table);
  if (rule.drop) return textPaths(table);
  return [
    ...(rule.contacts ?? []).flatMap(contact => [contact.name, ...contact.phone ?? [], ...contact.email ?? []]).filter(path => path !== undefined),
    ...rule.name ?? [], ...rule.erase ?? [], ...rule.text ?? [], ...isCustom(row) ? rule.custom ?? [] : [], ...rule.spent ?? [], ...rule.handled ?? [],
  ];
}

/** Whose chat it is, as the channel or the visitor says it: these, not what was written in it. */
const CHAT_IDENTITY = ['visitorName', 'visitorPhone', 'visitorEmail', 'smsConsent.phoneE164', 'emailFollowUpConsent.email', 'visitorId', 'channelRecipientId', 'visitorContactHandle'];

const textAt = (row: Row, paths: readonly string[]) => paths.flatMap(path => strings(valuesAt(row, parts(path))));
/** Between two fields: no number, address or name runs across it. */
const EDGE = '\u0001';

/** This person's invitation on somebody else's booking or bill: their first name and code, under their id. */
export function invitesOf(value: unknown, ids: ReadonlySet<string>): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(item => invitesOf(item, ids));
  if (!value || typeof value !== 'object') return [];
  const row = value as Record<string, unknown>;
  const own = typeof row.customerId === 'string' && ids.has(row.customerId) && typeof row.firstName === 'string' && (row.firstName || row.code) ? [row] : [];
  return [...own, ...Object.values(row).flatMap(item => invitesOf(item, ids))];
}

function reasonsIn(subject: Subject, table: TableNames, row: Row, paths: readonly string[]): Set<ErasureReason> {
  const { find, identity } = subject, found = new Set<ErasureReason>();
  const text = textAt(row, paths).join(EDGE);
  if (find.now(text)) found.add('numberNow');
  if (find.before(text)) found.add('numberBefore');
  if (find.code(text)) found.add('invite');
  const by = paths === CHAT_IDENTITY ? '' : textAt(row, ruleOf(table).by ?? []).join(EDGE);
  if (find.withoutSearchedAddress(by) !== by) found.add(find.now(by) ? 'numberNow' : 'numberBefore');
  const written = table === 'occupantRegistrations'
    ? holdsName(Object.values((row as unknown as Doc<'occupantRegistrations'>).answers), identity.names)
    : (ruleOf(table).contacts ?? []).some(contact => contact.name !== undefined && paths.includes(contact.name) && holdsName([contactOf(row, contact).name], identity.names));
  if (written || find.name(text)) found.add('sameName');
  return found;
}

/** The row belongs to another customer who is called the same: their name there is their own. */
async function isNamesakes(ctx: QueryCtx, subject: Subject, owner: Whose) {
  if (owner.is !== 'other' || !owner.customerId) return false;
  const profile = await rowOf(ctx, subject, 'customers', owner.customerId);
  return holdsName([profile?.name], subject.identity.names);
}

/** What the owner is shown about this row; null when it says nothing of the person's, or is theirs and goes anyway. */
export async function lookAt(ctx: QueryCtx, subject: Subject, table: TableNames, row: Row): Promise<Found | null> {
  const owner = await whose(ctx, subject, table, row);
  if (owner.is === 'theirs') {
    const rule = ruleOf(table);
    if (rule.drop) return null;
    for (const contact of rule.contacts ?? []) {
      if (await contactOnTheirRow(ctx, subject, rule, contact, row) !== 'doubt') continue;
      const at = await rootOf(ctx, subject, table, row);
      return { ...at, kind: KIND[at.table] ?? 'note', reason: 'anotherName' };
    }
    return null;
  }
  const found = reasonsIn(subject, table, row, searched(table, row));
  if (found.has('sameName') && await isNamesakes(ctx, subject, owner)) found.delete('sameName');
  if (owner.is === 'second') found.add(table === 'occupantRegistrations' ? 'anotherName' : 'counted');
  if (invitesOf(row, subject.ids).length) found.add('invite');
  const reason = REASONS.find(item => found.has(item));
  if (!reason) return null;
  let at = await rootOf(ctx, subject, table, row);
  // A friend's line on a bill of theirs is the friend's: ticking it is not ticking the bill.
  if (at.row._id !== row._id && (await whose(ctx, subject, at.table, at.row)).is === 'theirs') at = { table, row };
  // A chat with somebody else, where they were only signed in once, is that person's: a tick takes words off it, not the chat.
  const chat = table === 'conversations' && !row.customerId && reasonsIn(subject, table, row, CHAT_IDENTITY).size > 0;
  return { ...at, kind: chat ? 'chat' : KIND[at.table] ?? 'note', reason };
}

/** What a line is judged by. Any change to it, or to whose the row is by its own link or its stay's, visit's or chat's, means the owner has to look again. */
export async function markOf(ctx: QueryCtx, subject: Pick<Subject, 'rows'>, table: TableNames, row: Row): Promise<string> {
  const rule = ruleOf(table);
  const links = [rule.link, ...rule.second ?? [], ...(rule.parents ?? []).map(([path]) => path)].filter(path => path !== undefined).map(path => valuesAt(row, parts(path)));
  return sha256(JSON.stringify([[...searched(table, row), ...rule.by ?? []].map(path => valuesAt(row, parts(path))), links, await customerOf(ctx, subject, table, row), table === 'conversations' ? row.messageCount ?? 0 : 0],
    (_key, value: unknown) => typeof value === 'bigint' ? String(value) : value));
}
