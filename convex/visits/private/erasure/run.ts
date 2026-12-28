/** The job's steps: one bounded transaction at a time. */
import type { Doc, Id, TableNames } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';
import { forgetEmail, forgetLine } from '../../../notifications/model';
import { eraseAgreement, eraseLeftAnswers, eraseOwn, eraseTicked, eraseWords } from './apply';
import { lookAt, markOf } from './find';
import { addContacts, addWords, emptyIdentity, finder, phoneForms, type Identity } from './identity';
import { changedLine, doneLine, dropLine, lineFor, putLine, recheck, type Line } from './lines';
import { leaveOutOthers } from './others';
import type { Row } from './paths';
import { ERASURE_RULES, ERASURE_STAGES, type COLLECT_TABLES } from './rules';
import { contactOf, contactOnTheirRow, rootOf, rowOf, ruleOf, whose, type Subject } from './whose';

/** Rows read in one transaction. */
const BATCH = 60;
const BATCH_BYTES = 1_000_000;
/** Ticked rows changed in one transaction. */
const TICKS = 20;
/** Rows of one kind per profile read for former names and numbers. */
const RECENT = 200;

type Job = Doc<'careErasureJobs'>;
type Person = { name?: unknown; phone?: unknown; email?: unknown };

const addFormer = (identity: Identity, person: Person) => { addWords(identity, person); addContacts(identity.before, person); };

/** Names, numbers and addresses on the profile now, and those it had before or came with from merged ones. */
async function profileWords(ctx: MutationCtx, ids: readonly Id<'customers'>[]): Promise<Identity> {
  const identity = emptyIdentity();
  for (const [index, id] of ids.entries()) {
    const profile = await ctx.db.get(id);
    if (!profile) continue;
    addWords(identity, profile);
    addContacts(index ? identity.before : identity.now, profile);
    const history = await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'customer').eq('entityId', id)).order('desc').take(RECENT);
    for (const row of history) for (const value of [row.before, row.after] as (Person | undefined)[]) if (value) addFormer(identity, value);
    for (const job of await ctx.db.query('customerMergeJobs').withIndex('by_destinationId_and_status', q => q.eq('destinationId', id)).take(RECENT)) {
      addFormer(identity, job.before.source);
      addFormer(identity, job.before.destination);
    }
    for (const account of await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', id)).take(20)) {
      const change = await ctx.db.query('guestContactChanges').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', account.tokenIdentifier)).first();
      if (change?.from) addFormer(identity, change.kind === 'email' ? { email: change.from } : { phone: change.from });
    }
  }
  return identity;
}

/** Numbers and addresses off their own rows: only where the name beside them is theirs, or it is who they chat as. */
async function collect(ctx: MutationCtx, subject: Subject, table: (typeof COLLECT_TABLES)[number], row: Row) {
  if ((await whose(ctx, subject, table, row)).is !== 'theirs') return;
  const { identity } = subject;
  if (table === 'guestAccounts') {
    const account = row as unknown as Doc<'guestAccounts'>;
    addFormer(identity, { name: account.stayIdentityName, email: account.emailNormalized });
    for (const later of account.laterStayNames ?? []) addFormer(identity, { name: later.name });
    for (const previous of account.previousEmails ?? []) addFormer(identity, { email: previous.email });
    return;
  }
  if (table === 'referralInviters') { const { code } = row as unknown as Doc<'referralInviters'>; if (code && !identity.codes.includes(code)) identity.codes.push(code); return; }
  const rule = ruleOf(table);
  for (const contact of rule.contacts ?? []) {
    const { name, phones, emails } = contactOf(row, contact);
    if (!rule.channel && !name || await contactOnTheirRow(ctx, subject, rule, contact, row) !== 'theirs') continue;
    for (const phone of phones) addContacts(identity.before, { phone });
    for (const email of emails) addContacts(identity.before, { email });
  }
}

const only = (values: string[], not: readonly string[]) => [...new Set(values)].filter(value => !not.includes(value));

/** Whether the owner decided about the chat, stay, visit or bill this row is part of. */
async function decidedOn(ctx: MutationCtx, subject: Subject, job: Job, table: TableNames, row: Row) {
  const at = await rootOf(ctx, subject, table, row);
  return (await lineFor(ctx, job._id, at.row._id))?.state === 'done';
}

/** One row while erasing: theirs by the whole rule, part of a ticked one by its words; `again` also lists what arrived meanwhile. */
async function eraseRow(ctx: MutationCtx, subject: Subject, job: Job, table: TableNames, row: Row, again: boolean): Promise<boolean> {
  if ((await whose(ctx, subject, table, row)).is === 'theirs') {
    // Read off the link before it goes: the LINE id is not kept among the stops either.
    if (table === 'lineLinks') await forgetLine(ctx, (row as unknown as Doc<'lineLinks'>).lineUserId, row._id);
    // Nor that of a chat they booked in which names no customer; one that does is closed with the customer's chats.
    if (table === 'bookings' || table === 'appointments') {
      const { chatSessionId } = row as unknown as Doc<'bookings'>;
      const chat = chatSessionId ? await ctx.db.get(chatSessionId) : null;
      if (chat?.channel === 'line' && chat.channelRecipientId && !chat.customerId) await forgetLine(ctx, chat.channelRecipientId);
    }
    const changed = await eraseOwn(ctx, subject, table, row, () => decidedOn(ctx, subject, job, table, row));
    const left = again && ruleOf(table).contacts && !ruleOf(table).channel ? await rowOf(ctx, subject, table, row._id) : null;
    const doubt = left && await lookAt(ctx, subject, table, left);
    if (doubt) await putLine(ctx, subject, job, doubt);
    return changed;
  }
  if (await eraseLeftAnswers(ctx, subject, table, row) || await eraseAgreement(ctx, subject, table, row)) return true;
  const found = await lookAt(ctx, subject, table, row);
  if (!found) return false;
  if (found.row._id !== row._id && (await lineFor(ctx, job._id, found.row._id))?.state === 'done') return eraseWords(ctx, subject, table, row);
  if (again) await putLine(ctx, subject, job, found);
  return false;
}

