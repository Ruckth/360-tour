/** Changing one row: everything the rule names on the person's own rows, only their words on a row the owner ticked. */
import type { Doc, Id, TableNames } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';
import { eraseGuestLine } from '../../../notifications/model';
import { unlinkTag } from '../../../pos/model';
import { phoneLast4 } from '../../../shared/phone';
import { answersLeftBy, askedAgain } from '../../../services/model';
import { dropUnownedBytes } from '../fileRules';
import { closedChat, rememberChat, rememberEvent, rememberNumber } from './echoes';
import { invitesOf, searched, WHOLE } from './find';
import { addContacts, ERASED_NAME, nameFits } from './identity';
import type { Line } from './lines';
import { clear, differs, drop, eachAt, isCustom, parts, valuesAt, without, words, type Row } from './paths';
import { contactOf, contactOnTheirRow, rowOf, ruleOf, whose, type Subject } from './whose';

/** In a saved before or after: who the guest was. A service's or a therapist's name is not one of these. */
const GUEST_KEY = /^(guest|customer|visitor|attendee|booker)\w*(name|phone|email|digits|normalized)\w*$|^(phone|email|phoneDigits|emailNormalized|birthday|anniversary|address)$/i;
/** In a saved before or after, and among an appointment's changes: words somebody typed. */
const TYPED_KEY = /note|reason|message|comment|answer|occasion|dietary|wording/i;
/** Fields that hold a number, an address or a key, not sentences. */
const NOT_PROSE = /(phone|email|recipient|token|digits|normalized|userid|handle|username|tokenidentifier|recipientid|code|key|url|mediaid|useragent|referrer|pageurl|devicekey)$/i;
/** What a copy of a typed request says afterwards: no request is ever equal to it. */
const SPENT = 'erased';

/** Writes the row when it changed, without its status or any figure. */
async function save(ctx: MutationCtx, subject: Subject, table: TableNames, row: Row, next: Row) {
  // Erasing never moves an appointment: its status is changed only by services/model (appointment-status-writes).
  if (table === 'appointments') next.status = row.status;
  // The last four a chat is searched by go with the number they were made from.
  if (table === 'conversations' && 'visitorPhoneLast4' in next) next.visitorPhoneLast4 = phoneLast4(next.visitorPhoneDigits as string | undefined);
  if (table === 'bookings' && 'guestPhoneLast4' in next) next.guestPhoneLast4 = phoneLast4(next.guestPhoneDigits as string | undefined) ?? '';
  if (!differs(row, next)) return false;
  // A form opened before can no longer save over it.
  if (table === 'bookings' || table === 'appointments' || table === 'customers' || table === 'appointmentIntakeAnswers') next.revision = ((row.revision as number | undefined) ?? 0) + 1;
  await ctx.db.replace(row._id as Id<TableNames>, without(next as Record<string, unknown>, '_id', '_creationTime') as never);
  subject.rows.delete(row._id);
  return true;
}
async function remove(ctx: MutationCtx, subject: Subject, row: Row) {
  await ctx.db.delete(row._id as Id<TableNames>);
  subject.rows.delete(row._id);
  return true;
}

/** A friend keeps the discount; the inviter's first name and code go. */
const dropInvites = (next: Row, ids: ReadonlySet<string>) => { for (const invite of invitesOf(next, ids)) Object.assign(invite, { firstName: '' }, typeof invite.code === 'string' ? { code: '' } : {}); };

function eraseContact(table: TableNames, next: Row, contact: NonNullable<ReturnType<typeof ruleOf>['contacts']>[number]) {
  if (contact.name) eachAt(next, parts(contact.name), (holder, key) => { holder[key] = ERASED_NAME; });
  for (const path of [...contact.phone ?? [], ...contact.email ?? []]) clear(table, next, path);
}

/** The questions of an appointment are the resort's own, and are still to be answered. */
const keepQuestions = (ctx: MutationCtx, subject: Subject, table: TableNames, row: Row) => save(ctx, subject, table, row, without(askedAgain(row as never) as Row, 'beforeServiceAnswers'));

/** What they answered on an appointment that was given to somebody else, or to nobody, while the visit page was off: the questions stay, to be answered. */
export async function eraseLeftAnswers(ctx: MutationCtx, subject: Subject, table: TableNames, row: Row): Promise<boolean> {
  if (table !== 'appointmentIntakeAnswers' || !await answersLeftBy(ctx, row as unknown as Doc<'appointmentIntakeAnswers'>, subject.ids)) return false;
  return keepQuestions(ctx, subject, table, row);
}

/** How they agreed to a change of a package, or to its return, when that package or bill is somebody else's: only those words go. */
export async function eraseAgreement(ctx: MutationCtx, subject: Subject, table: TableNames, row: Row): Promise<boolean> {
  const { agreed } = ruleOf(table);
  if (!agreed || !valuesAt(row, parts(agreed.by)).some(id => subject.ids.has(id as string))) return false;
  const next = structuredClone(row);
  clear(table, next, agreed.text);
  return save(ctx, subject, table, row, next);
}