/** What the owner ticked, a few at a time. A row that is not as the look read it is left alone and says so. */
async function ticks(ctx: MutationCtx, subject: Subject, job: Job) {
  const lines = await ctx.db.query('careErasureFinds').withIndex('by_jobId_and_state', q => q.eq('jobId', job._id).eq('state', 'ticked')).take(TICKS);
  for (const line of lines) {
    const table = line.table as TableNames, row = await rowOf(ctx, subject, table, line.rowId);
    if (!row) { await dropLine(ctx, job, line); continue; }
    if (await markOf(ctx, subject, table, row) !== line.mark) { await changedLine(ctx, line); continue; }
    if (await eraseTicked(ctx, subject, line, row, job.requestedBy)) job.removed++;
    await doneLine(ctx, line);
  }
  return lines.length === TICKS;
}

/** One bounded transaction of a look or an erasing. Running it again from the same place changes nothing more. */
export async function erasureStep(ctx: MutationCtx, row: Job): Promise<{ next: Partial<Job>; done: boolean }> {
  const job: Job = structuredClone(row), stages = ERASURE_STAGES[job.phase], at = stages.indexOf(job.stage);
  // A step this code doesn't know (a release changed them mid-job) fails, and is counted, rather than starting over.
  if (at < 0) throw new Error('Unknown erasure stage'); // invariant-only — counted by the job, never shown
  const identity = job.identity ?? emptyIdentity();
  const subject: Subject = { ids: new Set<string>(job.customerIds), identity, find: finder(identity), rows: new Map(), chats: new Set(job.chats) };
  const [kind, name] = job.stage.includes(':') ? job.stage.split(':') : [job.stage in ERASURE_RULES ? 'erase' : job.stage, job.stage];
  let cursor: string | null = null, stay = false;
  if (kind === 'profile') job.identity = await profileWords(ctx, job.customerIds);
  else if (kind === 'own') {
    // Nothing to search with once the words are gone.
    if (job.identity) {
      for (const list of ['phones', 'emails'] as const) identity.before[list] = only(identity.before[list], identity.now[list]);
      const unsearched = await leaveOutOthers(ctx, subject.ids, identity);
      // Read while the profile still says it; afterwards what was found then stands.
      const [profile] = job.phase === 'look' ? await Promise.all(job.customerIds.slice(0, 1).map(id => ctx.db.get(id))) : [];
      job.unsearched = [...new Set([...job.phase === 'look' ? [] : job.unsearched, ...unsearched, ...profile?.phone && !phoneForms(profile.phone).length ? ['short' as const] : []])];
    }
  } else if (kind === 'ticks') stay = await ticks(ctx, subject, job);
  else if (kind === 'recheck') {
    const page = await ctx.db.query('careErasureFinds').withIndex('by_jobId_and_rowId', q => q.eq('jobId', job._id)).paginate({ numItems: BATCH, cursor: job.cursor, maximumBytesRead: BATCH_BYTES });
    for (const line of page.page as Line[]) await recheck(ctx, subject, job, line);
    // Last, when no row is left that an email could come back for. One that somebody else also uses stays stopped.
    if (job.phase === 'erase') for (const email of new Set([...identity.now.emails, ...identity.before.emails])) await forgetEmail(ctx, email);
    cursor = page.isDone ? null : page.continueCursor;
  } else {
    const table = name as keyof typeof ERASURE_RULES;
    const page = await ctx.db.query(table).paginate({ numItems: BATCH, cursor: job.cursor, maximumBytesRead: BATCH_BYTES });
    for (const doc of page.page as unknown as Row[]) {
      subject.rows.set(doc._id, doc);
      if (kind === 'collect') await collect(ctx, subject, table as (typeof COLLECT_TABLES)[number], doc);
      else if (kind === 'find') {
        const found = await lookAt(ctx, subject, table, doc);
        if (found) await putLine(ctx, subject, job, found);
      } else if (await eraseRow(ctx, subject, job, table, doc, kind === 'again')) job.removed++;
    }
    cursor = page.isDone ? null : page.continueCursor;
  }
  if (job.identity && kind !== 'profile') job.identity = identity;
  const next = cursor === null && !stay ? stages[at + 1] : job.stage;
  const { removed, lines, cut, unsearched } = job;
  const chats = subject.chats.size ? [...subject.chats] : undefined;
  return { next: { stage: next ?? job.stage, cursor, removed, lines, cut, unsearched, chats, identity: job.identity }, done: next === undefined };
}