/** The table's whole rule on a row of theirs. `decided`: the owner said a contact under another name is theirs too. */
export async function eraseOwn(ctx: MutationCtx, subject: Subject, table: TableNames, row: Row, decided: () => Promise<boolean>): Promise<boolean> {
  const rule = ruleOf(table), { find } = subject;
  if (table === 'customerTagLinks') {
    const link = row as unknown as Doc<'customerTagLinks'>;
    const customer = await ctx.db.get(link.customerId);
    if (customer) await unlinkTag(ctx, customer, link.tagId, 'system');
    else await ctx.db.delete(link._id);
    return true;
  }
  if (table === 'customerFileTickets') {
    const ticket = row as unknown as Doc<'customerFileTickets'>;
    for (const storageId of ticket.storageIds ?? []) await dropUnownedBytes(ctx, storageId);
    if (!ticket.unfinished) return remove(ctx, subject, row);
    // While bytes may still be on their way, the ticket stays for the nightly clean-up to find them.
    return save(ctx, subject, table, row, { ...row, purpose: without(ticket.purpose, 'name'), storageIds: [], usedAt: ticket.usedAt ?? Date.now() });
  }
  if (table === 'appointmentIntakeAnswers') {
    const intake = row as unknown as Doc<'appointmentIntakeAnswers'>, visit = await rowOf(ctx, subject, 'appointments', intake.appointmentId);
    if (visit && ['booked', 'arrived', 'in_service'].includes(visit.status as string)) return keepQuestions(ctx, subject, table, row);
  }
  if (rule.drop) {
    await remove(ctx, subject, row);
    if (table === 'customerFiles') {
      const file = row as unknown as Doc<'customerFiles'>;
      await dropUnownedBytes(ctx, file.storageId);
      if (file.thumbStorageId) await dropUnownedBytes(ctx, file.thumbStorageId);
    }
    return true;
  }
  if (table === 'channelEvents') rememberEvent(subject.chats, row);
  if (table === 'conversations') { rememberChat(subject.chats, row); await rememberNumber(ctx, subject, row); }
  const next = structuredClone(row);
  if (table === 'recordChanges') { eraseHistory(next as unknown as Doc<'recordChanges'>, find); return save(ctx, subject, table, row, next); }
  for (const contact of rule.contacts ?? []) {
    const owner = await contactOnTheirRow(ctx, subject, rule, contact, row);
    if (owner === 'theirs' || owner === 'doubt' && await decided()) eraseContact(table, next, contact);
    // Somebody else's name stays, but not with this person's own number.
    else for (const path of [...contact.phone ?? [], ...contact.email ?? []]) if (valuesAt(row, parts(path)).some(value => find.withoutSearched(value as string) !== value)) clear(table, next, path);
  }
  for (const path of [...rule.text ?? [], ...isCustom(row) ? rule.custom ?? [] : []]) eachAt(next, parts(path), (holder, key) => { holder[key] = words(holder[key], find.without); });
  for (const path of rule.by ?? []) eachAt(next, parts(path), (holder, key) => { holder[key] = words(holder[key], find.withoutAddress); });
  for (const path of rule.spent ?? []) eachAt(next, parts(path), (holder, key) => { holder[key] = SPENT; });
  for (const path of rule.name ?? []) eachAt(next, parts(path), (holder, key) => { holder[key] = ERASED_NAME; });
  for (const path of rule.erase ?? []) clear(table, next, path);
  dropInvites(next, subject.ids);
  if (table === 'conversations') { delete next.guestTokenHash; Object.assign(next, closedChat(row._id)); }
  if (table === 'setAsideIntakeAnswers') delete next.customerId;
  if (table === 'referralInviters') Object.assign(next, { code: `ERASED-${row._id}`, status: 'blocked' });
  // Links sent before stop opening.
  if ((table === 'bookings' || table === 'appointments') && next.accessToken !== undefined) next.accessToken = `erased-${row._id}`;
  if (table === 'customers') next.archivedAt = row.archivedAt ?? Date.now();
  return save(ctx, subject, table, row, next);
}

/**
 * A row that is not theirs, after the owner's tick: their words leave it and nothing else changes. A contact
 * goes whole when it is theirs by name, and by a number of theirs or because the row is linked to nobody. On a
 * row that names somebody else and was only counted for them (`second`), that id goes too: from then on the
 * row, with all that hangs on it, is the other person's and nothing else.
 */
export async function eraseWords(ctx: MutationCtx, subject: Subject, table: TableNames, row: Row): Promise<boolean> {
  const rule = ruleOf(table), { find, identity } = subject;
  const next = structuredClone(row), owner = await whose(ctx, subject, table, row);
  const hit = (value: unknown) => typeof value === 'string' && find.withoutSearched(value) !== value;
  let whole = false;
  const contacts = table === 'customers' || rule.drop ? [] : rule.contacts ?? [];
  for (const contact of contacts) {
    const { name, phones, emails } = contactOf(row, contact);
    const id = contact.id && valuesAt(row, parts(contact.id))[0];
    const numbers = [...phones, ...emails].some(hit), named = nameFits(name, identity.names);
    if (id ? subject.ids.has(id as string) : named && (numbers || owner.is !== 'other') || !name && numbers) {
      // What the owner says is theirs is also what is taken out of the copies of this row.
      for (const phone of phones) addContacts(identity.before, { phone });
      for (const email of emails) addContacts(identity.before, { email });
      eraseContact(table, next, contact);
      whole = true;
      continue;
    }
    if (contact.name) eachAt(next, parts(contact.name), (holder, key) => { holder[key] = words(holder[key], find.withoutSearched); });
    for (const path of [...contact.phone ?? [], ...contact.email ?? []]) if (valuesAt(row, parts(path)).some(hit)) clear(table, next, path);
  }
  const spent = new Set(rule.spent), contactPaths = new Set(contacts.flatMap(contact => [contact.name, ...contact.phone ?? [], ...contact.email ?? []]));
  for (const path of searched(table, row)) {
    if (contactPaths.has(path) || !valuesAt(next, parts(path)).length) continue;
    const before = valuesAt(next, parts(path));
    const after = before.map(value => words(value, find.withoutSearched));
    if (!differs(before, after)) continue;
    if (spent.has(path)) eachAt(next, parts(path), (holder, key) => { holder[key] = SPENT; });
    else if (!rule.drop && NOT_PROSE.test(path.replaceAll('[]', '')) && before.every(value => typeof value === 'string')) clear(table, next, path);
    else eachAt(next, parts(path), (holder, key) => { holder[key] = words(holder[key], find.withoutSearched); });
  }
  for (const path of rule.by ?? []) eachAt(next, parts(path), (holder, key) => { holder[key] = words(holder[key], find.withoutSearchedAddress); });
  if (owner.is === 'second') for (const path of rule.second ?? []) if (valuesAt(next, parts(path)).some(id => subject.ids.has(id as string))) drop(table, next, path);
  dropInvites(next, subject.ids);
  // Its number is how a chat is found again; the chat itself stays whose it is.
  if (table === 'conversations' && next.visitorId !== row.visitorId) next.visitorId = `erased:${row._id}`;
  if (whole && owner.is !== 'other' && (table === 'bookings' || table === 'appointments') && next.accessToken !== undefined) next.accessToken = `erased-${row._id}`;
	// The stay was theirs after all: so is the LINE that was linked to it. One that stays somebody else's keeps it.
	if (whole && owner.is !== 'other' && table === 'bookings') await eraseGuestLine(ctx, row._id);
  return save(ctx, subject, table, row, next);
}

/** What a tick on this line does to its own row. What hangs on it follows with the tables. */
export async function eraseTicked(ctx: MutationCtx, subject: Subject, line: Line, row: Row, by: string): Promise<boolean> {
  const table = line.table as TableNames;
  if (line.kind === 'chat') {
    // From here on it is a chat of theirs, and its messages go with it.
    const linked: Row = { ...row, customerId: [...subject.ids][0], customerLink: { source: 'staff', at: Date.now(), by } };
    await ctx.db.patch(row._id as Id<'conversations'>, { customerId: linked.customerId as Id<'customers'>, customerLink: linked.customerLink as never });
    return eraseOwn(ctx, subject, table, linked, async () => true);
  }
  if (WHOLE.includes(line.kind)) return remove(ctx, subject, row);
  if ((await whose(ctx, subject, table, row)).is === 'theirs') return eraseOwn(ctx, subject, table, row, async () => true);
  return eraseWords(ctx, subject, table, row);
}

// ---------------------------------------------------------------- history

/** A saved before or after on their record: who they were and what was typed about them go, the rest stays. */
function savedValue(value: unknown, without: (text: string) => string): unknown {
  if (Array.isArray(value)) return value.map(item => savedValue(item, without));
  if (!value || typeof value !== 'object') return value;
  const custom = isCustom(value as Record<string, unknown>);
  return Object.fromEntries(Object.entries(value).filter(([key]) => !GUEST_KEY.test(key) && !TYPED_KEY.test(key))
    .map(([key, item]) => [key, custom && key === 'name' ? words(item, without) : savedValue(item, without)]));
}

function eraseHistory(change: Partial<Doc<'recordChanges'>>, find: Subject['find']) {
  if (change.entityType === 'customer') { delete change.before; delete change.after; }
  else {
    if (change.before !== undefined) change.before = savedValue(change.before, find.without);
    if (change.after !== undefined) change.after = savedValue(change.after, find.without);
  }
  delete change.reason;
  // A guest acting for themselves signs with their own address.
  if (change.actor !== undefined) change.actor = find.withoutAddress(change.actor);
  const audit = change.appointmentAudit;
  if (!audit) return;
  audit.actor = find.withoutAddress(audit.actor);
  if (audit.reason !== undefined) audit.reason = '';
  const personal = (field: string) => GUEST_KEY.test(field) || TYPED_KEY.test(field);
  // One plain line says something about the guest changed, without what.
  if (audit.changes.some(item => personal(item.field))) {
    audit.changes = [...audit.changes.filter(item => !personal(item.field) && item.field !== 'guest details'), { field: 'guest details', from: null, to: null }];
  }
}
